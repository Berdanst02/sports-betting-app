// ScoresAndOdds (https://www.scoresandodds.com), server-rendered HTML, same template family as VegasInsider.
//
//   Daily leagues: https://www.scoresandodds.com/{nba|ncaab|nhl|mlb|wnba}/odds?date=YYYY-MM-DD  (US Eastern day)
//   Weekly:        https://www.scoresandodds.com/{nfl|ncaaf}/odds[?week=2026-reg-16]
//                  (default page = current week; it links itself as "?week=YYYY-reg-N")
//   No soccer (/epl/odds, /soccer/odds are 404).
//
// Per table group N: <table class="odds-table ..."> <thead> th.book-logo <img alt="bet365|betmgm|draftkings|caesars|
//   fanduel|hardrock|fanatics|kalshi"> ... then <tbody id="odds-table-{spread|total|moneyline}--N">, per game two <tr>:
//     row 1 (away): td.game-time > a[data-role=localtime][data-value=ISO] + td.game-team (data-event="nfl/35986200",
//                   <a href="/nfl/teams/patriots" aria-label="Patriots">) + B x td.game-odds
//     row 2 (home): td.game-team + B x td.game-odds
//   cell: moneyline <span class="data-moneyline"> +475 </span>; spread/total <span class="data-value"> -10.5|PK|o37.5 </span>
//         <small class="data-odds"> -110|even </small>; missing = empty td.
// Team names are nicknames ("Chiefs") for pro leagues -> mapped to full names below; college = school names ("Boston College").
// The weekly pages also list finished games of the week; those are dropped by the time window.

import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { espnDays, parseAmerican, parseLine } from "../espn.js";
import { LEAGUES, errMsg, inWindow } from "../leagues.js";
import { BOOK_TITLES, SKIP_BOOKS, decode, getPage, norm, webBookKey } from "../webOdds.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

const BASE = "https://www.scoresandodds.com";
const DAILY: LeagueKey[] = ["nba", "ncaab", "nhl", "mlb", "wnba"];
const WEEKLY: LeagueKey[] = ["nfl", "ncaaf"];
const MAX_WEEK_PAGES = 3;

const TABLE_MARKET: Record<string, MarketKey> = { moneyline: "h2h", spread: "spreads", total: "totals" };

