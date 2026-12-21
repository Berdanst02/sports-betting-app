// SportsLine (sportsline.com, CBS) public odds pages. Next.js App Router; the server-rendered RSC flight data
// (self.__next_f.push([1,"..."]) chunks) carries an Apollo cache:
//   https://www.sportsline.com/{slug}/odds/     slug: nfl | college-football | nba | college-basketball | wnba | mlb | nhl
//   apolloState:
//     ROOT_QUERY['odds({"event":"","league":"nba","limit":20,"offset":0})'].oddsCompetitions[] -> {__ref}
//     "OddsCompetitionDTO:{id}": {abbr, scheduledTime (ISO Z), competitionStatus ("SCHEDULED"), league,
//        homeTeam{__ref}, awayTeam{__ref}, sportsBookOdds{ mgm|caesars|draftkings|fanduel|bet365|consensus: {
//          moneyline{home,away}, spread{home,away}, total{over,under} } }}
//        each side: {bookName, side, value ("-10.5" | "36.5" | "--"), outcomeOdds ("-110" | null), enabled}
//     "CompetitionDTOTeam:{id}": {location ("Kansas City"), nickName ("Chiefs")}  -> full name = location + nickName
//
// CAVEATS
//  - Only the first 20 games of a league are server-rendered ("Load More Odds" calls a client-side API we don't
//    use), so for busy leagues (NCAAB, NBA on a full slate) only the soonest ~20 games are covered.
//  - Books shown: BetMGM ("mgm"), Caesars ("WilliamHillNewJersey"), DraftKings, FanDuel, bet365 ("Bet365.US.NJ"):
//    NJ prices. Smaller games often only list 2-4 books. "consensus" is dropped.
//  - Soccer has no per-league odds page with this data (/soccer/odds/ renders an empty cache), so no soccer.
//  - MLB / WNBA pages use the same query (verified 2026-12, off-season: 0 games).
//  - The page doesn't list live games (only competitionStatus "SCHEDULED" seen); we also require kickoff > now.

import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { parseAmerican, parseLine } from "../espn.js";
import { LEAGUES, inWindow } from "../leagues.js";
import { BOOK_TITLES, SKIP_BOOKS, decode, getPage, webBookKey } from "../webOdds.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

export const SPORTSLINE_SLUG: Partial<Record<LeagueKey, string>> = {
  nfl: "nfl",
  ncaaf: "college-football",
  nba: "nba",
  ncaab: "college-basketball",
  wnba: "wnba",
  mlb: "mlb",
  nhl: "nhl",
};

const BOOK_ALIAS: Record<string, string> = {
  mgm: "betmgm",
  williamhillnewjersey: "caesars",
  bet365usnj: "bet365",
};

/** Concatenate the RSC flight chunks of a Next.js App Router page. */
export function nextFlight(html: string): string {
  let out = "";
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      out += JSON.parse(m[1]);
    } catch {
      /* skip malformed chunk */
    }
  }
  return out;
}

