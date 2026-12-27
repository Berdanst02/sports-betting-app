// Odds ingestion entry point.
//   "auto" (default): The Odds API when ODDS_API_KEY is set, else public odds-comparison web pages
//                     (ESPN fills leagues the web pages fail on / have nothing for), else ESPN.
//   "web": web pages only.  "espn": ESPN only.  "odds-api": The Odds API only.
// Per-league failures become warnings; we only throw when every league failed.

import type { BetAnalysisRequest, OddsSnapshot } from "../types.js";
import { fetchEspnOdds } from "./espn.js";
import { LEAGUES } from "./leagues.js";
import { fetchTheOddsApi } from "./theOddsApi.js";
import { fetchWebOdds } from "./webOdds.js";

export { LEAGUES } from "./leagues.js";
export { normalizeOddsApiEvents } from "./theOddsApi.js";

export async function fetchOdds(
  req: BetAnalysisRequest,
  log: (msg: string) => void,
  signal: AbortSignal,
): Promise<OddsSnapshot> {
  const fetchedAt = new Date().toISOString();
  const leagues = [...new Set(req.leagues ?? [])];
  const unknown = leagues.filter((l) => !LEAGUES[l]);
  const valid = leagues.filter((l) => LEAGUES[l]);
  const pre: string[] = unknown.map((l) => `Unknown league "${l}" ignored`);
  if (!valid.length) throw new Error("No valid leagues requested");
  const r = { ...req, leagues: valid };

  const apiKey = process.env.ODDS_API_KEY?.trim();
  const mode = req.oddsSource ?? "auto";
  if (mode === "odds-api" && !apiKey) throw new Error("Odds source is The Odds API but ODDS_API_KEY is not set in server/.env");
  if (apiKey && (mode === "auto" || mode === "odds-api")) {
    log(`[odds] source: The Odds API (${valid.join(", ")})`);
    const res = await fetchTheOddsApi(r, apiKey, log, signal);
    const snap: OddsSnapshot = {
      fetchedAt,
      source: "the-odds-api",
      games: res.games,
      quota: res.quota,
      warnings: [...pre, ...res.warnings],
    };
    if (res.failedLeagues.length === valid.length) {
      throw new Error(`Odds fetch failed for every league: ${res.warnings.join(" | ")}`);
    }
    return snap;
  }

  if (mode === "auto" || mode === "web") {
    log(`[odds] source: public odds web pages (${valid.join(", ")})`);
    let web: Awaited<ReturnType<typeof fetchWebOdds>> | undefined;
    try {
      web = await fetchWebOdds(r, log, signal);
    } catch (e) {
      if (signal.aborted || mode === "web") throw e;
      log(`[odds] web pages failed entirely (${e instanceof Error ? e.message : String(e)}); falling back to ESPN`);
    }
    if (web) {
      const warnings = [...pre, `Odds from public web pages: ${web.sitesUsed.join(" + ") || "none"}`, ...web.warnings];
      const games = [...web.games];
      // auto: ESPN for leagues the web pages failed on or had no games for
      const empty = valid.filter((l) => web.failedLeagues.includes(l) || !web.games.some((g) => g.league === l));
      if (mode === "auto" && empty.length) {
        log(`[odds] ESPN fallback for: ${empty.join(", ")}`);
        try {
          const es = await fetchEspnOdds({ ...r, leagues: empty }, log, signal);
          games.push(...es.games);
          warnings.push(`ESPN fallback used for ${empty.join(", ")} (single book)`, ...es.warnings);
          const still = es.failedLeagues.filter((l) => web.failedLeagues.includes(l));
          if (still.length === valid.length) throw new Error(`Odds fetch failed for every league: ${warnings.join(" | ")}`);
        } catch (e) {
          if (signal.aborted) throw e;
          warnings.push(`ESPN fallback failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      } else if (web.failedLeagues.length === valid.length) {
        throw new Error(`Odds fetch failed for every league: ${web.warnings.join(" | ")}`);
      }
      if (!games.length && web.failedLeagues.length === valid.length)
        throw new Error(`Odds fetch failed for every league: ${warnings.join(" | ")}`);
      games.sort((a, b) => a.commence.localeCompare(b.commence));
      // no web page delivered anything and ESPN filled in: say so
      const espnOnly = !web.sitesUsed.length && games.length > 0 && !web.games.length;
      return { fetchedAt, source: espnOnly ? "espn" : "web", games, warnings };
    }
  }

  log(`[odds] source: ESPN (${valid.join(", ")})`);
  const res = await fetchEspnOdds(r, log, signal);
  if (res.failedLeagues.length === valid.length) {
    throw new Error(`Odds fetch failed for every league: ${res.warnings.join(" | ")}`);
  }
  return {
    fetchedAt,
    source: "espn",
    games: res.games,
    warnings: [
      ...pre,
      "Using ESPN fallback odds (single book, limited markets). Set ODDS_API_KEY for multi-book odds incl. Pinnacle.",
      ...res.warnings,
    ],
  };
}