// ---------- full team names for pro leagues (keyed by norm(nickname)) ----------
const mk = (pairs: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const full of pairs.split("|")) {
    const [city, nick] = full.split(":");
    out[norm(nick)] = `${city} ${nick}`.trim();
  }
  return out;
};
const FULL: Partial<Record<LeagueKey, Record<string, string>>> = {
  nfl: mk(
    "Arizona:Cardinals|Atlanta:Falcons|Baltimore:Ravens|Buffalo:Bills|Carolina:Panthers|Chicago:Bears|Cincinnati:Bengals|" +
      "Cleveland:Browns|Dallas:Cowboys|Denver:Broncos|Detroit:Lions|Green Bay:Packers|Houston:Texans|Indianapolis:Colts|" +
      "Jacksonville:Jaguars|Kansas City:Chiefs|Las Vegas:Raiders|Los Angeles:Chargers|Los Angeles:Rams|Miami:Dolphins|" +
      "Minnesota:Vikings|New England:Patriots|New Orleans:Saints|New York:Giants|New York:Jets|Philadelphia:Eagles|" +
      "Pittsburgh:Steelers|San Francisco:49ers|Seattle:Seahawks|Tampa Bay:Buccaneers|Tennessee:Titans|Washington:Commanders",
  ),
  nba: mk(
    "Atlanta:Hawks|Boston:Celtics|Brooklyn:Nets|Charlotte:Hornets|Chicago:Bulls|Cleveland:Cavaliers|Dallas:Mavericks|" +
      "Denver:Nuggets|Detroit:Pistons|Golden State:Warriors|Houston:Rockets|Indiana:Pacers|Los Angeles:Clippers|" +
      "Los Angeles:Lakers|Memphis:Grizzlies|Miami:Heat|Milwaukee:Bucks|Minnesota:Timberwolves|New Orleans:Pelicans|" +
      "New York:Knicks|Oklahoma City:Thunder|Orlando:Magic|Philadelphia:76ers|Phoenix:Suns|Portland:Trail Blazers|" +
      "Sacramento:Kings|San Antonio:Spurs|Toronto:Raptors|Utah:Jazz|Washington:Wizards",
  ),
  nhl: mk(
    "Anaheim:Ducks|Boston:Bruins|Buffalo:Sabres|Calgary:Flames|Carolina:Hurricanes|Chicago:Blackhawks|Colorado:Avalanche|" +
      "Columbus:Blue Jackets|Dallas:Stars|Detroit:Red Wings|Edmonton:Oilers|Florida:Panthers|Los Angeles:Kings|" +
      "Minnesota:Wild|Montreal:Canadiens|Nashville:Predators|New Jersey:Devils|New York:Islanders|New York:Rangers|" +
      "Ottawa:Senators|Philadelphia:Flyers|Pittsburgh:Penguins|San Jose:Sharks|Seattle:Kraken|St. Louis:Blues|" +
      "Tampa Bay:Lightning|Toronto:Maple Leafs|Utah:Mammoth|Vancouver:Canucks|Vegas:Golden Knights|Washington:Capitals|" +
      "Winnipeg:Jets",
  ),
  mlb: mk(
    "Arizona:Diamondbacks|Atlanta:Braves|Baltimore:Orioles|Boston:Red Sox|Chicago:Cubs|Chicago:White Sox|Cincinnati:Reds|" +
      "Cleveland:Guardians|Colorado:Rockies|Detroit:Tigers|Houston:Astros|Kansas City:Royals|Los Angeles:Angels|" +
      "Los Angeles:Dodgers|Miami:Marlins|Milwaukee:Brewers|Minnesota:Twins|New York:Mets|New York:Yankees|:Athletics|" +
      "Philadelphia:Phillies|Pittsburgh:Pirates|San Diego:Padres|San Francisco:Giants|Seattle:Mariners|St. Louis:Cardinals|" +
      "Tampa Bay:Rays|Texas:Rangers|Toronto:Blue Jays|Washington:Nationals",
  ),
  wnba: mk(
    "Atlanta:Dream|Chicago:Sky|Connecticut:Sun|Dallas:Wings|Golden State:Valkyries|Indiana:Fever|Las Vegas:Aces|" +
      "Los Angeles:Sparks|Minnesota:Lynx|New York:Liberty|Phoenix:Mercury|Portland:Fire|Seattle:Storm|Toronto:Tempo|" +
      "Washington:Mystics",
  ),
};

/** "Chiefs" -> "Kansas City Chiefs" (pro leagues); college / unknown names are returned unchanged. */
export function saoFullName(league: LeagueKey, name: string): string {
  return FULL[league]?.[norm(name)] ?? name;
}

// ---------- parsing ----------

export interface SaoRawGame {
  id: string;
  commence: string;
  away: string;
  home: string;
  /** book -> market -> [awayCell, homeCell] (raw td inner HTML) */
  cells: Map<string, Partial<Record<MarketKey, [string, string]>>>;
}

function teamOf(row: string): string | undefined {
  const plate = /class="team-name"[^>]*>([\s\S]*?)<span class="team-record/.exec(row)?.[1] ?? row;
  const name = /aria-label="([^"]+)"/.exec(plate)?.[1] ?? /<span>\s*([^<]+?)\s*<\/span>/.exec(plate)?.[1];
  return name ? decode(name) : undefined;
}

