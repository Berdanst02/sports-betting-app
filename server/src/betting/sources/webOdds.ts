// Multi-book odds from PUBLIC odds-comparison web pages (plain HTTP GET + parsing; no keys, no
// private sportsbook APIs, no geo/bot workarounds). See probe-sites.ts for the survey behind this.
//
// 1) VegasInsider (primary, US books incl. FanDuel + Caesars), server-rendered HTML:
//    https://www.vegasinsider.com/{slug}/odds/las-vegas/?date=YYYY-MM-DD   (US Eastern day)
//    Per table group N: <tbody id="odds-table-{spread|total|moneyline}--N">, then per game:
//      <tr> td.game-time [content path="/nba/events/{id}/odds/"] <span data-value="ISO"> + th.book-logo x B
//           (first th = "Open", then <img alt="bet365|betmgm|draftkings|caesars|fanduel|hardrock|fanatics|kalshi|Consensus">)
//      <tr class="divided"> away team (img alt = full name) + B x td.game-odds
//      <tr class="footer">  home team                        + B x td.game-odds
//    cell: moneyline <span class="data-moneyline"> -152 </span>; spread/total <span class="data-value"> -3.5|o224.5 </span>
//          <small class="data-odds"> -108|even </small>; missing = "N/A".
// 2) Action Network (secondary + soccer), Next.js page JSON:
//    https://www.actionnetwork.com/{nfl|ncaaf|nba|ncaab|wnba|mlb|nhl|soccer}/odds  -> __NEXT_DATA__.props.pageProps
//    allBooks{id:{display_name}}, scoreboardResponse.games[]{id,start_time,status,league_name,teams[],home_team_id,
//    away_team_id, markets{bookId:{event:{moneyline|spread|total:[{side,odds,value,is_live,is_alt_market}]}}}}
//    Only shows the current day's slate and is served through a CDN with stale-while-revalidate, so we read the
//    `age` header and re-request once if the copy is stale (a fresh copy is then usually served).

import type { BetAnalysisRequest, BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../types.js";
import { espnDays, parseAmerican, parseLine } from "./espn.js";
import { LEAGUES, errMsg, inWindow, marketsOf } from "./leagues.js";
import type { SiteCtx } from "./web/types.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const GAP_MS = 700; // pause between page requests
const STALE_AGE_S = 900;

const VI_SLUG: Partial<Record<LeagueKey, string>> = {
  nfl: "nfl",
  ncaaf: "college-football",
  nba: "nba",
  ncaab: "college-basketball",
  wnba: "wnba",
  mlb: "mlb",
  nhl: "nhl",
};
const AN_SLUG: Partial<Record<LeagueKey, string>> = {
  nfl: "nfl",
  ncaaf: "ncaaf",
  nba: "nba",
  ncaab: "ncaab",
  wnba: "wnba",
  mlb: "mlb",
  nhl: "nhl",
  epl: "soccer",
  laliga: "soccer",
  bundesliga: "soccer",
  seriea: "soccer",
  ligue1: "soccer",
  mls: "soccer",
  ucl: "soccer",
};

/** Leagues the web source can cover at all. */
export const WEB_LEAGUES = Object.keys(AN_SLUG) as LeagueKey[];

export const SKIP_BOOKS = new Set(["open", "consensus", "polymarketus", "novig", "prophetx", "sleeper", "underdog", "prizepicks"]);
export const BOOK_TITLES: Record<string, string> = {
  fanduel: "FanDuel",
  draftkings: "DraftKings",
  betmgm: "BetMGM",
  caesars: "Caesars",
  bet365: "bet365",
  betrivers: "BetRivers",
  fanatics: "Fanatics",
  hardrockbet: "Hard Rock Bet",
  espnbet: "ESPN BET",
  thescore: "theScore Bet",
  pinnacle: "Pinnacle",
  ballybet: "Bally Bet",
  betway: "Betway",
};

/** "FanDuel NJ" | "DK NJ" | "hardrock" | "theScore Bet NJ" | "williamhill" -> normalized book key. */
export function webBookKey(name: string): string {
  let s = name.trim().replace(/\s+(?:[A-Z]{2}|CAN|Canada)$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const alias: Record<string, string> = {
    dk: "draftkings",
    hardrock: "hardrockbet",
    williamhill: "caesars",
    williamhillus: "caesars",
    thescorebet: "thescore",
    espnbet: "espnbet",
    unibet: "unibet",
    bally: "ballybet",
  };
  s = alias[s] ?? s;
  return s;
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), rej(signal.reason)), { once: true });
  });

