// ESPN fallback odds source (no API key).
//
// Scoreboard: site.api.espn.com/apis/site/v2/sports/{sport}/{league}/scoreboard?dates=YYYYMMDD[-YYYYMMDD]
//   events[].competitions[0].odds[] — observed shapes (Dec 2026):
//   {
//     provider: { id: "100", name: "DraftKings" },
//     details: "MIN -3.5", spread: -3.5 (HOME line), overUnder: 47.5,
//     homeTeamOdds / awayTeamOdds: { favorite, underdog, team, [moneyLine], [spreadOdds] },
//     moneyline:   { home: { open: {odds:"+105"}, close: {odds:"-194"} }, away: {...}, [draw: {...}] },
//     pointSpread: { home: { open: {line:"+1.5",odds:"-110"}, close: {line:"-3.5",odds:"-112"} }, away: {...} },
//     total:       { over: { close: {line:"o47.5",odds:"-102"} }, under: { close: {line:"u47.5",odds:"-117"} } },
//     [drawOdds: { moneyLine: 290 }]   (soccer)
//     [overOdds, underOdds]            (summary pickcenter only)
//   }
//   Pre-game, "close" holds the current price (some feeds use "current"). Finished games may have odds: [null].
// Summary: .../summary?event={id} -> pickcenter[] in the same shape plus flat moneyLine/spreadOdds/overOdds/underOdds.
//
// Date ranges (dates=A-B) currently return HTTP 400, so we request one scoreboard per (US Eastern) day.

import pLimit from "p-limit";
import { fetchJson } from "../../http.js";
import type { BetAnalysisRequest, BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../types.js";
import { LEAGUES, errMsg, inWindow, marketsOf } from "./leagues.js";

const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports";
const MAX_SUMMARY_PER_LEAGUE = 12;
const MAX_DAYS = 8;
const ASSUMED_JUICE = -110;

// ---------- small parsing helpers ----------

/** "+105" | "-110" | 105 | "EVEN" -> American odds number, or undefined. */
export function parseAmerican(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  if (typeof v === "string") {
    const s = v.trim().toUpperCase();
    if (s === "EVEN" || s === "EV") return 100;
    if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return undefined;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) < 100) return undefined;
  return Math.round(n);
}

