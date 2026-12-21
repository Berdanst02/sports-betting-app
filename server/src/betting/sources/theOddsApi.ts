// The Odds API v4 source (https://the-odds-api.com/liveapi/guides/v4/).
//
//   GET /v4/sports/{sport}/odds?apiKey&regions&markets&oddsFormat=american&dateFormat=iso
//
// Quota: cost = (#markets) x (#regions) per call (no cost when no events are returned).
// Every response carries x-requests-remaining / x-requests-used / x-requests-last.
// http.ts' helpers don't expose headers, so this file has a tiny fetch wrapper.

import type { BetAnalysisRequest, BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey, OddsSnapshot } from "../types.js";
import { LEAGUES, errMsg, inWindow, marketsOf } from "./leagues.js";

const BASE = "https://api.the-odds-api.com/v4";
/** us + us2 for US retail books, eu to get Pinnacle as the sharp reference. */
export const ODDS_API_REGIONS = ["us", "us2", "eu"];

// ---------- raw response shape (from the v4 docs) ----------
export interface OddsApiOutcome {
  name: string;
  price: number;
  point?: number;
}
export interface OddsApiMarket {
  key: string;
  last_update?: string;
  outcomes: OddsApiOutcome[];
}
export interface OddsApiBookmaker {
  key: string;
  title: string;
  last_update?: string;
  markets: OddsApiMarket[];
}
export interface OddsApiEvent {
  id: string;
  sport_key: string;
  sport_title?: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: OddsApiBookmaker[];
}

// ---------- normalization (pure; unit-tested against fixtures) ----------
export interface NormalizeOpts {
  markets: MarketKey[];
  hoursAhead: number;
  /** epoch ms; defaults to Date.now() */
  now?: number;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export function normalizeOddsApiEvents(raw: OddsApiEvent[], league: LeagueKey, opts: NormalizeOpts): GameOdds[] {
  const now = opts.now ?? Date.now();
  const wanted = new Set<string>(opts.markets);
  const info = LEAGUES[league];
  const games: GameOdds[] = [];
  for (const ev of Array.isArray(raw) ? raw : []) {
    if (!ev?.id || !ev.home_team || !ev.away_team || !ev.commence_time) continue;
    const commence = new Date(ev.commence_time).toISOString();
    if (!inWindow(commence, now, opts.hoursAhead)) continue;
    const markets: BookMarket[] = [];
    for (const bm of ev.bookmakers ?? []) {
      const seen = new Set<string>();
      for (const m of bm.markets ?? []) {
        // skip h2h_lay, outrights, etc. and duplicates
        if (!wanted.has(m.key) || seen.has(m.key)) continue;
        const outcomes: BookOutcome[] = [];
        for (const o of m.outcomes ?? []) {
          if (!o?.name || !finite(o.price)) continue;
          if (m.key !== "h2h" && !finite(o.point)) continue;
          const out: BookOutcome = { name: o.name, price: Math.round(o.price) };
          if (m.key !== "h2h" && finite(o.point)) out.point = o.point;
          outcomes.push(out);
        }
        if (outcomes.length < 2) continue;
        seen.add(m.key);
        markets.push({
          book: bm.key,
          bookTitle: bm.title,
          key: m.key as MarketKey,
          outcomes,
          lastUpdate: m.last_update ?? bm.last_update,
        });
      }
    }
    games.push({
      id: ev.id,
      league,
      sport: info.sport,
      commence,
      home: ev.home_team,
      away: ev.away_team,
      markets,
    });
  }
  games.sort((a, b) => a.commence.localeCompare(b.commence));
  return games;
}

// ---------- HTTP with headers ----------
interface RawResponse {
  status: number;
  body: string;
  headers: Headers;
}

async function getWithHeaders(url: string, signal: AbortSignal, timeoutMs = 20000): Promise<RawResponse> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason);
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: ctrl.signal });
    return { status: res.status, body: await res.text(), headers: res.headers };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

const num = (h: string | null) => {
  if (h == null || h === "") return undefined;
  const n = Number(h);
  return Number.isFinite(n) ? n : undefined;
};

/** Strip the api key from anything we log or warn about. */
const redact = (s: string) => s.replace(/apiKey=[^&\s]+/gi, "apiKey=***");

function apiErrorText(body: string): string {
  try {
    const j = JSON.parse(body);
    return String(j?.message ?? j?.error_code ?? body).slice(0, 200);
  } catch {
    return body.slice(0, 200);
  }
}

