// Pickswise (pickswise.com) public odds pages. Next.js App Router; the RSC flight data
// (self.__next_f.push([1,"..."]) chunks) holds a component prop {"games":[...], "homeTeamRight": ...}:
//   https://www.pickswise.com/{slug}/odds/     slug: nfl | college-football | nba | college-basketball
//   games[]{slug, startsAt (ISO Z), homeTeam{longName}, awayTeam{longName},
//     bookmakerOdds{ "points-game-ml" | "points-game-sp" | "points-all-game-ou": {
//        side1{title, entries[]{bookmaker{name}, odds ("-110"), spread ("-10.5"|""), overUnder ("37.5"|"")}},
//        side2{...} } }}
//   side titles: "Moneyline - Kansas City Chiefs", "Spread - Kansas City Chiefs -10.5", "Over 37", "Under 37";
//   each entry carries its own line (books can differ), so sides are paired per bookmaker.
//
// CAVEATS
//  - Books: BetMGM, DraftKings, FanDuel (+ BetVictor on some moneylines/totals). Mostly books VegasInsider
//    already has, so this is a redundancy source rather than a new-books source.
//  - The page lists ~a week of games, but only the current slate carries odds (games w/o bookmakerOdds are dropped).
//  - NHL page only has regulation-time moneylines (2-way "points-reg-ml" / 3-way "points-reg-ml3way") -> not
//    comparable with full-game h2h, so NHL is not supported. /soccer/odds/ is a 404.
//  - College football team names are school names only ("Appalachian State"); merging relies on substring match.
//  - No status field: live games are excluded by requiring kickoff > now (inWindow).

import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { parseAmerican, parseLine } from "../espn.js";
import { LEAGUES, inWindow } from "../leagues.js";
import { BOOK_TITLES, SKIP_BOOKS, decode, getPage, norm, webBookKey } from "../webOdds.js";
import { jsonObjectAt, nextFlight } from "./sportsline.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

export const PICKSWISE_SLUG: Partial<Record<LeagueKey, string>> = {
  nfl: "nfl",
  ncaaf: "college-football",
  nba: "nba",
  ncaab: "college-basketball",
};

