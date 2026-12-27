// Wikipedia: team page summary + current-season page intro.

import { fetchJson, nowIso } from "../http.js";
import type { SourceRef, Sport, Worker } from "../types.js";
import { errMsg, norm, soft } from "./espnShared.js";

const API = "https://en.wikipedia.org/w/api.php";
const REST = "https://en.wikipedia.org/api/rest_v1/page/summary/";
const HEADERS = { "User-Agent": "TeamIntelHarvester/1.0 (personal research tool)" };

const SPORT_WORD: Record<Sport, string> = {
  football: "football",
  basketball: "basketball",
  baseball: "baseball",
  hockey: "hockey",
  soccer: "football club",
  other: "",
};

const pageUrl = (title: string) => `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

export const wikipediaWorker: Worker = {
  id: "wikipedia",
  kind: "collector",
  label: "Wikipedia",
  description: "Team overview and current-season page intro from Wikipedia",
  async run(ctx) {
    const { req, signal, log } = ctx;
    const sources: SourceRef[] = [];
    const get = async (u: string) => fetchJson(u, { signal, headers: HEADERS });
    const search = async (q: string, limit = 8): Promise<{ title: string; snippet: string }[]> => {
      const j: any = await get(`${API}?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(q)}`);
      // The Action API reports errors (e.g. "ratelimited") inside an HTTP 200.
      if (j?.error) throw new Error(`Wikipedia API error: ${j.error.code ?? ""} ${j.error.info ?? ""}`.trim());
      return j?.query?.search ?? [];
    };

    const qTeam = norm(req.team);
    // College season pages end in "team" ("2026–27 Duke Blue Devils men's basketball team").
    const isSeasonTitle = (t: string) => /\b(19|20)\d{2}(–|-|–)?(\d{2,4})?\b.*\b(season|team)\b/i.test(t);

    let teamTitle: string | undefined;
    let ordered: string[] = [];
    try {
      log(`Searching Wikipedia for "${req.team} ${SPORT_WORD[req.sport]} team"...`);
      const hits = await search(`${req.team} ${SPORT_WORD[req.sport]} team`.trim());
      // Prefer the page whose title is the team name itself; skip season / list pages.
      const candidates = hits.filter((h) => !isSeasonTitle(h.title) && !/^list of/i.test(h.title));
      const prefs = [
        (h: { title: string }) => norm(h.title) === qTeam,
        (h: { title: string }) => norm(h.title).startsWith(qTeam),
        (h: { title: string }) => norm(h.title).includes(qTeam) || qTeam.includes(norm(h.title)),
        () => true,
      ];
      ordered = [...new Set(prefs.flatMap((f) => candidates.filter(f).map((h) => h.title)))];
      teamTitle = ordered[0];
    } catch (e) {
      return { ok: false, error: `Wikipedia search failed: ${errMsg(e)}`, data: null, sources };
    }
    if (!teamTitle) return { ok: false, error: `No Wikipedia page found for "${req.team}"`, data: null, sources };
    // Skip disambiguation pages ("Texas Rangers" -> "Texas Rangers (baseball)").
    let summary: any;
    for (const title of ordered.slice(0, 3)) {
      const s: any = await soft(get(REST + encodeURIComponent(title.replace(/ /g, "_"))), "team summary", log);
      if (s?.type === "disambiguation") {
        log(`"${title}" is a disambiguation page; trying next result`);
        continue;
      }
      teamTitle = title;
      summary = s;
      break;
    }
    log(`Team page: ${teamTitle}`);
    if (summary) sources.push({ title: `Wikipedia - ${teamTitle}`, url: summary.content_urls?.desktop?.page ?? pageUrl(teamTitle), fetchedAt: nowIso() });

    // Current season page. Season naming: single-year ("2026 Kansas City Chiefs
    // season") or split ("2026–27 Los Angeles Lakers season"). Before July the
    // current split season started last year.
    const now = new Date();
    const y = now.getUTCFullYear();
    const lateYear = now.getUTCMonth() >= 6;
    // Drop disambiguators: "Texas Rangers (baseball)" -> "2026 Texas Rangers season".
    const canonical = String(summary?.title ?? teamTitle).replace(/\s*\([^)]*\)$/, "");
    // College programs ("Duke Blue Devils men's basketball") title seasons "... team".
    const suffix = /\b(football|basketball|baseball|hockey|soccer|lacrosse|volleyball)$/i.test(canonical) ? "team" : "season";
    const split = (start: number) => `${start}–${String(start + 1).slice(2)} ${canonical} ${suffix}`;
    const single = (yr: number) => `${yr} ${canonical} ${suffix}`;
    const guesses = lateYear ? [single(y), split(y), split(y - 1)] : [split(y - 1), single(y), single(y - 1), split(y)];
    let season: { title: string; url: string; extract?: string } | undefined;
    try {
      let title: string | undefined;
      const j: any = await soft(get(`${API}?action=query&format=json&redirects=1&titles=${encodeURIComponent(guesses.join("|"))}`), "season probe", log);
      if (j) {
        const pages = Object.values(j?.query?.pages ?? {}) as any[];
        const existing = new Set(pages.filter((p) => p.missing === undefined && p.pageid).map((p) => p.title as string));
        const redirectTo = new Map<string, string>(((j?.query?.redirects ?? []) as any[]).map((r) => [r.from, r.to]));
        const norms = new Map<string, string>(((j?.query?.normalized ?? []) as any[]).map((r) => [r.from, r.to]));
        for (const g of guesses) {
          const n = norms.get(g) ?? g;
          const t = redirectTo.get(n) ?? n;
          if (existing.has(t)) {
            title = t;
            break;
          }
        }
      }
      if (!title) {
        const hits = (await soft(search(`${canonical} season ${y}`, 10), "season search", log)) ?? [];
        const nCanon = norm(canonical);
        title = hits
          .map((h) => h.title)
          .filter((t) => isSeasonTitle(t) && norm(t).includes(nCanon))
          .sort((a, b) => Number(b.match(/(19|20)\d{2}/)?.[0] ?? 0) - Number(a.match(/(19|20)\d{2}/)?.[0] ?? 0))
          .find((t) => Number(t.match(/(19|20)\d{2}/)?.[0] ?? 0) >= y - 1);
      }
      if (title) {
        log(`Season page: ${title}`);
        let extract: string | undefined;
        const q: any = await soft(
          get(`${API}?action=query&format=json&prop=extracts&exintro=1&explaintext=1&redirects=1&titles=${encodeURIComponent(title)}`),
          "season intro",
          log,
        );
        const page = Object.values(q?.query?.pages ?? {})[0] as any;
        extract = page?.extract;
        if (!extract) {
          const r: any = await soft(get(REST + encodeURIComponent(title.replace(/ /g, "_"))), "season summary", log);
          extract = r?.extract;
        }
        season = { title, url: pageUrl(title), extract: extract ? String(extract).slice(0, 3000) : undefined };
        sources.push({ title: `Wikipedia - ${title}`, url: season.url, fetchedAt: nowIso() });
      } else log("No current-season page found");
    } catch (e) {
      log(`Season page lookup failed: ${errMsg(e)}`);
    }

    const data = {
      title: summary?.title ?? teamTitle,
      description: summary?.description,
      extract: summary?.extract,
      url: summary?.content_urls?.desktop?.page ?? pageUrl(teamTitle),
      thumbnail: summary?.thumbnail?.source,
      currentSeason: season,
    };
    const ok = !!(summary || season);
    return { ok, error: ok ? undefined : "Could not fetch Wikipedia summaries", data, sources };
  },
};

export default wikipediaWorker;