const cellsOf = (row: string) => [...row.matchAll(/<td class="game-odds[^"]*">([\s\S]*?)<\/td>/g)].map((m) => m[1]);

/** Parse one ScoresAndOdds /{league}/odds page into raw games (no time filtering). */
export function parseScoresAndOddsRaw(html: string, league: LeagueKey): SaoRawGame[] {
  const games = new Map<string, SaoRawGame>();
  const tables = html.split(/<table\b/).slice(1).filter((t) => /class="[^"]*\bodds-table\b/.test(t.slice(0, 300)));
  for (const table of tables) {
    const thead = /<thead>([\s\S]*?)<\/thead>/.exec(table)?.[1] ?? "";
    const books = [...thead.matchAll(/<th class="book-logo">([\s\S]*?)<\/th>/g)].map((m) => {
      const alt = /alt="([^"]*)"/.exec(m[1])?.[1];
      return alt ? webBookKey(alt) : "";
    });
    for (const tb of table.matchAll(/<tbody id="odds-table-(spread|total|moneyline)--\d+"[\s\S]*?<\/tbody>/g)) {
      const market = TABLE_MARKET[tb[1]];
      const rows = tb[0].split(/<tr\b/).slice(1);
      for (let i = 0; i + 1 < rows.length; i++) {
        const time = /data-role="localtime"\s+data-value="([^"]+)"/.exec(rows[i])?.[1];
        if (!time) continue;
        const awayRow = rows[i];
        const homeRow = rows[i + 1];
        i++;
        const away = teamOf(awayRow);
        const home = teamOf(homeRow);
        const t = Date.parse(time);
        if (!away || !home || !Number.isFinite(t)) continue;
        const commence = new Date(t).toISOString();
        const ev = /data-event="[a-z]+\/(\d+)"/.exec(awayRow)?.[1];
        const id = ev ?? `${norm(away)}@${norm(home)}@${commence}`;
        let g = games.get(id);
        if (!g) {
          g = { id, commence, away: saoFullName(league, away), home: saoFullName(league, home), cells: new Map() };
          games.set(id, g);
        }
        const a = cellsOf(awayRow);
        const h = cellsOf(homeRow);
        books.forEach((b, k) => {
          if (!b || SKIP_BOOKS.has(b) || a[k] == null || h[k] == null) return;
          const per = g!.cells.get(b) ?? {};
          per[market] = [a[k], h[k]];
          g!.cells.set(b, per);
        });
      }
    }
  }
  return [...games.values()];
}

function cell(c: string): { price?: number; point?: number; ou?: "o" | "u" } {
  const ml = /class="data-moneyline">\s*([^<]+?)\s*</.exec(c)?.[1];
  if (ml) return { price: parseAmerican(ml) };
  const val = /class="data-value">\s*([^<]+?)\s*</.exec(c)?.[1];
  const odds = /class="data-odds">\s*([^<]+?)\s*</.exec(c)?.[1];
  const ou = /^[ou]\d/i.test(val ?? "") ? (val![0].toLowerCase() as "o" | "u") : undefined;
  return { price: parseAmerican(odds), point: val ? parseLine(val) : undefined, ou };
}

function marketsOfGame(g: SaoRawGame, wanted: MarketKey[]): BookMarket[] {
  const out: BookMarket[] = [];
  for (const [book, per] of g.cells) {
    const bookTitle = BOOK_TITLES[book] ?? book;
    for (const key of wanted) {
      const c = per[key];
      if (!c) continue;
      const [a, h] = c.map(cell);
      if (a.price == null || h.price == null) continue;
      let outcomes: BookOutcome[] | undefined;
      if (key === "h2h") outcomes = [{ name: g.home, price: h.price }, { name: g.away, price: a.price }];
      else if (key === "spreads" && h.point != null && a.point != null && !a.ou && !h.ou && Math.abs(h.point + a.point) < 1e-9)
        outcomes = [
          { name: g.home, price: h.price, point: h.point === 0 ? 0 : h.point },
          { name: g.away, price: a.price, point: a.point === 0 ? 0 : a.point },
        ];
      else if (key === "totals" && a.point != null && a.point > 0 && h.point === a.point && a.ou && h.ou && a.ou !== h.ou) {
        const [o, u] = a.ou === "o" ? [a, h] : [h, a];
        outcomes = [{ name: "Over", price: o.price!, point: o.point }, { name: "Under", price: u.price!, point: u.point }];
      }
      if (outcomes) out.push({ book, bookTitle, key, outcomes });
    }
  }
  return out;
}

