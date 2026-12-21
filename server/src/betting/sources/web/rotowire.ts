// RotoWire (rotowire.com) public odds pages. Main source of value: CIRCA SPORTS prices (a sharp Las Vegas book),
// alongside US books (BetMGM, DraftKings, FanDuel, Caesars, BetRivers, Hard Rock, Fanatics, theScore, Betr).
//
// HOW THE DATA IS OBTAINED (integrator: please read)
//   The public odds pages (https://www.rotowire.com/betting/{nfl|nba|college-basketball|nhl}/odds) render an empty
//   table; the page's own script then fills it with a plain, unauthenticated same-origin GET (no keys, tokens,
//   cookies or special headers) that returns a JSON array:
//     NFL:   /betting/nfl/tables/nfl-games-by-market.php?week=N        (page sets `weekNFL = 16` in an inline script)
//     NBA:   /betting/nba/tables/nba-games-by-market.php?date=YYYY-MM-DD (page sets `dayNBA = "YYYY-MM-DD"`, US Eastern)
//     NCAAB: /betting/college-basketball/tables/cbb-games.php?date=YYYY-MM-DD
//     NHL:   /betting/nhl/tables/nhl-games.php?date=YYYY-MM-DD
//   (an MLB endpoint /betting/mlb/tables/mlb-games.php appears in RotoWire's JS but could not be verified off-season.)
//   So this is the site's own XHR endpoint, not HTML. It is exactly what a visitor's browser requests.
//
// JSON: one row PER TEAM (two rows per game, same gameID):
//   {gameID, gameDate: "2026-12-24 20:15:00" (US Eastern wall clock), homeAway: "home"|"away",
//    name: "Houston Texans" (pro) | school: "Vanderbilt" (college), oppName | oppSchool,
//    {book}_moneyline: "-320", {book}_spread: "-7.0", {book}_spreadML: "-105", {book}_ou: "37.0", {book}_ouML: "-110", ...}
//   book prefixes: betr, betrivers, caesars, circasports, draftkings, fanatics, fanduel, hardrock, mgm, thescore,
//   best (best available, skipped). Totals: the AWAY row's ouML is the OVER price, the HOME row's is the UNDER price
//   (verified against VegasInsider for shared books).
//
// CAVEATS
//  - No game status field; live games are excluded only by kickoff > now (inWindow).
//  - College team names are school names ("Wisconsin-Milwaukee"); merging relies on sameTeam().
//  - NFL: the page's "current" week may already be next week (e.g. Monday night still belongs to the previous week),
//    so the previous week is fetched too and everything is filtered by the time window.
import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { espnDays, parseAmerican, parseLine } from "../espn.js";
import { LEAGUES, errMsg, inWindow } from "../leagues.js";
import { BOOK_TITLES, SKIP_BOOKS, getPage, webBookKey } from "../webOdds.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

const BASE = "https://www.rotowire.com";

const DAILY_URL: Partial<Record<LeagueKey, string>> = {
  nba: "/betting/nba/tables/nba-games-by-market.php?date=",
  ncaab: "/betting/college-basketball/tables/cbb-games.php?date=",
  nhl: "/betting/nhl/tables/nhl-games.php?date=",
};
const NFL_PAGE = "/betting/nfl/odds";
const NFL_URL = "/betting/nfl/tables/nfl-games-by-market.php?week=";

/** RotoWire field prefix -> our book key (anything else goes through webBookKey). */
const ROTO_BOOK: Record<string, string> = {
  circasports: "circa",
  circa: "circa",
  mgm: "betmgm",
  hardrock: "hardrockbet",
  pinnacle: "pinnacle",
  bookmaker: "bookmaker",
  betonline: "betonline",
  betonlineag: "betonline",
  bovada: "bovada",
  lowvig: "lowvig",
  betcris: "betcris",
  heritage: "heritage",
};
const ROTO_SKIP = new Set(["best", "consensus", "open", "avg", "average"]);
const TITLES: Record<string, string> = {
  ...BOOK_TITLES,
  circa: "Circa Sports",
  betr: "Betr",
  bookmaker: "BookMaker",
  betonline: "BetOnline",
  bovada: "Bovada",
  lowvig: "LowVig",
  betcris: "BetCris",
  heritage: "Heritage",
};

export function rotowireBookKey(prefix: string): string {
  return ROTO_BOOK[prefix.toLowerCase()] ?? webBookKey(prefix);
}

const ET_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** "2026-12-24 20:15:00" (US Eastern wall clock) -> ISO UTC. */
export function etToIso(s: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s.trim());
  if (!m) return undefined;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  for (const off of [5, 4]) {
    const t = wall + off * 3600_000;
    const p = Object.fromEntries(ET_FMT.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    if (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) === wall) return new Date(t).toISOString();
  }
  return new Date(wall + 5 * 3600_000).toISOString();
}