/** "-3.5" | "+1.5" | "o47.5" | "u6.5" | "PK" | 47.5 -> number. */
export function parseLine(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  const s = String(v).trim().toLowerCase().replace(/^[ou]/, "");
  if (s === "pk" || s === "even") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

const PROVIDER_KEYS: Record<string, string> = {
  draftkings: "draftkings",
  fanduel: "fanduel",
  espnbet: "espnbet",
  "espn bet": "espnbet",
  caesars: "caesars",
  "caesars sportsbook": "caesars",
  "caesars sportsbook (new jersey)": "caesars",
  "william hill": "williamhill_us",
  betmgm: "betmgm",
  bet365: "bet365",
  consensus: "consensus",
  numberfire: "numberfire",
  "teamrankings.com": "teamrankings",
};

export function bookKey(providerName: string): string {
  const s = providerName.trim().toLowerCase();
  return PROVIDER_KEYS[s] ?? s.replace(/[^a-z0-9]+/g, "");
}

/** Current price block from {current, close, open}: current > close; open is stale and not used. */
const cur = (side: any): any => side?.current ?? side?.close;

interface Teams {
  home: string;
  away: string;
  homeAbbr?: string;
  awayAbbr?: string;
}

interface EspnNormalizeStats {
  assumedJuice: number; // count of markets where -110 was filled in
  soccerNoDraw: number; // soccer h2h dropped because draw price missing
}

/**
 * One ESPN odds object (scoreboard odds[] or summary pickcenter[]) -> BookMarkets.
 * Exported for testing.
 */
export function marketsFromEspnOdds(
  o: any,
  teams: Teams,
  sport: GameOdds["sport"],
  wanted: MarketKey[],
  stats: EspnNormalizeStats,
): BookMarket[] {
  if (!o || typeof o !== "object") return [];
  const providerName: string = o.provider?.displayName ?? o.provider?.name ?? "espn";
  const book = bookKey(providerName);
  const out: BookMarket[] = [];
  const mk = (key: MarketKey, outcomes: BookOutcome[]) => out.push({ book, bookTitle: providerName, key, outcomes });

  // --- h2h ---
  if (wanted.includes("h2h")) {
    const h = parseAmerican(cur(o.moneyline?.home)?.odds) ?? parseAmerican(o.homeTeamOdds?.moneyLine);
    const a = parseAmerican(cur(o.moneyline?.away)?.odds) ?? parseAmerican(o.awayTeamOdds?.moneyLine);
    const d = parseAmerican(cur(o.moneyline?.draw)?.odds) ?? parseAmerican(o.drawOdds?.moneyLine);
    if (h != null && a != null) {
      if (sport === "soccer") {
        if (d != null) {
          mk("h2h", [
            { name: teams.home, price: h },
            { name: teams.away, price: a },
            { name: "Draw", price: d },
          ]);
        } else stats.soccerNoDraw++;
      } else {
        mk("h2h", [
          { name: teams.home, price: h },
          { name: teams.away, price: a },
        ]);
      }
    }
  }

  // --- spreads ---
  if (wanted.includes("spreads")) {
    const hb = cur(o.pointSpread?.home);
    const ab = cur(o.pointSpread?.away);
    let hp = parseLine(hb?.line);
    let ap = parseLine(ab?.line);
    if (hp == null && ap != null) hp = -ap;
    if (hp == null) hp = parseLine(o.spread); // top-level spread is the HOME line
    if (hp == null) hp = spreadFromDetails(o.details, teams);
    if (hp != null) {
      if (ap == null) ap = -hp;
      let hPrice = parseAmerican(hb?.odds) ?? parseAmerican(o.homeTeamOdds?.spreadOdds);
      let aPrice = parseAmerican(ab?.odds) ?? parseAmerican(o.awayTeamOdds?.spreadOdds);
      if (hPrice == null || aPrice == null) {
        stats.assumedJuice++;
        hPrice ??= ASSUMED_JUICE;
        aPrice ??= ASSUMED_JUICE;
      }
      mk("spreads", [
        { name: teams.home, price: hPrice, point: hp },
        { name: teams.away, price: aPrice, point: ap },
      ]);
    }
  }

  // --- totals ---
  if (wanted.includes("totals")) {
    const ob = cur(o.total?.over);
    const ub = cur(o.total?.under);
    const line = parseLine(ob?.line) ?? parseLine(ub?.line) ?? parseLine(o.overUnder);
    if (line != null && line > 0) {
      let op = parseAmerican(ob?.odds) ?? parseAmerican(o.overOdds);
      let up = parseAmerican(ub?.odds) ?? parseAmerican(o.underOdds);
      if (op == null || up == null) {
        stats.assumedJuice++;
        op ??= ASSUMED_JUICE;
        up ??= ASSUMED_JUICE;
      }
      const uLine = parseLine(ub?.line) ?? line;
      mk("totals", [
        { name: "Over", price: op, point: parseLine(ob?.line) ?? line },
        { name: "Under", price: up, point: uLine },
      ]);
    }
  }
  return out;
}

/** "MIN -3.5" -> home line, using team abbreviations. "EVEN"/"PK" -> 0. */
function spreadFromDetails(details: unknown, t: Teams): number | undefined {
  if (typeof details !== "string") return undefined;
  const s = details.trim();
  if (/^(even|pk|pick'?em)$/i.test(s)) return 0;
  const m = /^(\S+)\s+([+-]?\d+(?:\.\d+)?)$/.exec(s);
  if (!m) return undefined;
  const n = Number(m[2]);
  // Soccer/hockey "details" is often a moneyline ("CHE +105", "WSH -148"): not a spread.
  if (!Number.isFinite(n) || Math.abs(n) >= 100) return undefined;
  if (t.homeAbbr && m[1] === t.homeAbbr) return n;
  if (t.awayAbbr && m[1] === t.awayAbbr) return -n;
  return undefined;
}

function teamsOf(comp: any): Teams | undefined {
  const cs: any[] = comp?.competitors ?? [];
  const h = cs.find((c) => c.homeAway === "home")?.team;
  const a = cs.find((c) => c.homeAway === "away")?.team;
  const home = h?.displayName ?? h?.name;
  const away = a?.displayName ?? a?.name;
  if (!home || !away) return undefined;
  return { home, away, homeAbbr: h?.abbreviation, awayAbbr: a?.abbreviation };
}

/** De-dup: one BookMarket per book x market (first wins; scoreboard before summary). */
function dedupe(markets: BookMarket[]): BookMarket[] {
  const seen = new Set<string>();
  return markets.filter((m) => {
    const k = `${m.book}|${m.key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------- dates (ESPN scoreboards are keyed by US Eastern calendar day) ----------

const etDay = (ms: number) => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(ms)); // "2026-12-20"
  return p.replace(/-/g, "");
};

export function espnDays(now: number, hoursAhead: number): string[] {
  const h = hoursAhead > 0 ? hoursAhead : 72;
  const days: string[] = [];
  for (let t = now; days.length < MAX_DAYS; t += 24 * 3600_000) {
    const d = etDay(t);
    if (!days.includes(d)) days.push(d);
    if (t >= now + h * 3600_000) break;
  }
  const last = etDay(now + h * 3600_000);
  if (!days.includes(last) && days.length < MAX_DAYS) days.push(last);
  return days;
}

// ---------- fetching ----------

export interface EspnResult {
  games: GameOdds[];
  warnings: string[];
  failedLeagues: LeagueKey[];
}

async function fetchScoreboardEvents(
  base: string,
  days: string[],
  signal: AbortSignal,
  log: (m: string) => void,
  tag: string,
): Promise<{ events: any[]; errors: string[] }> {
  const errors: string[] = [];
  // The documented range form (dates=A-B) returns HTTP 400 as of Dec 2026, so go day by day.
  log(`[espn] ${tag}: fetching scoreboards for ${days.join(", ")}`);
  const limit = pLimit(4);
  const results = await Promise.all(
    days.map((d) =>
      limit(async () => {
        try {
          const j = await fetchJson<any>(`${base}/scoreboard?dates=${d}&limit=300`, { signal });
          return (j?.events ?? []) as any[];
        } catch (e) {
          if (signal.aborted) throw e;
          errors.push(`${d}: ${errMsg(e)}`);
          return [] as any[];
        }
      }),
    ),
  );
  const byId = new Map<string, any>();
  for (const ev of results.flat()) if (ev?.id && !byId.has(ev.id)) byId.set(ev.id, ev);
  return { events: [...byId.values()], errors };
}

async function fetchLeague(
  league: LeagueKey,
  req: BetAnalysisRequest,
  wanted: MarketKey[],
  now: number,
  log: (m: string) => void,
  signal: AbortSignal,
): Promise<{ games: GameOdds[]; warnings: string[]; failed: boolean }> {
  const info = LEAGUES[league];
  const base = `${ESPN_BASE}/${info.espnSport}/${info.espnLeague}`;
  const warnings: string[] = [];
  const days = espnDays(now, req.hoursAhead);
  const { events, errors } = await fetchScoreboardEvents(base, days, signal, log, league);
  if (errors.length === days.length && !events.length) {
    return { games: [], warnings: [`${league}: ESPN scoreboard failed (${errors[0]})`], failed: true };
  }
  if (errors.length) warnings.push(`${league}: ESPN scoreboard failed for ${errors.length}/${days.length} day(s): ${errors[0]}`);

  const stats: EspnNormalizeStats = { assumedJuice: 0, soccerNoDraw: 0 };
  const games: GameOdds[] = [];
  const needSummary: { game: GameOdds; teams: Teams }[] = [];

  for (const ev of events) {
    const comp = ev?.competitions?.[0];
    const state = ev?.status?.type?.state ?? comp?.status?.type?.state;
    if (state && state !== "pre") continue;
    const commenceRaw = comp?.date ?? ev?.date;
    if (!commenceRaw) continue;
    const commence = new Date(commenceRaw).toISOString();
    if (!inWindow(commence, now, req.hoursAhead)) continue;
    const teams = teamsOf(comp);
    if (!teams) continue;
    const markets = dedupe(
      ((comp?.odds ?? []) as any[]).flatMap((o) => marketsFromEspnOdds(o, teams, info.sport, wanted, stats)),
    );
    const game: GameOdds = { id: String(ev.id), league, sport: info.sport, commence, home: teams.home, away: teams.away, markets };
    games.push(game);
    if (!markets.length) needSummary.push({ game, teams });
  }

  // Summary pickcenter fallback for games the scoreboard had no odds for (bounded).
  if (needSummary.length) {
    // soonest games first: ESPN posts lines roughly a day out, so later games rarely have any
    needSummary.sort((a, b) => a.game.commence.localeCompare(b.game.commence));
    const batch = needSummary.slice(0, MAX_SUMMARY_PER_LEAGUE);
    const limit = pLimit(4);
    let filled = 0;
    let failed = 0;
    await Promise.all(
      batch.map(({ game, teams }) =>
        limit(async () => {
          try {
            const s = await fetchJson<any>(`${base}/summary?event=${game.id}`, { signal, retries: 1 });
            const list: any[] = s?.pickcenter?.length ? s.pickcenter : (s?.odds ?? []);
            const m = dedupe(list.flatMap((o) => marketsFromEspnOdds(o, teams, info.sport, wanted, stats)));
            if (m.length) {
              game.markets = m;
              filled++;
            }
          } catch (e) {
            if (signal.aborted) throw e;
            failed++;
          }
        }),
      ),
    );
    log(
      `[espn] ${league}: ${needSummary.length} game(s) without scoreboard odds; checked ${batch.length} summaries, filled ${filled}` +
        (failed ? `, ${failed} failed` : ""),
    );
  }

  const withOdds = games.filter((g) => g.markets.length);
  const noOdds = games.length - withOdds.length;
  if (!games.length) warnings.push(`${league}: no upcoming games on ESPN in the next ${req.hoursAhead}h`);
  else if (noOdds) warnings.push(`${league}: ${noOdds}/${games.length} upcoming game(s) have no ESPN odds posted yet (skipped)`);
  if (stats.assumedJuice)
    warnings.push(`${league}: ${stats.assumedJuice} spread/total market(s) had no juice on ESPN; assumed ${ASSUMED_JUICE}`);
  if (stats.soccerNoDraw) warnings.push(`${league}: ${stats.soccerNoDraw} soccer moneyline(s) dropped (no draw price)`);
  if (withOdds.length) {
    const books = [...new Set(withOdds.flatMap((g) => g.markets.map((m) => m.book)))];
    if (books.length === 1)
      warnings.push(`${league}: ESPN exposes a single book (${books[0]}); no cross-book consensus available — set ODDS_API_KEY for more books`);
  }
  log(`[espn] ${league}: ${games.length} upcoming game(s), ${withOdds.length} with odds`);
  withOdds.sort((a, b) => a.commence.localeCompare(b.commence));
  return { games: withOdds, warnings, failed: false };
}

export async function fetchEspnOdds(
  req: BetAnalysisRequest,
  log: (msg: string) => void,
  signal: AbortSignal,
): Promise<EspnResult> {
  const wanted = marketsOf(req.markets);
  const leagues = [...new Set(req.leagues)].filter((l) => LEAGUES[l]);
  const now = Date.now();
  const limit = pLimit(3);
  const results = await Promise.all(
    leagues.map((league) =>
      limit(async () => {
        try {
          return { league, ...(await fetchLeague(league, req, wanted, now, log, signal)) };
        } catch (e) {
          if (signal.aborted) throw e;
          return { league, games: [] as GameOdds[], warnings: [`${league}: ESPN odds failed: ${errMsg(e)}`], failed: true };
        }
      }),
    ),
  );
  return {
    games: results.flatMap((r) => r.games),
    warnings: results.flatMap((r) => r.warnings),
    failedLeagues: results.filter((r) => r.failed).map((r) => r.league),
  };
}