export interface OddsApiResult {
  games: GameOdds[];
  warnings: string[];
  quota: { remaining?: number; used?: number };
  failedLeagues: LeagueKey[];
}

export async function fetchTheOddsApi(
  req: BetAnalysisRequest,
  apiKey: string,
  log: (msg: string) => void,
  signal: AbortSignal,
): Promise<OddsApiResult> {
  const markets = marketsOf(req.markets);
  const leagues = [...new Set(req.leagues)].filter((l) => LEAGUES[l]);
  const perCall = markets.length * ODDS_API_REGIONS.length;
  log(
    `[the-odds-api] ${leagues.length} league(s) x ${markets.length} market(s) x ${ODDS_API_REGIONS.length} region(s) ` +
      `= up to ${perCall * leagues.length} quota credits (${perCall}/league; leagues with no events cost 0)`,
  );

  const warnings: string[] = [];
  const failedLeagues: LeagueKey[] = [];
  const games: GameOdds[] = [];
  const quota: { remaining?: number; used?: number } = {};
  let authFailed = false;

  const now = Date.now();
  const from = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
  const to = new Date(now + (req.hoursAhead > 0 ? req.hoursAhead : 72) * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");

  // Sequential on purpose: tiny number of calls, and it keeps us clear of the API's
  // per-second rate limit (429). Stops early on a bad key.
  for (const league of leagues) {
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
    if (authFailed) {
      failedLeagues.push(league);
      continue;
    }
    const sport = LEAGUES[league].oddsApiKey;
    const qs = new URLSearchParams({
      apiKey,
      regions: ODDS_API_REGIONS.join(","),
      markets: markets.join(","),
      oddsFormat: "american",
      dateFormat: "iso",
      commenceTimeFrom: from,
      commenceTimeTo: to,
    });
    const url = `${BASE}/sports/${sport}/odds?${qs}`;
    try {
      let res = await getWithHeaders(url, signal);
      if (res.status === 429) {
        // frequency limit: back off once
        log(`[the-odds-api] ${league}: 429, retrying in 1.5s`);
        await new Promise((r) => setTimeout(r, 1500));
        res = await getWithHeaders(url, signal);
      }
      const remaining = num(res.headers.get("x-requests-remaining"));
      const used = num(res.headers.get("x-requests-used"));
      const last = num(res.headers.get("x-requests-last"));
      if (remaining != null) quota.remaining = remaining;
      if (used != null) quota.used = used;

      if (res.status === 401) {
        authFailed = true;
        failedLeagues.push(league);
        warnings.push(`The Odds API rejected ODDS_API_KEY (401): ${apiErrorText(res.body)}. Check the key / plan.`);
        continue;
      }
      if (res.status === 422) {
        failedLeagues.push(league);
        warnings.push(`${league}: The Odds API rejected the request parameters (422): ${apiErrorText(res.body)}`);
        continue;
      }
      if (res.status === 429) {
        failedLeagues.push(league);
        const msg = apiErrorText(res.body);
        warnings.push(
          `${league}: The Odds API rate limit / quota exhausted (429)${quota.remaining === 0 ? " - no credits remaining" : ""}: ${msg}`,
        );
        continue;
      }
      if (res.status === 404) {
        failedLeagues.push(league);
        warnings.push(`${league}: unknown or inactive sport key ${sport} (404)`);
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        failedLeagues.push(league);
        warnings.push(`${league}: The Odds API HTTP ${res.status}: ${apiErrorText(res.body)}`);
        continue;
      }
      const raw = JSON.parse(res.body) as OddsApiEvent[];
      const g = normalizeOddsApiEvents(raw, league, { markets, hoursAhead: req.hoursAhead, now });
      log(
        `[the-odds-api] ${league}: ${raw.length} event(s), ${g.length} in window; cost ${last ?? "?"}, remaining ${remaining ?? "?"}`,
      );
      if (!g.length) warnings.push(`${league}: no upcoming games with odds in the next ${req.hoursAhead}h`);
      games.push(...g);
    } catch (e) {
      if (signal.aborted) throw e;
      failedLeagues.push(league);
      warnings.push(`${league}: The Odds API request failed: ${redact(errMsg(e))}`);
    }
  }
  if (quota.remaining != null) log(`[the-odds-api] quota: used ${quota.used ?? "?"}, remaining ${quota.remaining}`);
  if (quota.remaining != null && quota.remaining < perCall * leagues.length) {
    warnings.push(`The Odds API quota is low: ${quota.remaining} credits left (~${perCall} per league per run).`);
  }
  return { games, warnings, quota, failedLeagues };
}