/** Find the {"games":[...]} props object(s) in a Pickswise odds page. Throws if none. */
export function pickswiseGames(html: string): any[] {
  const flight = nextFlight(html);
  const all: any[] = [];
  for (const m of flight.matchAll(/\{"games":\[/g)) {
    try {
      const o = jsonObjectAt(flight, m.index!) as any;
      if (Array.isArray(o?.games)) all.push(...o.games.filter((g: any) => g && g.startsAt && g.homeTeam && g.awayTeam));
    } catch {
      /* not a JSON object */
    }
  }
  if (!all.length && !/\{"games":\[\]/.test(flight)) throw new Error("Pickswise page has no games data (layout changed?)");
  return all;
}

interface Entry {
  book: string;
  title: string;
  price: number;
  spread?: number;
  total?: number;
}

function entries(side: any): Entry[] {
  const out: Entry[] = [];
  const seen = new Set<string>();
  for (const e of side?.entries ?? []) {
    const name = e?.bookmaker?.name ?? e?.bookmaker?.title;
    if (!name) continue;
    const book = webBookKey(String(name));
    if (SKIP_BOOKS.has(book) || seen.has(book)) continue;
    const price = parseAmerican(e.odds);
    if (price == null) continue;
    seen.add(book);
    out.push({
      book,
      title: BOOK_TITLES[book] ?? String(name),
      price,
      spread: e.spread !== "" ? parseLine(e.spread) : undefined,
      total: e.overUnder !== "" ? parseLine(e.overUnder) : undefined,
    });
  }
  return out;
}

/** "Moneyline - Kansas City Chiefs" / "Spread - Kansas City Chiefs -10.5" -> which team (home/away) or undefined. */
function sideTeam(title: string, home: string, away: string): "home" | "away" | undefined {
  const t = norm(
    decode(String(title ?? ""))
      .replace(/^[^-]*-\s*/, "")
      .replace(/\s+[+-]?\d+(\.\d+)?$|\s+pk$/i, ""),
  );
  if (t === norm(home)) return "home";
  if (t === norm(away)) return "away";
  return undefined;
}

/**
 * Parse a Pickswise odds page into GameOdds (games that carry odds; no time filter). Exported for testing.
 */
export function parsePickswise(html: string, league: LeagueKey, wanted: MarketKey[]): GameOdds[] {
  const sport = LEAGUES[league].sport;
  const out: GameOdds[] = [];
  const seenGame = new Set<string>();
  for (const g of pickswiseGames(html)) {
    const home = g.homeTeam?.longName ? decode(String(g.homeTeam.longName)) : undefined;
    const away = g.awayTeam?.longName ? decode(String(g.awayTeam.longName)) : undefined;
    const t = Date.parse(g.startsAt);
    if (!home || !away || !Number.isFinite(t)) continue;
    const id = `pw-${g.slug ?? `${norm(away)}@${norm(home)}@${t}`}`;
    if (seenGame.has(id)) continue;
    seenGame.add(id);
    const bo = g.bookmakerOdds ?? {};
    const markets: BookMarket[] = [];
    // returns [homeSide, awaySide] for a team market, or undefined
    const teamSides = (mk: any): [any, any] | undefined => {
      if (!mk?.side1 || !mk?.side2) return undefined;
      const s1 = sideTeam(mk.side1.title, home, away);
      const s2 = sideTeam(mk.side2.title, home, away);
      if (s1 === "home" && s2 === "away") return [mk.side1, mk.side2];
      if (s1 === "away" && s2 === "home") return [mk.side2, mk.side1];
      return undefined;
    };
    if (wanted.includes("h2h") && sport !== "soccer") {
      const sides = teamSides(bo["points-game-ml"]);
      if (sides) {
        const a = entries(sides[1]);
        for (const h of entries(sides[0])) {
          const x = a.find((e) => e.book === h.book);
          if (x) markets.push({ book: h.book, bookTitle: h.title, key: "h2h", outcomes: [{ name: home, price: h.price }, { name: away, price: x.price }] });
        }
      }
    }
    if (wanted.includes("spreads")) {
      const sides = teamSides(bo["points-game-sp"]);
      if (sides) {
        const a = entries(sides[1]);
        for (const h of entries(sides[0])) {
          const x = a.find((e) => e.book === h.book);
          if (x && h.spread != null && x.spread != null && Math.abs(h.spread + x.spread) < 1e-9)
            markets.push({
              book: h.book,
              bookTitle: h.title,
              key: "spreads",
              outcomes: [{ name: home, price: h.price, point: h.spread }, { name: away, price: x.price, point: x.spread }],
            });
        }
      }
    }
    if (wanted.includes("totals")) {
      const mk = bo["points-all-game-ou"];
      const isOver = (s: any) => /^\s*over\b/i.test(String(s?.title ?? ""));
      const isUnder = (s: any) => /^\s*under\b/i.test(String(s?.title ?? ""));
      const [os, us] = isOver(mk?.side1) && isUnder(mk?.side2) ? [mk.side1, mk.side2] : isOver(mk?.side2) && isUnder(mk?.side1) ? [mk.side2, mk.side1] : [];
      if (os && us) {
        const u = entries(us);
        for (const o of entries(os)) {
          const x = u.find((e) => e.book === o.book);
          if (x && o.total != null && o.total > 0 && o.total === x.total)
            markets.push({
              book: o.book,
              bookTitle: o.title,
              key: "totals",
              outcomes: [{ name: "Over", price: o.price, point: o.total }, { name: "Under", price: x.price, point: x.total }],
            });
        }
      }
    }
    out.push({ id, league, sport, commence: new Date(t).toISOString(), home, away, markets });
  }
  return out;
}

export const pickswiseSite: WebOddsSite = {
  name: "Pickswise",
  leagues: Object.keys(PICKSWISE_SLUG) as LeagueKey[],
  async fetchLeague(league: LeagueKey, wanted: MarketKey[], ctx: SiteCtx): Promise<GameOdds[]> {
    const slug = PICKSWISE_SLUG[league];
    if (!slug) return [];
    await ctx.polite();
    const { text } = await getPage(`https://www.pickswise.com/${slug}/odds/`, ctx.signal);
    const games = parsePickswise(text, league, wanted).filter(
      (g) => g.markets.length && inWindow(g.commence, ctx.now, ctx.hoursAhead),
    );
    ctx.log(`[web] ${league}: Pickswise ${games.length} upcoming game(s) with odds`);
    return games;
  },
};
