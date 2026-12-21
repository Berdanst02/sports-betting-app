// Shared ESPN helpers: sport/league slug mapping + fuzzy team resolution.
// Used by espn.ts and odds.ts.

import { fetchJson } from "../http.js";
import type { HarvestRequest } from "../types.js";

export const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports";

export interface EspnLeague {
  sport: string; // ESPN sport slug, e.g. "football"
  league: string; // ESPN league slug, e.g. "nfl", "eng.1"
}

export interface ResolvedTeam extends EspnLeague {
  base: string; // `${ESPN_BASE}/${sport}/${league}`
  teamId: string;
  displayName: string;
  abbreviation?: string;
  score: number;
  raw: any; // the team object from /teams
}

const SOCCER_LEAGUES = ["eng.1", "esp.1", "ger.1", "ita.1", "fra.1", "usa.1", "ned.1", "por.1", "mex.1", "eng.2", "sco.1"];

const SOCCER_ALIASES: Record<string, string> = {
  epl: "eng.1",
  "premier league": "eng.1",
  "english premier league": "eng.1",
  championship: "eng.2",
  "la liga": "esp.1",
  laliga: "esp.1",
  bundesliga: "ger.1",
  "serie a": "ita.1",
  "ligue 1": "fra.1",
  mls: "usa.1",
  "major league soccer": "usa.1",
  "liga mx": "mex.1",
  eredivisie: "ned.1",
  "primeira liga": "por.1",
  "scottish premiership": "sco.1",
  "champions league": "uefa.champions",
  ucl: "uefa.champions",
  "europa league": "uefa.europa",
  nwsl: "usa.nwsl",
};

/** Ordered list of ESPN sport/league pairs to try for a request. */
export function candidateLeagues(req: Pick<HarvestRequest, "sport" | "league">): EspnLeague[] {
  const lg = (req.league ?? "").trim().toLowerCase();
  const L = (sport: string, ...leagues: string[]) => leagues.map((league) => ({ sport, league }));

  switch (req.sport) {
    case "football":
      if (/ncaa|college|cfb/.test(lg)) return L("football", "college-football");
      if (lg === "nfl") return L("football", "nfl");
      return L("football", "nfl", "college-football");
    case "basketball":
      if (lg === "wnba") return L("basketball", "wnba");
      if (/women/.test(lg) && /ncaa|college/.test(lg)) return L("basketball", "womens-college-basketball");
      if (/ncaa|college|cbb/.test(lg)) return L("basketball", "mens-college-basketball");
      if (lg === "nba") return L("basketball", "nba");
      return L("basketball", "nba", "wnba", "mens-college-basketball");
    case "baseball":
      return L("baseball", "mlb");
    case "hockey":
      return L("hockey", "nhl");
    case "soccer": {
      if (lg) {
        if (/^[a-z]{3,4}\.[a-z0-9_.]+$/.test(lg)) return L("soccer", lg);
        const alias = SOCCER_ALIASES[lg];
        if (alias) return L("soccer", alias);
      }
      return L("soccer", ...SOCCER_LEAGUES);
    }
    default:
      return [
        ...L("football", "nfl"),
        ...L("basketball", "nba"),
        ...L("baseball", "mlb"),
        ...L("hockey", "nhl"),
        ...L("soccer", "eng.1", "usa.1"),
      ];
  }
}

export const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** 0..100 match score between a user query and an ESPN team object. */
export function scoreTeam(query: string, t: any): number {
  const q = norm(query);
  if (!q) return 0;
  const names = [t.displayName, t.shortDisplayName, t.name, t.nickname, t.location, `${t.location ?? ""} ${t.name ?? ""}`]
    .map(norm)
    .filter(Boolean);
  const abbr = norm(t.abbreviation);
  let best = 0;
  if (abbr && q === abbr) best = 90;
  for (const n of names) {
    if (n === q) return 100;
    if (n.length >= 3 && (q.includes(n) || n.includes(q))) {
      const ratio = Math.min(n.length, q.length) / Math.max(n.length, q.length);
      best = Math.max(best, 55 + 35 * ratio);
    }
    const qt = new Set(q.split(" "));
    const nt = new Set(n.split(" "));
    const inter = [...qt].filter((x) => nt.has(x)).length;
    if (inter) best = Math.max(best, (60 * inter) / new Set([...qt, ...nt]).size);
  }
  return best;
}

function flattenTeams(json: any): any[] {
  const out: any[] = [];
  for (const sp of json?.sports ?? []) for (const lg of sp?.leagues ?? []) for (const t of lg?.teams ?? []) if (t?.team) out.push(t.team);
  return out;
}

/**
 * Resolve the team across candidate leagues. Returns the best match with
 * score >= 50, or null. Stops early on an exact (100) match.
 */
export async function resolveEspnTeam(
  req: Pick<HarvestRequest, "team" | "sport" | "league">,
  opts: { signal?: AbortSignal; log?: (m: string) => void } = {},
): Promise<ResolvedTeam | null> {
  let best: ResolvedTeam | null = null;
  for (const c of candidateLeagues(req)) {
    if (opts.signal?.aborted) break;
    const base = `${ESPN_BASE}/${c.sport}/${c.league}`;
    let teams: any[] = [];
    try {
      teams = flattenTeams(await fetchJson(`${base}/teams?limit=1000`, { signal: opts.signal, retries: 1 }));
    } catch (e) {
      opts.log?.(`ESPN ${c.league}: team list failed (${(e as Error).message})`);
      continue;
    }
    for (const t of teams) {
      const score = scoreTeam(req.team, t);
      if (!best || score > best.score) {
        best = { ...c, base, teamId: String(t.id), displayName: t.displayName, abbreviation: t.abbreviation, score, raw: t };
      }
    }
    if (best && best.score >= 100) break;
  }
  return best && best.score >= 50 ? best : null;
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Run a promise, returning undefined (and logging) on failure. */
export async function soft<T>(p: Promise<T>, label: string, log?: (m: string) => void): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    log?.(`${label} failed: ${errMsg(e)}`);
    return undefined;
  }
}