/** Parse a ScoresAndOdds odds page into GameOdds (all games on the page, any start time; games without odds dropped). */
export function parseScoresAndOdds(html: string, league: LeagueKey, wanted: MarketKey[]): GameOdds[] {
  const sport = LEAGUES[league].sport;
  return parseScoresAndOddsRaw(html, league)
    .map((g) => ({
      id: `sao-${g.id}`,
      league,
      sport,
      commence: g.commence,
      home: g.home,
      away: g.away,
      markets: marketsOfGame(g, wanted),
    }))
    .filter((g) => g.markets.length > 0);
}

/** Week key the page links to itself with, e.g. "2026-reg-15". */
export function saoWeekOf(html: string, league: LeagueKey): string | undefined {
  return new RegExp(`/${league}/odds\\?week=([0-9]{4}-[a-z]+-[0-9]+)`).exec(html)?.[1];
}

/** "2026-reg-15" -> "2026-reg-16". */
export function saoNextWeek(week: string): string | undefined {
  const m = /^(\d{4})-([a-z]+)-(\d+)$/.exec(week);
  return m ? `${m[1]}-${m[2]}-${Number(m[3]) + 1}` : undefined;
}

// ---------- site ----------

export const scoresAndOddsSite: WebOddsSite = {
  name: "ScoresAndOdds",
  leagues: [...WEEKLY, ...DAILY],
  async fetchLeague(league, wanted, ctx: SiteCtx) {
    if (!WEEKLY.includes(league) && !DAILY.includes(league)) return [];
    const end = ctx.now + (ctx.hoursAhead > 0 ? ctx.hoursAhead : 72) * 3600_000;
    const byId = new Map<string, GameOdds>();
    let requests = 0;
    let ok = 0;
    let lastErr = "";
    const load = async (url: string): Promise<{ html: string; games: GameOdds[] } | undefined> => {
      if (requests++ > 0) await ctx.polite();
      try {
        const { text } = await getPage(url, ctx.signal);
        const games = parseScoresAndOdds(text, league, wanted);
        // even a day without games has the (empty) odds tables; none at all = the layout changed
        if (!games.length && !/odds-table-(spread|total|moneyline)--/.test(text))
          throw new Error(`ScoresAndOdds layout changed (${url})`);
        ok++;
        for (const g of games) if (!byId.has(g.id)) byId.set(g.id, g);
        return { html: text, games };
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        lastErr = errMsg(e);
        ctx.log(`[sao] ${league}: ${lastErr}`);
        return undefined;
      }
    };

    if (WEEKLY.includes(league)) {
      let page = await load(`${BASE}/${league}/odds`);
      let week = page ? saoWeekOf(page.html, league) : undefined;
      for (let n = 1; page && week && n < MAX_WEEK_PAGES; n++) {
        const times = [...page.html.matchAll(/data-role="localtime"\s+data-value="([^"]+)"/g)].map((m) => Date.parse(m[1]));
        if (!times.length || Math.max(...times.filter(Number.isFinite)) >= end) break;
        const next = saoNextWeek(week);
        if (!next) break;
        page = await load(`${BASE}/${league}/odds?week=${next}`);
        week = next;
      }
    } else {
      for (const d of espnDays(ctx.now, ctx.hoursAhead)) {
        const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
        if (Date.parse(`${iso}T00:00:00-05:00`) > end) break;
        await load(`${BASE}/${league}/odds?date=${iso}`);
      }
    }
    if (!ok) throw new Error(`ScoresAndOdds ${league} failed: ${lastErr}`);
    const out = [...byId.values()].filter((g) => inWindow(g.commence, ctx.now, ctx.hoursAhead));
    out.sort((a, b) => a.commence.localeCompare(b.commence));
    ctx.log(`[sao] ${league}: ${requests} page(s), ${out.length} upcoming game(s) with odds`);
    return out;
  },
};