// RotoWire college school names -> the names VegasInsider / Action Network use (so games merge instead of duplicating).
const COLLEGE_ALIAS: Record<string, string> = {
  "Loyola (MD)": "Loyola Maryland",
  "Loyola (IL)": "Loyola Chicago",
  "Texas Rio Grande Valley": "UT Rio Grande Valley",
  "Texas A&M-Commerce": "East Texas A&M",
  "McNeese State": "McNeese",
  "SE Louisiana": "Southeastern Louisiana",
  "SE Missouri State": "Southeast Missouri State",
  Citadel: "The Citadel",
  "Central Florida": "UCF",
  "Southern Mississippi": "Southern Miss",
  Mississippi: "Ole Miss",
  "Louisiana-Lafayette": "Louisiana",
  "Louisiana-Monroe": "UL Monroe",
  "Louisiana State": "LSU",
  "UNC-Charlotte": "Charlotte",
  "UNC-Wilmington": "UNC Wilmington",
  "UNC-Greensboro": "UNC Greensboro",
  "UNC-Asheville": "UNC Asheville",
  "College of Charleston": "Charleston",
  IPFW: "Purdue Fort Wayne",
  IUPUI: "IU Indianapolis",
  "Arkansas-Little Rock": "Little Rock",
  "St. Thomas (MN)": "St. Thomas",
  "St. Mary's (CAL)": "Saint Mary's",
  "Cal-Poly San Luis Obispo": "Cal Poly",
  "Miami (FL)": "Miami",
  "Southern California": "USC",
  "Nevada-Las Vegas": "UNLV",
  "Texas-El Paso": "UTEP",
  "Texas-San Antonio": "UTSA",
  "Texas-Arlington": "UT Arlington",
  "Massachusetts-Lowell": "UMass Lowell",
  "Maryland-Baltimore County": "UMBC",
  "Wisconsin-Milwaukee": "Milwaukee",
  "Wisconsin-Green Bay": "Green Bay",
  "Missouri-Kansas City": "Kansas City",
  "Nebraska-Omaha": "Omaha",
  "St. Louis": "Saint Louis",
};