/** Extract the balanced JSON object starting at `start` (which must point at "{"). */
export function jsonObjectAt(text: string, start: number): unknown {
  let depth = 0;
  let inStr = false;
  for (let j = start; j < text.length; j++) {
    const c = text[j];
    if (inStr) {
      if (c === "\\") j++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(text.slice(start, j + 1));
  }
  throw new Error("unterminated JSON object");
}

/** Pull the Apollo cache out of a SportsLine odds page. Throws if the layout changed. */
export function sportslineApollo(html: string): Record<string, any> {
  const flight = nextFlight(html);
  const key = '"apolloState":';
  const i = flight.indexOf(key);
  if (i < 0) throw new Error("SportsLine page has no apolloState (layout changed?)");
  const st = jsonObjectAt(flight, i + key.length) as Record<string, any>;
  if (!st || typeof st !== "object" || !st.ROOT_QUERY) throw new Error("SportsLine apolloState has no ROOT_QUERY");
  return st;
}

const teamName = (t: any): string | undefined => {
  if (!t) return undefined;
  const s = [t.location, t.nickName].filter((x) => typeof x === "string" && x.trim()).join(" ");
  return s ? decode(s) : t.mediumName ? decode(String(t.mediumName)) : undefined;
};

const sideOk = (s: any) => s && s.enabled !== false;

/**
 * Parse a SportsLine odds page into GameOdds (all games on the page, pre-game status only; no time filter).
 * Exported for testing.
 */
export function parseSportsline(html: string, league: LeagueKey, wanted: MarketKey[]): GameOdds[] {
  const st = sportslineApollo(html);
  const sport = LEAGUES[league].sport;
  // page order from ROOT_QUERY, falling back to every OddsCompetitionDTO in the cache
  const refs: string[] = [];
  for (const [k, v] of Object.entries<any>(st.ROOT_QUERY)) {
    if (!k.startsWith("odds(")) continue;
    for (const r of v?.oddsCompetitions ?? []) if (r?.__ref) refs.push(r.__ref);
  }
  if (!refs.length) refs.push(...Object.keys(st).filter((k) => k.startsWith("OddsCompetitionDTO:")));
  const out: GameOdds[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const c = st[ref];
    if (!c || seen.has(ref) || c.deleted) continue;
    seen.add(ref);
    if (c.competitionStatus && c.competitionStatus !== "SCHEDULED") continue;
    const home = teamName(st[c.homeTeam?.__ref]);
    const away = teamName(st[c.awayTeam?.__ref]);
    const t = Date.parse(c.scheduledTime);
    if (!home || !away || !Number.isFinite(t)) continue;
    const markets: BookMarket[] = [];
    for (const [rawKey, bo] of Object.entries<any>(c.sportsBookOdds ?? {})) {
      if (!bo) continue;
      const k0 = webBookKey(rawKey);
      const book = BOOK_ALIAS[k0] ?? k0;
      if (SKIP_BOOKS.has(book)) continue;
      const bookTitle = BOOK_TITLES[book] ?? String(rawKey);
      const add = (key: MarketKey, outcomes: BookOutcome[]) => markets.push({ book, bookTitle, key, outcomes });
      if (wanted.includes("h2h") && sport !== "soccer") {
        const h = bo.moneyline?.home;
        const a = bo.moneyline?.away;
        const hp = sideOk(h) ? parseAmerican(h.outcomeOdds) : undefined;
        const ap = sideOk(a) ? parseAmerican(a.outcomeOdds) : undefined;
        if (hp != null && ap != null) add("h2h", [{ name: home, price: hp }, { name: away, price: ap }]);
      }
      if (wanted.includes("spreads")) {
        const h = bo.spread?.home;
        const a = bo.spread?.away;
        if (sideOk(h) && sideOk(a)) {
          const hp = parseAmerican(h.outcomeOdds);
          const ap = parseAmerican(a.outcomeOdds);
          const hl = parseLine(h.value);
          const al = parseLine(a.value);
          if (hp != null && ap != null && hl != null && al != null && Math.abs(hl + al) < 1e-9)
            add("spreads", [{ name: home, price: hp, point: hl }, { name: away, price: ap, point: al }]);
        }
      }
      if (wanted.includes("totals")) {
        const o = bo.total?.over;
        const u = bo.total?.under;
        if (sideOk(o) && sideOk(u)) {
          const op = parseAmerican(o.outcomeOdds);
          const up = parseAmerican(u.outcomeOdds);
          const ol = parseLine(o.value);
          const ul = parseLine(u.value);
          if (op != null && up != null && ol != null && ol > 0 && ol === ul)
            add("totals", [{ name: "Over", price: op, point: ol }, { name: "Under", price: up, point: ul }]);
        }
      }
    }
    out.push({
      id: `sl-${String(ref).split(":")[1] ?? c.id}`,
      league,
      sport,
      commence: new Date(t).toISOString(),
      home,
      away,
      markets,
    });
  }
  return out;
}

export const sportslineSite: WebOddsSite = {
  name: "SportsLine",
  leagues: Object.keys(SPORTSLINE_SLUG) as LeagueKey[],
  async fetchLeague(league: LeagueKey, wanted: MarketKey[], ctx: SiteCtx): Promise<GameOdds[]> {
    const slug = SPORTSLINE_SLUG[league];
    if (!slug) return [];
    await ctx.polite();
    const { text } = await getPage(`https://www.sportsline.com/${slug}/odds/`, ctx.signal);
    const games = parseSportsline(text, league, wanted).filter(
      (g) => g.markets.length && inWindow(g.commence, ctx.now, ctx.hoursAhead),
    );
    ctx.log(`[web] ${league}: SportsLine ${games.length} upcoming game(s) with odds`);
    return games;
  },
};
