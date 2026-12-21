// Prediction-market prices (Kalshi + Polymarket) as two extra low-margin reference "books".
// Read-only public market data only: no login, no keys, no trading.
//
// KALSHI  Trade API v2 (documented public market data, https://docs.kalshi.com)
//   GET https://api.elections.kalshi.com/trade-api/v2/events?series_ticker={S}&status=open
//        &with_nested_markets=true&with_milestones=true&limit=200[&cursor=..]
//   Series per league: game winner KX{NFL|NBA|NHL|NCAAMB|NCAAF|MLB}GAME, spread ladder KX..SPREAD
//   ("Kansas City wins by over 3.5 points?"), total ladder KX..TOTAL ("Over 47.5 points").
//   Event ticker = SERIES-{YYMONDD}{AWAY}{HOME}; the suffix after the series is shared by the game, spread and
//   total events of one game. Game event: 2 binary markets, one per team (yes_sub_title = city/school,
//   custom_strike = {football_team|basketball_team|hockey_team: uuid}). milestones[] (same response) carry the real
//   start_date, status and details.home_team_id/away_team_id. Prices: yes_bid/ask_dollars, no_bid/ask_dollars.
//   Tie (NFL) settles 50/50; OT/shootout counts (market = "who wins the game").
//
// POLYMARKET  Gamma API (documented public, https://docs.polymarket.com)
//   GET https://gamma-api.polymarket.com/markets?tag_id={T}&sports_market_types=moneyline&closed=false
//        &end_date_min=ISO&end_date_max=ISO&limit=100&offset=N
//   (game markets end at kick-off: endDate = gameStartTime). Spreads/totals: sports_market_types=spreads|totals,
//   ordered by liquidityNum desc (the most liquid line is the main line). Market: outcomes '["Patriots","Chiefs"]'
//   (US leagues list AWAY first), bestBid/bestAsk = price of outcome[0] token (outcome[1] ask = 1 - bestBid),
//   line (spreads: outcome[0]'s handicap, e.g. -3.5; totals: the total), gameStartTime "2026-12-22 01:15:00+00".
//   Pro team names are nicknames -> full names via saoFullName; college names are already full.
//   "Overtime is included if played"; NFL ties resolve 50-50.
//
// Price -> American odds: implied probability = best ASK of each side (what it costs to buy), so the pair
// carries the real bid/ask spread like a vig. Markets with no bid/ask or a spread > 10c are skipped,
// as are games already started. Exchange fees are NOT included (see caveats in predmarkets.check.ts).
import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { LEAGUES, inWindow } from "../leagues.js";
import { getPage } from "../webOdds.js";
import { saoFullName } from "./scoresandodds.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

export const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";
export const GAMMA_BASE = "https://gamma-api.polymarket.com";
export const MAX_SPREAD = 0.1; // dollars (10 cents) between bid and ask
const MIN_P = 0.02;
const MAX_P = 0.98;

// ---------------- shared helpers ----------------