/** RotoWire college name -> common name ("E. Tennessee State" -> "East Tennessee State", "Cal-Irvine" -> "UC Irvine"). */
export function rotowireCollegeName(s: string): string {
  if (COLLEGE_ALIAS[s]) return COLLEGE_ALIAS[s];
  return s
    .replace(/^E\.\s+/, "East ")
    .replace(/^W\.\s+/, "Western ")
    .replace(/^N\.\s+/, "North ")
    .replace(/^S\.\s+/, "South ")
    .replace(/^St\.\s+(?=(?:Joseph|Mary|Peter)'s\b)/, "Saint ")
    .replace(/^Cal-(?!Poly)/, "UC ");
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? undefined : String(v));
const teamName = (r: Row) => str(r.name) ?? (r.school == null ? undefined : rotowireCollegeName(String(r.school)));
const oppName = (r: Row) => str(r.oppName) ?? (r.oppSchool == null ? undefined : rotowireCollegeName(String(r.oppSchool)));

/** Book prefixes present in a row ("{book}_moneyline" | "{book}_spread" | "{book}_ou"). */
function prefixes(r: Row): string[] {
  const out = new Set<string>();
  for (const k of Object.keys(r)) {
    const m = /^([a-z0-9]+)_(moneyline|spread|ou)$/.exec(k);
    if (m && !ROTO_SKIP.has(m[1])) out.add(m[1]);
  }
  return [...out];
}

/** Parse one RotoWire odds JSON array into GameOdds (any start time; games without odds dropped). */
export function parseRotowire(json: unknown, league: LeagueKey, wanted: MarketKey[]): GameOdds[] {
  if (!Array.isArray(json)) throw new Error("RotoWire odds response is not an array");
  const sport = LEAGUES[league].sport;
  const byGame = new Map<string, { home?: Row; away?: Row }>();
  for (const r of json as Row[]) {
    const id = str(r?.gameID);
    if (!id || (r.homeAway !== "home" && r.homeAway !== "away")) continue;
    const g = byGame.get(id) ?? {};
    g[r.homeAway] = r;
    byGame.set(id, g);
  }
  const out: GameOdds[] = [];
  for (const [id, { home: H, away: A }] of byGame) {
    if (!H || !A) continue;
    const home = teamName(H);
    const away = teamName(A);
    const commence = etToIso(str(H.gameDate) ?? "");
    if (!home || !away || !commence || oppName(H) !== away || oppName(A) !== home) continue;
    const markets: BookMarket[] = [];
    for (const p of prefixes(H)) {
      const book = rotowireBookKey(p);
      if (!book || SKIP_BOOKS.has(book)) continue;
      const bookTitle = TITLES[book] ?? p;
      const f = (r: Row, k: string) => r[`${p}_${k}`];
      if (wanted.includes("h2h") && f(H, "has_moneyline") !== false) {
        const h = parseAmerican(f(H, "moneyline"));
        const a = parseAmerican(f(A, "moneyline"));
        if (h != null && a != null) markets.push({ book, bookTitle, key: "h2h", outcomes: [{ name: home, price: h }, { name: away, price: a }] });
      }
      if (wanted.includes("spreads") && f(H, "has_spread") !== false) {
        const hp = parseLine(f(H, "spread"));
        const ap = parseLine(f(A, "spread"));
        const h = parseAmerican(f(H, "spreadML"));
        const a = parseAmerican(f(A, "spreadML"));
        if (hp != null && ap != null && h != null && a != null && Math.abs(hp + ap) < 1e-9)
          markets.push({
            book,
            bookTitle,
            key: "spreads",
            outcomes: [
              { name: home, price: h, point: hp === 0 ? 0 : hp },
              { name: away, price: a, point: ap === 0 ? 0 : ap },
            ],
          });
      }
      if (wanted.includes("totals") && f(H, "has_ou") !== false) {
        const tp = parseLine(f(A, "ou"));
        const over = parseAmerican(f(A, "ouML"));
        const under = parseAmerican(f(H, "ouML"));
        if (tp != null && tp > 0 && parseLine(f(H, "ou")) === tp && over != null && under != null)
          markets.push({
            book,
            bookTitle,
            key: "totals",
            outcomes: [{ name: "Over", price: over, point: tp }, { name: "Under", price: under, point: tp }],
          });
      }
    }
    if (markets.length) out.push({ id: `rw-${id}`, league, sport, commence, home, away, markets });
  }
  return out;
}

/** `weekNFL = 16` from the NFL odds page. */
export function rotowireWeekOf(html: string): number | undefined {
  const m = /weekNFL\s*=\s*(\d+)/.exec(html);
  return m ? Number(m[1]) : undefined;
}

export const rotowireSite: WebOddsSite = {
  name: "RotoWire",
  leagues: ["nfl", "nba", "ncaab", "nhl"],
  async fetchLeague(league, wanted, ctx: SiteCtx) {
    if (league !== "nfl" && !DAILY_URL[league]) return [];
    const end = ctx.now + (ctx.hoursAhead > 0 ? ctx.hoursAhead : 72) * 3600_000;
    const byId = new Map<string, GameOdds>();
    let requests = 0;
    let ok = 0;
    let lastErr = "";
    const get = async (path: string): Promise<string | undefined> => {
      if (requests++ > 0) await ctx.polite();
      try {
        const { text } = await getPage(BASE + path, ctx.signal);
        return text;
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        lastErr = errMsg(e);
        ctx.log(`[rotowire] ${league}: ${lastErr}`);
        return undefined;
      }
    };
    const load = async (path: string) => {
      const text = await get(path);
      if (text == null) return;
      try {
        for (const g of parseRotowire(JSON.parse(text), league, wanted)) if (!byId.has(g.id)) byId.set(g.id, g);
        ok++;
      } catch (e) {
        lastErr = `bad JSON from ${path}: ${errMsg(e)}`;
        ctx.log(`[rotowire] ${league}: ${lastErr}`);
      }
    };

    if (league === "nfl") {
      const page = await get(NFL_PAGE);
      const week = page ? rotowireWeekOf(page) : undefined;
      if (!week) throw new Error(`RotoWire nfl: no current week on ${NFL_PAGE} (${lastErr || "layout changed?"})`);
      if (week > 1) await load(NFL_URL + (week - 1));
      await load(NFL_URL + week);
      const latest = Math.max(0, ...[...byId.values()].map((g) => Date.parse(g.commence)));
      if (latest && latest < end && week < 18) await load(NFL_URL + (week + 1));
    } else {
      for (const d of espnDays(ctx.now, ctx.hoursAhead)) {
        const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
        if (Date.parse(`${iso}T00:00:00-05:00`) > end) break;
        await load(DAILY_URL[league] + iso);
      }
    }
    if (!ok) throw new Error(`RotoWire ${league} failed: ${lastErr}`);
    const out = [...byId.values()].filter((g) => inWindow(g.commence, ctx.now, ctx.hoursAhead));
    out.sort((a, b) => a.commence.localeCompare(b.commence));
    ctx.log(`[rotowire] ${league}: ${requests} request(s), ${out.length} upcoming game(s) with odds`);
    return out;
  },
};