interface Page {
  text: string;
  ageS: number;
}

// A site that answered 403/429 (blocked / rate-limited) is left alone for a while instead of being asked again
// for every remaining day / league page.
const BLOCK_MS = 10 * 60_000;
const blockedUntil = new Map<string, number>();

export async function getPage(url: string, signal: AbortSignal): Promise<Page> {
  const host = new URL(url).host;
  if ((blockedUntil.get(host) ?? 0) > Date.now())
    throw new Error(`${host} blocked/rate-limited us a few minutes ago; not asking again yet (${url})`);
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" },
    redirect: "follow",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  const text = await res.text();
  if (res.status === 403 || res.status === 429) {
    blockedUntil.set(host, Date.now() + BLOCK_MS);
    throw new Error(`HTTP ${res.status} (blocked/rate-limited) for ${url}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return { text, ageS: Number(res.headers.get("age") ?? 0) || 0 };
}

export const norm = (s: string) => s.toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9]/g, "");
export const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

// ---------------- VegasInsider ----------------

interface ViGame {
  id: string;
  commence: string;
  away: string;
  home: string;
  // book -> market -> [awayCell, homeCell]
  cells: Map<string, Partial<Record<MarketKey, [string, string]>>>;
}

const VI_TABLE: Record<string, MarketKey> = { moneyline: "h2h", spread: "spreads", total: "totals" };

/** Parse one VegasInsider odds page into games with raw per-book cells. Exported for testing. */
export function parseVegasInsider(html: string): ViGame[] {
  const games = new Map<string, ViGame>();
  const re = /<tbody id="odds-table-(spread|total|moneyline)--\d+"[\s\S]*?<\/tbody>/g;
  for (const tb of html.matchAll(re)) {
    const market = VI_TABLE[tb[1]];
    const rows = tb[0].split(/<tr\b/).slice(1);
    for (let i = 0; i + 2 < rows.length; i++) {
      const head = rows[i];
      const time = /data-role="localtime"\s+data-value="([^"]+)"/.exec(head)?.[1];
      if (!time) continue;
      const evId = /\/events\/(\d+)\//.exec(head)?.[1];
      const books = [...head.matchAll(/<th class="book-logo">([\s\S]*?)<\/th>/g)].map((m) => {
        const alt = /alt="([^"]*)"/.exec(m[1])?.[1];
        return alt ? webBookKey(alt) : norm(m[1].replace(/<[^>]+>/g, ""));
      });
      const teamRow = (r: string) => {
        const name = /class="team-plate">[\s\S]*?<img[^>]*\salt="([^"]+)"/.exec(r)?.[1] ??
          /class="team-name[^"]*"[^>]*>\s*<span>([^<]+)</.exec(r)?.[1];
        const cells = [...r.matchAll(/<td class="game-odds(?! blank)[^"]*">([\s\S]*?)<\/td>/g)].map((m) => m[1]);
        return { name: name ? decode(name) : undefined, cells };
      };
      const a = teamRow(rows[i + 1]);
      const h = teamRow(rows[i + 2]);
      i += 2;
      if (!a.name || !h.name) continue;
      const commence = new Date(time).toISOString();
      const id = evId ?? `${norm(a.name)}@${norm(h.name)}@${commence}`;
      let g = games.get(id);
      if (!g) games.set(id, (g = { id, commence, away: a.name, home: h.name, cells: new Map() }));
      books.forEach((b, k) => {
        if (!b || SKIP_BOOKS.has(b) || a.cells[k] == null || h.cells[k] == null) return;
        const per = g!.cells.get(b) ?? {};
        per[market] = [a.cells[k], h.cells[k]];
        g!.cells.set(b, per);
      });
    }
  }
  return [...games.values()];
}

function viCell(cell: string): { price?: number; point?: number; ou?: "o" | "u" } {
  const ml = /class="data-moneyline">\s*([^<]+?)\s*</.exec(cell)?.[1];
  if (ml) return { price: parseAmerican(ml) };
  const val = /class="data-value">\s*([^<]+?)\s*</.exec(cell)?.[1];
  const odds = /class="data-odds">\s*([^<]+?)\s*</.exec(cell)?.[1];
  const ou = /^[ou]/i.test(val ?? "") ? (val![0].toLowerCase() as "o" | "u") : undefined;
  return { price: parseAmerican(odds), point: val ? parseLine(val) : undefined, ou };
}

function viMarkets(g: ViGame, wanted: MarketKey[], soccer: boolean): BookMarket[] {
  const out: BookMarket[] = [];
  for (const [book, per] of g.cells) {
    const title = BOOK_TITLES[book] ?? book;
    for (const key of wanted) {
      const c = per[key];
      if (!c) continue;
      const [a, h] = c.map(viCell);
      if (a.price == null || h.price == null) continue;
      let outcomes: BookOutcome[] | undefined;
      if (key === "h2h" && !soccer) outcomes = [{ name: g.home, price: h.price }, { name: g.away, price: a.price }];
      else if (key === "spreads" && h.point != null && a.point != null && Math.abs(h.point + a.point) < 1e-9)
        outcomes = [{ name: g.home, price: h.price, point: h.point }, { name: g.away, price: a.price, point: a.point }];
      else if (key === "totals" && a.point != null && a.point > 0 && h.point === a.point && a.ou && h.ou && a.ou !== h.ou) {
        const [o, u] = a.ou === "o" ? [a, h] : [h, a];
        outcomes = [{ name: "Over", price: o.price!, point: o.point }, { name: "Under", price: u.price!, point: u.point }];
      }
      if (outcomes) out.push({ book, bookTitle: title, key, outcomes });
    }
  }
  return out;
}

// ---------------- Action Network ----------------

/** Parse an Action Network odds page into GameOdds for the given leagues. Exported for testing. */
export function parseActionNetwork(html: string, leagues: LeagueKey[], wanted: MarketKey[]): GameOdds[] {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error("Action Network page has no __NEXT_DATA__");
  const pp = JSON.parse(m[1])?.props?.pageProps;
  const games: any[] = pp?.scoreboardResponse?.games;
  if (!Array.isArray(games)) throw new Error("Action Network page has no scoreboardResponse.games");
  const allBooks = pp.allBooks ?? {};
  const pageLeague = String(pp.league ?? "");
  const out: GameOdds[] = [];
  for (const g of games) {
    const league = (pageLeague === "soccer" ? g.league_name : leagues.length === 1 ? leagues[0] : g.league_name) as LeagueKey;
    if (!leagues.includes(league) || !LEAGUES[league]) continue;
    if (g.status && g.status !== "scheduled") continue;
    const team = (id: number) => (g.teams ?? []).find((t: any) => t.id === id);
    const home = team(g.home_team_id)?.full_name;
    const away = team(g.away_team_id)?.full_name;
    if (!home || !away || !g.start_time) continue;
    const sport = LEAGUES[league].sport;
    const markets: BookMarket[] = [];
    const seen = new Set<string>();
    for (const [bookId, bm] of Object.entries<any>(g.markets ?? {})) {
      const name = allBooks[bookId]?.display_name ?? allBooks[bookId]?.book_name;
      if (!name) continue;
      const book = webBookKey(String(name));
      if (SKIP_BOOKS.has(book)) continue;
      const ev = bm?.event ?? {};
      const pick = (arr: any[] | undefined, side: string) =>
        (arr ?? []).find((o) => o?.side === side && !o.is_live && !o.is_alt_market && typeof o.odds === "number");
      const add = (key: MarketKey, outcomes: BookOutcome[]) => {
        if (seen.has(`${book}|${key}`)) return;
        seen.add(`${book}|${key}`);
        markets.push({ book, bookTitle: BOOK_TITLES[book] ?? String(name), key, outcomes });
      };
      if (wanted.includes("h2h")) {
        const h = pick(ev.moneyline, "home");
        const a = pick(ev.moneyline, "away");
        const d = pick(ev.moneyline, "draw");
        if (h && a && (sport !== "soccer" || d)) {
          const o: BookOutcome[] = [{ name: home, price: h.odds }, { name: away, price: a.odds }];
          if (sport === "soccer") o.push({ name: "Draw", price: d.odds });
          add("h2h", o);
        }
      }
      if (wanted.includes("spreads")) {
        const h = pick(ev.spread, "home");
        const a = pick(ev.spread, "away");
        if (h && a && typeof h.value === "number" && typeof a.value === "number" && Math.abs(h.value + a.value) < 1e-9)
          add("spreads", [{ name: home, price: h.odds, point: h.value }, { name: away, price: a.odds, point: a.value }]);
      }
      if (wanted.includes("totals")) {
        const o = pick(ev.total, "over");
        const u = pick(ev.total, "under");
        if (o && u && typeof o.value === "number" && o.value > 0 && u.value === o.value)
          add("totals", [{ name: "Over", price: o.odds, point: o.value }, { name: "Under", price: u.odds, point: u.value }]);
      }
    }
    out.push({ id: `an-${g.id}`, league, sport, commence: new Date(g.start_time).toISOString(), home, away, markets });
  }
  return out;
}

// ---------------- merge + orchestration ----------------

// Spelling variants different sites use for the same team (applied to the lower-cased, space-joined words).
const TEAM_ALIASES: [RegExp, string][] = [
  [/\buconn\b/g, "connecticut"],
  [/\bumass\b/g, "massachusetts"],
  [/\bole miss\b/g, "mississippi"],
  [/\bpitt\b/g, "pittsburgh"],
  [/\bnc state\b/g, "north carolina state"],
  [/\bse louisiana\b/g, "southeastern louisiana"],
  [/\bse missouri\b/g, "southeast missouri"],
  [/\butd\b/g, "united"],
  [/\bman (?=united|city)/g, "manchester "],
  [/\bmunchen\b/g, "munich"],
  [/^psg$/, "paris saint germain"],
  [/\bhawai i\b/g, "hawaii"],
];

/** Normalized words of a team name ("St. John's" -> saint johns, "Michigan St." -> michigan state). */
export const teamWords = (s: string) => {
  let t = decode(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['\u2019]/g, "")
    // "St." first (or after "Mount") is Saint ("St. John's", "Mount St. Mary's"); elsewhere State ("Michigan St.")
    .replace(/^st\b\.?/, "saint")
    .replace(/\b(mount|mt\.?) st\b\.?/g, "$1 saint")
    .replace(/\bst\.?(?=\s|$)/g, "state")
    .replace(/^la\s/, "los angeles ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\band\b/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b([a-z]+) s\b/g, "$1s") // "Saint Joseph S Hawks" (a slug-derived name) = "Saint Joseph's Hawks"
    .trim();
  for (const [re, to] of TEAM_ALIASES) t = t.replace(re, to);
  return t.split(" ").filter(Boolean);
};

// A shorter name that is the START of a longer one is a different school when the longer one continues with one
// of these ("Texas" / "Texas Tech", "Miami" / "Miami (OH)", "Florida" / "Florida A&M") ...
const NOT_AFTER = new Set([
  "state", "tech", "a", "am", "atlantic", "international", "christian", "baptist", "southern", "central", "oh",
  "marymount", "chicago", "gulf", "valley", "city", "wilmington", "upstate", "commerce", "corpus", "arlington", "rio",
  "san", "el", "pine", "little", "poly", "wesleyan",
]);
// ... and a shorter name that is the END of a longer one is a different school/club after one of these
// ("Kentucky" / "Western Kentucky", "Virginia" / "West Virginia", "Milan" / "Inter Milan").
const NOT_BEFORE = new Set([
  "north", "south", "east", "west", "northern", "southern", "eastern", "western", "central", "middle", "coastal",
  "northeastern", "northwestern", "southeastern", "southwestern", "southeast", "inter", "new",
]);

/** NOT_BEFORE words that are also a whole team name on their own (a following "State" is still caught by NOT_AFTER). */
const LONE_TEAM_OK = new Set(["inter", "new", "northwestern", "northeastern"]);

/**
 * Same team? Exact match, or the shorter name is the START or END of the longer one, word for word:
 * "Iowa State" = "Iowa State Cyclones", "Chiefs" = "Kansas City Chiefs", but "Arizona" != "Northern Arizona",
 * "Iowa" != "Iowa State Cyclones", "Texas" != "Texas Tech" (see NOT_AFTER / NOT_BEFORE).
 */
export function sameTeam(x: string, y: string): boolean {
  const a = teamWords(x);
  const b = teamWords(y);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  // (a lone direction word is never a whole team: "Southern" / "Southern Miss"; except the schools that ARE one word:
  // "Northwestern" = "Northwestern Wildcats", "Northeastern" = "Northeastern Huskies")
  const prefix = s.every((w, i) => l[i] === w) && !NOT_AFTER.has(l[s.length]) && !(s.length === 1 && NOT_BEFORE.has(s[0]) && !LONE_TEAM_OK.has(s[0]));
  const suffix = s.every((w, i) => l[l.length - s.length + i] === w) && !NOT_BEFORE.has(l[l.length - s.length - 1]);
  return prefix || suffix;
}

/** Add `extra` games into `base`: same game -> add only (book x market) pairs not already present. */
export function mergeGames(base: GameOdds[], extra: GameOdds[], opts: { enrichOnly?: boolean } = {}): number {
  let added = 0;
  for (const e of extra) {
    const t = Date.parse(e.commence);
    // Start times differ between sites (Covers lists every Boxing Day kickoff at 10:00 ET). Two games between the same
    // teams can't be 12 h apart in soccer/football; in baseball (doubleheaders) / basketball / hockey keep 3 h.
    const win = (e.sport === "soccer" || e.sport === "football" ? 12 : 3) * 3600_000;
    const near = base.filter((b) => b.league === e.league && Math.abs(Date.parse(b.commence) - t) <= win);
    // BOTH teams must match (straight, or swapped for neutral-site listings).
    let match = near.find((b) => sameTeam(b.home, e.home) && sameTeam(b.away, e.away));
    let swapped = false;
    if (!match) {
      match = near.find((b) => sameTeam(b.home, e.away) && sameTeam(b.away, e.home));
      swapped = Boolean(match);
    }
    if (!match) {
      if (opts.enrichOnly) continue;
      base.push(e);
      added += e.markets.length;
      continue;
    }
    const m0 = match;
    const [toHome, toAway] = swapped ? [m0.away, m0.home] : [m0.home, m0.away];
    const have = new Set(m0.markets.map((m) => `${m.book}|${m.key}`));
    for (const m of e.markets) {
      if (have.has(`${m.book}|${m.key}`)) continue;
      // rename team outcomes to the base game's names
      const outcomes = m.outcomes.map((o) =>
        o.name === e.home ? { ...o, name: toHome } : o.name === e.away ? { ...o, name: toAway } : o,
      );
      m0.markets.push({ ...m, outcomes });
      added++;
    }
  }
  return added;
}

const implied = (p: number) => (p > 0 ? 100 / (p + 100) : -p / (-p + 100));

// How far (points) a book's spread / total line may sit from the median line of the game's other books.
const LINE_TOL: Record<GameOdds["sport"], { spreads: number; totals: number }> = {
  basketball: { spreads: 4, totals: 6 },
  football: { spreads: 3.5, totals: 4 },
  hockey: { spreads: 1.25, totals: 1.5 },
  baseball: { spreads: 1.25, totals: 1.5 },
  soccer: { spreads: 1.25, totals: 1.25 },
};

/**
 * Safety net: with 3+ books on a game's moneyline, drop any book whose (de-vigged) home win chance is more than
 * 15 points (8 points with 5+ books) from the median of all books. Real books sit within ~3 points of each other;
 * anything further is a page/merge error or a stale placeholder line (e.g. -110/-110 days before the game).
 * Same for spread / total LINES with 4+ books: a line far from the median (an alternate line shown as the main one,
 * a flipped sign, a stale opener) is dropped.
 */
export function dropOutliers(games: GameOdds[]): string[] {
  const dropped: string[] = [];
  const mid = (xs: number[]) => xs[Math.floor(xs.length / 2)];
  for (const g of games) {
    const bad = new Set<BookMarket>();
    const ml = g.markets.filter((m) => m.key === "h2h");
    const probs = ml.map((m) => {
      const ps = m.outcomes.map((o) => implied(o.price));
      const h = m.outcomes.findIndex((o) => o.name === g.home);
      return h < 0 ? NaN : ps[h] / ps.reduce((a, b) => a + b, 0);
    });
    const ok = probs.filter(Number.isFinite).sort((a, b) => a - b);
    if (ok.length >= 3) {
      const med = mid(ok);
      const tol = ok.length >= 5 ? 0.08 : 0.15;
      ml.forEach((m, i) => (!Number.isFinite(probs[i]) || Math.abs(probs[i] - med) > tol) && bad.add(m));
    }
    for (const key of ["spreads", "totals"] as const) {
      const ms = g.markets.filter((m) => m.key === key);
      const line = (m: BookMarket) =>
        key === "spreads" ? m.outcomes.find((o) => o.name === g.home)?.point : m.outcomes[0]?.point;
      const pts = ms.map(line).filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
      if (pts.length < 4) continue;
      const med = mid(pts);
      const tol = LINE_TOL[g.sport]?.[key] ?? 4;
      for (const m of ms) {
        const p = line(m);
        if (p == null || Math.abs(p - med) > tol) bad.add(m);
      }
    }
    if (!bad.size) continue;
    g.markets = g.markets.filter((m) => !bad.has(m));
    for (const m of bad) dropped.push(`${g.away} @ ${g.home} ${m.book} ${m.key}`);
  }
  return dropped;
}

/**
 * Exchange / prediction-market prices (Kalshi, Polymarket) are only kept when they look real:
 * margin between -0.5% and 4%, and not a +-100 / +-100 placeholder. Returns how many were dropped.
 */
export function filterExchanges(games: GameOdds[]): number {
  const EX = new Set(["kalshi", "polymarket"]);
  let n = 0;
  for (const g of games) {
    const before = g.markets.length;
    g.markets = g.markets.filter((m) => {
      if (!EX.has(m.book)) return true;
      if (m.outcomes.length >= 2 && m.outcomes.every((o) => Math.abs(o.price) === 100)) return false;
      const margin = m.outcomes.reduce((a, o) => a + implied(o.price), 0) - 1;
      return margin >= -0.005 && margin <= 0.04;
    });
    n += before - g.markets.length;
  }
  return n;
}

export interface WebOddsResult {
  games: GameOdds[];
  warnings: string[];
  failedLeagues: LeagueKey[];
  sitesUsed: string[];
}

export async function fetchWebOdds(
  req: BetAnalysisRequest,
  log: (msg: string) => void,
  signal: AbortSignal,
): Promise<WebOddsResult> {
  const wanted = marketsOf(req.markets);
  const leagues = [...new Set(req.leagues)].filter((l) => LEAGUES[l]);
  const now = Date.now();
  const hours = req.hoursAhead > 0 ? req.hoursAhead : 72;
  const end = now + hours * 3600_000;
  const warnings: string[] = [];
  const sites = new Set<string>();
  const games: GameOdds[] = [];
  const errored = new Map<LeagueKey, number>(); // league -> number of sources that errored
  const attempted = new Map<LeagueKey, number>();
  let first = true;
  const polite = async () => {
    if (!first) await sleep(GAP_MS, signal);
    first = false;
  };
  const fail = (l: LeagueKey, msg: string) => {
    errored.set(l, (errored.get(l) ?? 0) + 1);
    warnings.push(msg);
  };

  // 1) VegasInsider, one page per US-Eastern day until the window is covered.
  for (const league of leagues) {
    const slug = VI_SLUG[league];
    if (!slug) continue;
    attempted.set(league, (attempted.get(league) ?? 0) + 1);
    const byId = new Map<string, ViGame>();
    let pages = 0;
    let errs = 0;
    let lastErr = "";
    let coveredUntil = 0;
    for (const d of espnDays(now, hours)) {
      const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
      // a page may list several days (NFL lists the week): skip days already covered
      if (coveredUntil >= Date.parse(`${iso}T23:59:59-05:00`)) continue;
      if (coveredUntil >= end) break;
      await polite();
      try {
        const { text } = await getPage(`https://www.vegasinsider.com/${slug}/odds/las-vegas/?date=${iso}`, signal);
        // even a day without games has the (empty) odds tables; none at all = the page layout changed
        if (!/<tbody id="odds-table-/.test(text)) throw new Error(`VegasInsider page layout changed (no odds tables) for ${iso}`);
        pages++;
        for (const g of parseVegasInsider(text)) {
          if (!byId.has(g.id)) byId.set(g.id, g);
          coveredUntil = Math.max(coveredUntil, Date.parse(g.commence));
        }
      } catch (e) {
        if (signal.aborted) throw e;
        errs++;
        lastErr = errMsg(e);
      }
    }
    if (!pages) {
      fail(league, `${league}: VegasInsider failed (${lastErr})`);
      continue;
    }
    if (errs) warnings.push(`${league}: VegasInsider failed for ${errs} day page(s): ${lastErr}`);
    sites.add("VegasInsider");
    const sport = LEAGUES[league].sport;
    let n = 0;
    for (const g of byId.values()) {
      if (!inWindow(g.commence, now, hours)) continue;
      const markets = viMarkets(g, wanted, sport === "soccer");
      if (!markets.length) continue;
      games.push({ id: `vi-${g.id}`, league, sport, commence: g.commence, home: g.home, away: g.away, markets });
      n++;
    }
    log(`[web] ${league}: VegasInsider ${pages} page(s), ${n} upcoming game(s) with odds`);
  }

  // 2) Action Network: one page per slug (soccer page shared by all soccer leagues).
  const bySlug = new Map<string, LeagueKey[]>();
  for (const l of leagues) {
    const s = AN_SLUG[l];
    if (s) bySlug.set(s, [...(bySlug.get(s) ?? []), l]);
  }
  for (const [slug, ls] of bySlug) {
    for (const l of ls) attempted.set(l, (attempted.get(l) ?? 0) + 1);
    const url = `https://www.actionnetwork.com/${slug}/odds`;
    try {
      await polite();
      let page = await getPage(url, signal);
      if (page.ageS > STALE_AGE_S) {
        // CDN served a stale copy and is revalidating in the background; ask once more.
        await sleep(2500, signal);
        page = await getPage(url, signal);
        if (page.ageS > STALE_AGE_S)
          warnings.push(`${ls.join("/")}: Action Network page is cached (${Math.round(page.ageS / 60)} min old); prices may lag`);
      }
      const parsed = parseActionNetwork(page.text, ls, wanted).filter(
        (g) => g.markets.length && inWindow(g.commence, now, hours),
      );
      const added = mergeGames(games, parsed);
      sites.add("Action Network");
      log(`[web] ${ls.join(",")}: Action Network ${parsed.length} upcoming game(s) (today's slate), +${added} book-market(s)`);
    } catch (e) {
      if (signal.aborted) throw e;
      for (const l of ls) fail(l, `${l}: Action Network failed (${errMsg(e)})`);
    }
  }

  // 3) Extra public odds sites (web/*.ts). Each adds only books a game doesn't have yet.
  const ctx: SiteCtx = { signal, log, polite, now, hoursAhead: hours };
  // loaded lazily: the site modules import helpers from this file
  const { EXTRA_SITES } = await import("./web/index.js");
  for (const site of EXTRA_SITES) {
    for (const league of leagues) {
      if (!site.leagues.includes(league)) continue;
      attempted.set(league, (attempted.get(league) ?? 0) + 1);
      try {
        const parsed = (await site.fetchLeague(league, wanted, ctx)).filter(
          (g) => g.markets.length && inWindow(g.commence, now, hours),
        );
        const added = mergeGames(games, parsed, { enrichOnly: site.enrichOnly });
        if (parsed.length) sites.add(site.name);
        log(`[web] ${league}: ${site.name} ${parsed.length} game(s), +${added} new book-market(s)`);
      } catch (e) {
        if (signal.aborted) throw e;
        fail(league, `${league}: ${site.name} failed (${errMsg(e)})`);
      }
    }
  }

  const badEx = filterExchanges(games);
  if (badEx) log(`[web] dropped ${badEx} exchange market(s) with broken/placeholder prices`);
  const dropped = dropOutliers(games);
  if (dropped.length) {
    log(`[web] dropped ${dropped.length} outlier market(s) that disagreed with every other book`);
    warnings.push(`Dropped ${dropped.length} market(s) far from all other books (page/matching error or stale line): ${dropped.slice(0, 5).join("; ")}`);
  }

  const failedLeagues = leagues.filter((l) => !attempted.get(l) || (errored.get(l) ?? 0) >= (attempted.get(l) ?? 0));
  for (const l of leagues) {
    if (!attempted.get(l)) warnings.push(`${l}: not supported by the web odds pages`);
    else if (!failedLeagues.includes(l) && !games.some((g) => g.league === l))
      warnings.push(`${l}: no upcoming games with odds on the web pages in the next ${hours}h`);
  }
  for (const g of games) g.markets.sort((a, b) => a.book.localeCompare(b.book) || a.key.localeCompare(b.key));
  games.sort((a, b) => a.commence.localeCompare(b.commence));
  return { games, warnings, failedLeagues, sitesUsed: [...sites] };
}