/** Probability (0..1) -> American odds. 0.6 -> -150, 0.4 -> +150. */
export function probToAmerican(p: number): number {
  if (!(p > 0 && p < 1)) return NaN;
  return p >= 0.5 ? -Math.round((100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p);
}

const num = (x: unknown): number | undefined => {
  const n = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** Two-sided quote is usable: bid > 0, ask present, spread <= 10c, ask not at the extremes. */
export function liquid(bid: number | undefined, ask: number | undefined): boolean {
  return bid != null && ask != null && bid > 0 && ask >= bid && ask - bid <= MAX_SPREAD + 1e-9 && ask >= MIN_P && ask <= MAX_P;
}

export interface PmStats {
  events: number;
  games: number;
  illiquid: number;
  started: number;
  unmapped: number;
  /** A few raw team labels that could not be mapped to full names (for logs). */
  unmappedNames: string[];
}
const newStats = (): PmStats => ({ events: 0, games: 0, illiquid: 0, started: 0, unmapped: 0, unmappedNames: [] });
const noteUnmapped = (st: PmStats, ...names: string[]) => {
  st.unmapped++;
  for (const n of names) if (st.unmappedNames.length < 6 && !st.unmappedNames.includes(n)) st.unmappedNames.push(n);
};

const LIVE_STATUS = /progress|live|final|complete|closed|ended|half|settled|cancel|postpone/i;

// ---------------- full names for Kalshi pro teams ----------------
// Kalshi yes_sub_title is the city, with a letter when a city has two teams ("Los Angeles R", "New York J").
const PRO: Partial<Record<LeagueKey, string>> = {
  nfl:
    "Arizona:Cardinals|Atlanta:Falcons|Baltimore:Ravens|Buffalo:Bills|Carolina:Panthers|Chicago:Bears|Cincinnati:Bengals|" +
    "Cleveland:Browns|Dallas:Cowboys|Denver:Broncos|Detroit:Lions|Green Bay:Packers|Houston:Texans|Indianapolis:Colts|" +
    "Jacksonville:Jaguars|Kansas City:Chiefs|Las Vegas:Raiders|Los Angeles:Chargers|Los Angeles:Rams|Miami:Dolphins|" +
    "Minnesota:Vikings|New England:Patriots|New Orleans:Saints|New York:Giants|New York:Jets|Philadelphia:Eagles|" +
    "Pittsburgh:Steelers|San Francisco:49ers|Seattle:Seahawks|Tampa Bay:Buccaneers|Tennessee:Titans|Washington:Commanders",
  nba:
    "Atlanta:Hawks|Boston:Celtics|Brooklyn:Nets|Charlotte:Hornets|Chicago:Bulls|Cleveland:Cavaliers|Dallas:Mavericks|" +
    "Denver:Nuggets|Detroit:Pistons|Golden State:Warriors|Houston:Rockets|Indiana:Pacers|Los Angeles:Clippers|" +
    "Los Angeles:Lakers|Memphis:Grizzlies|Miami:Heat|Milwaukee:Bucks|Minnesota:Timberwolves|New Orleans:Pelicans|" +
    "New York:Knicks|Oklahoma City:Thunder|Orlando:Magic|Philadelphia:76ers|Phoenix:Suns|Portland:Trail Blazers|" +
    "Sacramento:Kings|San Antonio:Spurs|Toronto:Raptors|Utah:Jazz|Washington:Wizards",
  nhl:
    "Anaheim:Ducks|Boston:Bruins|Buffalo:Sabres|Calgary:Flames|Carolina:Hurricanes|Chicago:Blackhawks|Colorado:Avalanche|" +
    "Columbus:Blue Jackets|Dallas:Stars|Detroit:Red Wings|Edmonton:Oilers|Florida:Panthers|Los Angeles:Kings|" +
    "Minnesota:Wild|Montreal:Canadiens|Nashville:Predators|New Jersey:Devils|New York:Islanders|New York:Rangers|" +
    "Ottawa:Senators|Philadelphia:Flyers|Pittsburgh:Penguins|San Jose:Sharks|Seattle:Kraken|St. Louis:Blues|" +
    "Tampa Bay:Lightning|Toronto:Maple Leafs|Utah:Mammoth|Vancouver:Canucks|Vegas:Golden Knights|Washington:Capitals|" +
    "Winnipeg:Jets",
  mlb:
    "Arizona:Diamondbacks|Atlanta:Braves|Baltimore:Orioles|Boston:Red Sox|Chicago:Cubs|Chicago:White Sox|Cincinnati:Reds|" +
    "Cleveland:Guardians|Colorado:Rockies|Detroit:Tigers|Houston:Astros|Kansas City:Royals|Los Angeles:Angels|" +
    "Los Angeles:Dodgers|Miami:Marlins|Milwaukee:Brewers|Minnesota:Twins|New York:Mets|New York:Yankees|:Athletics|" +
    "Philadelphia:Phillies|Pittsburgh:Pirates|San Diego:Padres|San Francisco:Giants|Seattle:Mariners|St. Louis:Cardinals|" +
    "Tampa Bay:Rays|Texas:Rangers|Toronto:Blue Jays|Washington:Nationals",
};
const low = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

/** Kalshi "Los Angeles R" / "Kansas City" / "Athletics" -> "Los Angeles Rams" / ... ; college names returned as-is. */
export function kalshiFullName(league: LeagueKey, label: string): string {
  const list = PRO[league];
  if (!list) return label.trim();
  const teams = list.split("|").map((t) => {
    const [city, nick] = t.split(":");
    return { city: low(city), nick: low(nick), full: `${city} ${nick}`.trim() };
  });
  const l = low(label);
  const byNick = teams.find((t) => t.nick === l || low(t.full) === l);
  if (byNick) return byNick.full;
  const sameCity = teams.filter((t) => t.city === l);
  if (sameCity.length === 1) return sameCity[0].full;
  // "los angeles r" -> city "los angeles" + nickname starting with / initials "r"
  for (const t of teams) {
    if (!t.city || !l.startsWith(t.city + " ")) continue;
    const suf = l.slice(t.city.length + 1).replace(/ /g, "");
    const initials = t.nick.split(" ").map((w) => w[0]).join("");
    if (t.nick.replace(/ /g, "").startsWith(suf) || initials === suf) return t.full;
  }
  return label.trim();
}

/** True if `name` is one of the league's full pro team names ("Kansas City Chiefs"). */
export function isProFull(league: LeagueKey, name: string): boolean {
  const list = PRO[league];
  if (!list) return true;
  return list.split("|").some((t) => low(t.replace(":", " ")) === low(name));
}

// ---------------- Kalshi ----------------

export const KALSHI_SERIES: Partial<Record<LeagueKey, { game: string; spread: string; total: string }>> = {
  nfl: { game: "KXNFLGAME", spread: "KXNFLSPREAD", total: "KXNFLTOTAL" },
  nba: { game: "KXNBAGAME", spread: "KXNBASPREAD", total: "KXNBATOTAL" },
  nhl: { game: "KXNHLGAME", spread: "KXNHLSPREAD", total: "KXNHLTOTAL" },
  ncaab: { game: "KXNCAAMBGAME", spread: "KXNCAAMBSPREAD", total: "KXNCAAMBTOTAL" },
  ncaaf: { game: "KXNCAAFGAME", spread: "KXNCAAFSPREAD", total: "KXNCAAFTOTAL" },
  mlb: { game: "KXMLBGAME", spread: "KXMLBSPREAD", total: "KXMLBTOTAL" },
};
/** Fallback when no milestone: expected_expiration_time is ~3 h after the scheduled start. */
const KALSHI_EXP_OFFSET_H = 3;

export interface KalshiResponse {
  events?: any[];
  milestones?: any[];
  cursor?: string;
}

const suffixOf = (eventTicker: string) => eventTicker.slice(eventTicker.indexOf("-") + 1);

interface KTeam {
  label: string;
  name: string;
  teamId?: string;
  bid?: number;
  ask?: number;
}

/** Pick the ladder rung whose YES mid is closest to 50% (the "main line"). */
function mainRung<T extends { bid: number; ask: number }>(rungs: T[]): T | undefined {
  return rungs.sort((a, b) => Math.abs((a.bid + a.ask) / 2 - 0.5) - Math.abs((b.bid + b.ask) / 2 - 0.5))[0];
}

/**
 * Parse Kalshi game (+ optional spread / total) event responses into GameOdds with book "kalshi".
 * Pure: exported for tests. Games started before `now` (or with a live milestone status) are skipped.
 */
export function parseKalshi(
  game: KalshiResponse,
  spread: KalshiResponse | undefined,
  total: KalshiResponse | undefined,
  league: LeagueKey,
  wanted: MarketKey[],
  now: number,
  stats: PmStats = newStats(),
): GameOdds[] {
  const sport = LEAGUES[league].sport;
  if (sport === "soccer") return []; // 3-way soccer not mapped
  const milestones = [...(game.milestones ?? []), ...(spread?.milestones ?? []), ...(total?.milestones ?? [])];
  const msFor = (eventTicker: string) =>
    milestones.find(
      (m) =>
        m?.details?.main_game_event_ticker === eventTicker ||
        (Array.isArray(m?.primary_event_tickers) && m.primary_event_tickers.includes(eventTicker)),
    );
  const bySuffix = (r: KalshiResponse | undefined) => {
    const map = new Map<string, any>();
    for (const e of r?.events ?? []) if (e?.event_ticker) map.set(suffixOf(e.event_ticker), e);
    return map;
  };
  const spreads = bySuffix(spread);
  const totals = bySuffix(total);
  const out: GameOdds[] = [];
  const tsOf = (iso: unknown) => (typeof iso === "string" ? Date.parse(iso) : NaN);

  for (const ev of game.events ?? []) {
    const mkts: any[] = (ev?.markets ?? []).filter((m: any) => m?.status === "active" || m?.status === "open" || m?.status == null);
    if (!ev?.event_ticker || mkts.length !== 2) continue;
    stats.events++;
    const ms = msFor(ev.event_ticker);
    const status = String(ms?.details?.status ?? "");
    let start = tsOf(ms?.start_date);
    if (!Number.isFinite(start)) start = tsOf(mkts[0].expected_expiration_time) - KALSHI_EXP_OFFSET_H * 3600_000;
    if (!Number.isFinite(start)) continue;
    if (start <= now || LIVE_STATUS.test(status)) {
      stats.started++;
      continue;
    }
    const teams: KTeam[] = mkts.map((m) => ({
      label: String(m.yes_sub_title ?? "").trim(),
      name: kalshiFullName(league, String(m.yes_sub_title ?? "")),
      teamId: Object.values(m.custom_strike ?? {})[0] as string | undefined,
      bid: num(m.yes_bid_dollars),
      ask: num(m.yes_ask_dollars),
    }));
    if (teams.some((t) => !t.label)) continue;
    // home: milestone team ids, else title "Away at|vs Home"
    let homeIdx = -1;
    const homeId = ms?.details?.home_team_id;
    if (homeId) homeIdx = teams.findIndex((t) => t.teamId === homeId);
    if (homeIdx < 0) {
      const parts = String(ms?.title ?? ev.title ?? "").split(/\s+(?:at|vs\.?|@)\s+/i);
      if (parts.length === 2) homeIdx = teams.findIndex((t) => low(t.label) === low(parts[1]));
    }
    if (homeIdx < 0) {
      noteUnmapped(stats, String(ev.title ?? ev.event_ticker));
      continue;
    }
    const home = teams[homeIdx];
    const away = teams[1 - homeIdx];
    // pro leagues must map to a full name ("Kansas City Chiefs"); college keeps the school name
    if (PRO[league] && (!isProFull(league, home.name) || !isProFull(league, away.name))) {
      noteUnmapped(stats, home.label, away.label);
      continue;
    }
    const markets: BookMarket[] = [];
    const lastUpdate = typeof ev.last_updated_ts === "string" ? ev.last_updated_ts : undefined;
    const push = (key: MarketKey, outcomes: BookOutcome[]) =>
      markets.push({ book: "kalshi", bookTitle: "Kalshi", key, outcomes, lastUpdate });
    const sfx = suffixOf(ev.event_ticker);

    if (wanted.includes("h2h")) {
      if (liquid(home.bid, home.ask) && liquid(away.bid, away.ask)) {
        push("h2h", [
          { name: home.name, price: probToAmerican(home.ask!) },
          { name: away.name, price: probToAmerican(away.ask!) },
        ]);
      } else stats.illiquid++;
    }

    if (wanted.includes("spreads") && spreads.has(sfx)) {
      // "{team label} wins by over X points" -> team -X (YES ask) vs other +X (NO ask)
      const rungs: { bid: number; ask: number; noAsk: number; fav: KTeam; dog: KTeam; x: number }[] = [];
      for (const m of spreads.get(sfx).markets ?? []) {
        const sub = String(m.yes_sub_title ?? m.title ?? "");
        const fav = [home, away].find((t) => sub.toLowerCase().startsWith(t.label.toLowerCase() + " wins by over"));
        const x = num(m.floor_strike);
        const bid = num(m.yes_bid_dollars);
        const ask = num(m.yes_ask_dollars);
        const noBid = num(m.no_bid_dollars);
        const noAsk = num(m.no_ask_dollars);
        if (!fav || x == null || x <= 0 || !liquid(bid, ask) || !liquid(noBid, noAsk)) continue;
        rungs.push({ bid: bid!, ask: ask!, noAsk: noAsk!, fav, dog: fav === home ? away : home, x });
      }
      const r = mainRung(rungs);
      if (r) {
        const favPt = -r.x;
        const o: BookOutcome[] = [
          { name: r.fav.name, price: probToAmerican(r.ask), point: favPt },
          { name: r.dog.name, price: probToAmerican(r.noAsk), point: -favPt },
        ];
        push("spreads", r.fav === home ? o : [o[1], o[0]]);
      } else stats.illiquid++;
    }

    if (wanted.includes("totals") && totals.has(sfx)) {
      const rungs: { bid: number; ask: number; noAsk: number; x: number }[] = [];
      for (const m of totals.get(sfx).markets ?? []) {
        const x = num(m.floor_strike);
        const bid = num(m.yes_bid_dollars);
        const ask = num(m.yes_ask_dollars);
        const noBid = num(m.no_bid_dollars);
        const noAsk = num(m.no_ask_dollars);
        if (!/^over\b/i.test(String(m.yes_sub_title ?? "")) && !/over/i.test(String(m.title ?? ""))) continue;
        if (x == null || x <= 0 || !liquid(bid, ask) || !liquid(noBid, noAsk)) continue;
        rungs.push({ bid: bid!, ask: ask!, noAsk: noAsk!, x });
      }
      const r = mainRung(rungs);
      if (r)
        push("totals", [
          { name: "Over", price: probToAmerican(r.ask), point: r.x },
          { name: "Under", price: probToAmerican(r.noAsk), point: r.x },
        ]);
      else stats.illiquid++;
    }

    if (!markets.length) continue;
    stats.games++;
    out.push({
      id: `kalshi-${sfx}`,
      league,
      sport,
      commence: new Date(start).toISOString(),
      home: home.name,
      away: away.name,
      markets,
    });
  }
  return out;
}

async function kalshiSeries(series: string, ctx: SiteCtx, maxPages = 3): Promise<KalshiResponse> {
  const all: KalshiResponse = { events: [], milestones: [] };
  let cursor = "";
  for (let p = 0; p < maxPages; p++) {
    await ctx.polite();
    const url =
      `${KALSHI_BASE}/events?series_ticker=${series}&status=open&with_nested_markets=true&with_milestones=true&limit=200` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
    const j = JSON.parse((await getPage(url, ctx.signal)).text) as KalshiResponse;
    if (!Array.isArray(j.events)) throw new Error(`Kalshi ${series}: unexpected response`);
    all.events!.push(...j.events);
    all.milestones!.push(...(j.milestones ?? []));
    cursor = j.cursor ?? "";
    if (!cursor || j.events.length < 200) break;
  }
  return all;
}

export const kalshiSite: WebOddsSite = {
  name: "Kalshi",
  leagues: Object.keys(KALSHI_SERIES) as LeagueKey[],
  async fetchLeague(league, wanted, ctx) {
    const s = KALSHI_SERIES[league];
    if (!s) return [];
    const game = await kalshiSeries(s.game, ctx);
    const opt = async (series: string) => {
      try {
        return await kalshiSeries(series, ctx, 2);
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        ctx.log(`[kalshi] ${league}: ${series} failed (${(e as Error).message})`);
        return undefined;
      }
    };
    const spread = wanted.includes("spreads") ? await opt(s.spread) : undefined;
    const total = wanted.includes("totals") ? await opt(s.total) : undefined;
    const stats = newStats();
    const games = parseKalshi(game, spread, total, league, wanted, ctx.now, stats).filter((g) =>
      inWindow(g.commence, ctx.now, ctx.hoursAhead),
    );
    ctx.log(
      `[kalshi] ${league}: ${stats.events} open events, ${games.length} upcoming game(s) in window; skipped ${stats.started} started, ` +
        `${stats.illiquid} illiquid market(s), ${stats.unmapped} unmapped${stats.unmappedNames.length ? ` (${stats.unmappedNames.join(", ")})` : ""}`,
    );
    return games;
  },
};

// ---------------- Polymarket ----------------

/** Gamma tag ids for the league's game markets (from GET /sports; ncaab = "ncaa-basketball" tag on cbb events). */
export const POLY_TAG: Partial<Record<LeagueKey, number>> = {
  nfl: 450,
  nba: 745,
  nhl: 899,
  ncaab: 102114,
  ncaaf: 100351,
  mlb: 100381,
  wnba: 100254,
};

const parseArr = (x: unknown): string[] => {
  if (Array.isArray(x)) return x.map(String);
  if (typeof x !== "string") return [];
  try {
    const a = JSON.parse(x);
    return Array.isArray(a) ? a.map(String) : [];
  } catch {
    return [];
  }
};
const pmTime = (s: unknown) => (typeof s === "string" ? Date.parse(s.replace(" ", "T").replace(/\+00$/, "Z")) : NaN);

/**
 * Parse Polymarket Gamma /markets arrays (moneyline + optional spreads/totals) into GameOdds with book "polymarket".
 * Pure: exported for tests. US leagues list the AWAY team first in outcomes.
 */
export function parsePolymarket(
  moneyline: any[],
  spreadsTotals: any[],
  league: LeagueKey,
  wanted: MarketKey[],
  now: number,
  stats: PmStats = newStats(),
): GameOdds[] {
  const sport = LEAGUES[league].sport;
  if (sport === "soccer") return [];
  const full = (n: string) => {
    const a = saoFullName(league, n.trim());
    return a !== n.trim() ? a : kalshiFullName(league, n);
  };
  const evSlug = (m: any) => String(m?.events?.[0]?.slug ?? m?.slug ?? "");
  const extra = new Map<string, any[]>();
  for (const m of spreadsTotals) {
    const s = evSlug(m);
    if (s) extra.set(s, [...(extra.get(s) ?? []), m]);
  }
  const out: GameOdds[] = [];
  const seen = new Set<string>();
  for (const m of moneyline) {
    if (m?.sportsMarketType !== "moneyline") continue;
    const outs = parseArr(m.outcomes);
    const start = pmTime(m.gameStartTime);
    const slug = evSlug(m);
    if (outs.length !== 2 || !Number.isFinite(start) || !slug || seen.has(slug)) continue; // season-series etc. have no gameStartTime
    seen.add(slug);
    stats.events++;
    if (start <= now || m.closed || m.acceptingOrders === false) {
      stats.started++;
      continue;
    }
    const away = full(outs[0]);
    const home = full(outs[1]);
    if (PRO[league] && (!isProFull(league, home) || !isProFull(league, away))) {
      noteUnmapped(stats, outs[0], outs[1]);
      continue;
    }
    const markets: BookMarket[] = [];
    const lastUpdate = typeof m.updatedAt === "string" ? m.updatedAt : undefined;
    const push = (key: MarketKey, outcomes: BookOutcome[]) =>
      markets.push({ book: "polymarket", bookTitle: "Polymarket", key, outcomes, lastUpdate });
    const bid = num(m.bestBid);
    const ask = num(m.bestAsk);
    // outcome[0] (away) buys at bestAsk; outcome[1] (home) buys at 1 - bestBid
    const quote = (b?: number, a?: number) =>
      b != null && a != null && liquid(b, a) && liquid(1 - a, 1 - b) ? { a0: a, a1: 1 - b } : undefined;
    if (wanted.includes("h2h")) {
      const q = quote(bid, ask);
      if (q)
        push("h2h", [
          { name: home, price: probToAmerican(q.a1) },
          { name: away, price: probToAmerican(q.a0) },
        ]);
      else stats.illiquid++;
    }
    const ex = extra.get(slug) ?? [];
    const pick = (type: "spreads" | "totals") => {
      const rungs = ex
        .filter((x) => x?.sportsMarketType === type && x.closed !== true && x.acceptingOrders !== false)
        .map((x) => ({ x, bid: num(x.bestBid), ask: num(x.bestAsk), line: num(x.line), outs: parseArr(x.outcomes) }))
        .filter((r) => r.line != null && r.outs.length === 2 && quote(r.bid, r.ask))
        .map((r) => ({ ...r, bid: r.bid!, ask: r.ask! }));
      return mainRung(rungs);
    };
    if (wanted.includes("spreads") && ex.length) {
      const r = pick("spreads");
      const n0 = r ? full(r.outs[0]) : "";
      const n1 = r ? full(r.outs[1]) : "";
      if (r && new Set([n0, n1]).size === 2 && [n0, n1].every((n) => n === home || n === away)) {
        const o: BookOutcome[] = [
          { name: n0, price: probToAmerican(r.ask), point: r.line! },
          { name: n1, price: probToAmerican(1 - r.bid), point: -r.line! },
        ];
        push("spreads", n0 === home ? o : [o[1], o[0]]);
      } else if (ex.some((x) => x?.sportsMarketType === "spreads")) stats.illiquid++;
    }
    if (wanted.includes("totals") && ex.length) {
      const r = pick("totals");
      if (r && /^over$/i.test(r.outs[0]) && /^under$/i.test(r.outs[1]) && r.line! > 0)
        push("totals", [
          { name: "Over", price: probToAmerican(r.ask), point: r.line! },
          { name: "Under", price: probToAmerican(1 - r.bid), point: r.line! },
        ]);
      else if (ex.some((x) => x?.sportsMarketType === "totals")) stats.illiquid++;
    }
    if (!markets.length) continue;
    stats.games++;
    out.push({ id: `pm-${slug}`, league, sport, commence: new Date(start).toISOString(), home, away, markets });
  }
  return out;
}

/** Max pages (100 markets each) per query. Spreads/totals are ordered by liquidity, so 1 page holds the main lines. */
export const polymarketOptions = { moneylinePages: 3, spreadTotalPages: 1 };

async function gammaMarkets(params: string, pages: number, ctx: SiteCtx): Promise<any[]> {
  const out: any[] = [];
  for (let p = 0; p < pages; p++) {
    await ctx.polite();
    const j = JSON.parse((await getPage(`${GAMMA_BASE}/markets?${params}&limit=100&offset=${p * 100}`, ctx.signal)).text);
    if (!Array.isArray(j)) throw new Error(`Polymarket: unexpected response (${String(j?.error ?? "").slice(0, 80)})`);
    out.push(...j);
    if (j.length < 100) break;
  }
  return out;
}

export const polymarketSite: WebOddsSite = {
  name: "Polymarket",
  leagues: Object.keys(POLY_TAG) as LeagueKey[],
  async fetchLeague(league, wanted, ctx) {
    const tag = POLY_TAG[league];
    if (!tag) return [];
    const h = ctx.hoursAhead > 0 ? ctx.hoursAhead : 72;
    const win =
      `tag_id=${tag}&closed=false&end_date_min=${new Date(ctx.now).toISOString()}` +
      `&end_date_max=${new Date(ctx.now + h * 3600_000).toISOString()}`;
    const ml = await gammaMarkets(`${win}&sports_market_types=moneyline`, polymarketOptions.moneylinePages, ctx);
    const st: any[] = [];
    for (const type of ["spreads", "totals"] as const) {
      if (!wanted.includes(type) || !ml.length) continue;
      try {
        st.push(
          ...(await gammaMarkets(`${win}&sports_market_types=${type}&order=liquidityNum&ascending=false`, polymarketOptions.spreadTotalPages, ctx)),
        );
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        ctx.log(`[polymarket] ${league}: ${type} failed (${(e as Error).message})`);
      }
    }
    const stats = newStats();
    const games = parsePolymarket(ml, st, league, wanted, ctx.now, stats).filter((g) =>
      inWindow(g.commence, ctx.now, ctx.hoursAhead),
    );
    ctx.log(
      `[polymarket] ${league}: ${stats.events} game markets, ${games.length} upcoming game(s); skipped ${stats.started} started, ` +
        `${stats.illiquid} illiquid market(s), ${stats.unmapped} unmapped${stats.unmappedNames.length ? ` (${stats.unmappedNames.join(", ")})` : ""}`,
    );
    return games;
  },
};
