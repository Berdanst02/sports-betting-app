// SportsbookReview (sportsbookreview.com) public odds pages. Next.js, server-rendered __NEXT_DATA__ JSON:
//   https://www.sportsbookreview.com/betting-odds/{slug}/                      -> pointspread / full game (default)
//   https://www.sportsbookreview.com/betting-odds/{slug}/money-line/full-game/
//   https://www.sportsbookreview.com/betting-odds/{slug}/totals/full-game/
//   optional ?date=YYYY-MM-DD (US Eastern day) for daily leagues, ?week=WeekN for NFL / college football.
// __NEXT_DATA__.props.pageProps:
//   week: "Week15" (football only), region{xRegionCode}, oddsTables[]{league, oddsTableModel{sportsbooks[]{name,machineName},
//   gameRows[]{gameView{gameId,startDate,status,gameStatusText,homeTeam{fullName},awayTeam{fullName}},
//              oddsViews[](null | {sportsbook, viewType, currentLine{homeOdds,awayOdds,drawOdds,overOdds,underOdds,
//                                                                    homeSpread,awaySpread,total}})}}}]
//   viewType: MoneyLineData... | PointspreadData... | TotalData...  (one market per page).
//
// CAVEATS
//  - The book list is chosen by SBR from the visitor's IP region (pageProps.region). From an Ontario IP it is
//    Ontario books (tooniebet, sportsinteraction, bet365, draftkings, betmgm, bet99, betinia, betway, tonybet,
//    betano) whose prices are the Ontario books' prices, which can differ from the same brand's US prices.
//    We don't try to change the region (no geo workarounds); we just report what the page shows.
//  - Soccer "money-line" on SBR is 2-way (drawOdds 0 = missing), so soccer h2h is only kept if a draw price exists.
//  - Future ?date= / ?week= pages are often empty until SBR rolls its slate over; the default page is the main source.

import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { LEAGUES, errMsg, inWindow } from "../leagues.js";
import { BOOK_TITLES, SKIP_BOOKS, decode, getPage, webBookKey } from "../webOdds.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

const BASE = "https://www.sportsbookreview.com/betting-odds";

/** Verified league slugs (seen in the site nav / fetched 2026-12). */
export const SBR_SLUG: Partial<Record<LeagueKey, string>> = {
  nfl: "nfl-football",
  ncaaf: "college-football",
  nba: "nba-basketball",
  ncaab: "ncaa-basketball",
  mlb: "mlb-baseball",
  nhl: "nhl-hockey",
  epl: "english-premier-league",
  mls: "major-league-soccer",
  ucl: "champions-league",
};

const MARKET_PATH: Record<MarketKey, string> = {
  spreads: "", // default page = pointspread/full-game
  h2h: "money-line/full-game/",
  totals: "totals/full-game/",
};

interface SbrLine {
  homeOdds?: number | null;
  awayOdds?: number | null;
  drawOdds?: number | null;
  overOdds?: number | null;
  underOdds?: number | null;
  homeSpread?: number | null;
  awaySpread?: number | null;
  total?: number | null;
}

export interface SbrGame {
  id: string;
  commence: string;
  home: string;
  away: string;
  status: string;
  statusText: string;
  /** book key -> market -> current line */
  lines: Map<string, Partial<Record<MarketKey, SbrLine>>>;
  titles: Map<string, string>;
}

export interface SbrPage {
  /** Market shown on this page (null when no odds rows). */
  market: MarketKey | null;
  /** "Week15" on football pages. */
  week?: string;
  region?: string;
  games: SbrGame[];
}

function viewMarket(viewType: string): MarketKey | null {
  if (/^MoneyLine/i.test(viewType)) return "h2h";
  if (/^Pointspread/i.test(viewType)) return "spreads";
  if (/^Total/i.test(viewType)) return "totals";
  return null;
}

/** Parse one SBR odds page (HTML containing __NEXT_DATA__). Pure; exported for testing on fixtures. */
export function parseSbrPage(html: string): SbrPage {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error("SportsbookReview page has no __NEXT_DATA__");
  const pp = JSON.parse(m[1])?.props?.pageProps;
  const tables: any[] = pp?.oddsTables;
  if (!Array.isArray(tables)) throw new Error("SportsbookReview page has no pageProps.oddsTables (layout changed?)");
  let market: MarketKey | null = null;
  const games: SbrGame[] = [];
  for (const t of tables) {
    const model = t?.oddsTableModel;
    const sbNames = new Map<string, string>();
    for (const sb of model?.sportsbooks ?? []) if (sb?.machineName) sbNames.set(sb.machineName, String(sb.name ?? sb.machineName));
    for (const row of model?.gameRows ?? []) {
      const gv = row?.gameView;
      const home = gv?.homeTeam?.fullName ?? gv?.homeTeam?.name;
      const away = gv?.awayTeam?.fullName ?? gv?.awayTeam?.name;
      const t0 = Date.parse(gv?.startDate ?? "");
      if (!home || !away || !Number.isFinite(t0)) continue;
      const g: SbrGame = {
        id: String(gv.gameId),
        commence: new Date(t0).toISOString(),
        home: decode(String(home)),
        away: decode(String(away)),
        status: String(gv.status ?? ""),
        statusText: String(gv.gameStatusText ?? ""),
        lines: new Map(),
        titles: new Map(),
      };
      for (const v of row?.oddsViews ?? []) {
        if (!v?.sportsbook || !v.currentLine) continue;
        const mk = viewMarket(String(v.viewType ?? ""));
        if (!mk) continue;
        market ??= mk;
        const book = webBookKey(String(v.sportsbook));
        if (!book || SKIP_BOOKS.has(book)) continue;
        const per = g.lines.get(book) ?? {};
        per[mk] = v.currentLine as SbrLine;
        g.lines.set(book, per);
        g.titles.set(book, BOOK_TITLES[book] ?? sbNames.get(String(v.sportsbook)) ?? String(v.sportsbook));
      }
      games.push(g);
    }
  }
  return {
    market,
    week: typeof pp.week === "string" && pp.week ? pp.week : undefined,
    region: pp?.region?.xRegionCode ?? pp?.regionCode,
    games,
  };
}

const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const price = (x: unknown): number | undefined => {
  const n = num(x);
  return n != null && Math.abs(n) >= 100 ? n : undefined; // 0 / null = missing
};

/** Merge parsed pages (any markets / days) into GameOdds. Pure; no time filtering. */
export function sbrToGameOdds(pages: SbrPage[], league: LeagueKey, wanted: MarketKey[]): GameOdds[] {
  const sport = LEAGUES[league].sport;
  const soccer = sport === "soccer";
  const byId = new Map<string, SbrGame>();
  for (const p of pages)
    for (const g of p.games) {
      const have = byId.get(g.id);
      if (!have) {
        byId.set(g.id, { ...g, lines: new Map([...g.lines].map(([b, l]) => [b, { ...l }])), titles: new Map(g.titles) });
        continue;
      }
      for (const [b, l] of g.lines) have.lines.set(b, { ...(have.lines.get(b) ?? {}), ...l });
      for (const [b, t] of g.titles) have.titles.set(b, t);
    }
  const out: GameOdds[] = [];
  for (const g of byId.values()) {
    const markets: BookMarket[] = [];
    for (const [book, per] of g.lines) {
      for (const key of wanted) {
        const l = per[key];
        if (!l) continue;
        let outcomes: BookOutcome[] | undefined;
        if (key === "h2h") {
          const h = price(l.homeOdds);
          const a = price(l.awayOdds);
          const d = price(l.drawOdds);
          if (h != null && a != null && (!soccer || d != null)) {
            outcomes = [{ name: g.home, price: h }, { name: g.away, price: a }];
            if (soccer) outcomes.push({ name: "Draw", price: d! });
          }
        } else if (key === "spreads") {
          const h = price(l.homeOdds);
          const a = price(l.awayOdds);
          const hp = num(l.homeSpread);
          const ap = num(l.awaySpread);
          if (h != null && a != null && hp != null && ap != null && Math.abs(hp + ap) < 1e-9)
            outcomes = [{ name: g.home, price: h, point: hp }, { name: g.away, price: a, point: ap }];
        } else if (key === "totals") {
          const o = price(l.overOdds);
          const u = price(l.underOdds);
          const t = num(l.total);
          if (o != null && u != null && t != null && t > 0)
            outcomes = [{ name: "Over", price: o, point: t }, { name: "Under", price: u, point: t }];
        }
        if (outcomes) markets.push({ book, bookTitle: g.titles.get(book) ?? book, key, outcomes });
      }
    }
    out.push({ id: `sbr-${g.id}`, league, sport, commence: g.commence, home: g.home, away: g.away, markets });
  }
  return out;
}

const DONE = /final|postp|cancel|susp|delay|abandon|forfeit/i;

/** Pre-game, in-window games only. */
export function sbrUpcoming(pages: SbrPage[], league: LeagueKey, wanted: MarketKey[], now: number, hoursAhead: number): GameOdds[] {
  const done = new Set(pages.flatMap((p) => p.games.filter((g) => g.status === "1" || DONE.test(g.statusText)).map((g) => `sbr-${g.id}`)));
  return sbrToGameOdds(pages, league, wanted).filter(
    (g) => !done.has(g.id) && g.markets.length && inWindow(g.commence, now, hoursAhead),
  );
}

/** US-Eastern calendar day (YYYY-MM-DD) of a timestamp. */
function etDay(t: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
}

/** Extra ?date= / ?week= pages per market beyond the default page (tunable, e.g. by the check script). */
export const sbrOptions = { maxExtraPages: 2 };

export const sbrSite: WebOddsSite = {
  name: "SportsbookReview",
  leagues: Object.keys(SBR_SLUG) as LeagueKey[],
  async fetchLeague(league: LeagueKey, wanted: MarketKey[], ctx: SiteCtx): Promise<GameOdds[]> {
    const slug = SBR_SLUG[league];
    if (!slug) return [];
    const end = ctx.now + (ctx.hoursAhead > 0 ? ctx.hoursAhead : 72) * 3600_000;
    const markets = (["spreads", "h2h", "totals"] as MarketKey[]).filter((k) => wanted.includes(k));
    const pages: SbrPage[] = [];
    let extras: string[] | undefined; // query strings for extra pages, decided from the first default page
    const emptyExtras = new Set<string>();
    let errors = 0;
    let lastErr = "";
    for (const mk of markets) {
      const url = `${BASE}/${slug}/${MARKET_PATH[mk]}`;
      await ctx.polite();
      let first: SbrPage;
      try {
        first = parseSbrPage((await getPage(url, ctx.signal)).text);
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        errors++;
        lastErr = errMsg(e);
        ctx.log(`[sbr] ${league} ${mk}: ${lastErr}`);
        continue;
      }
      pages.push(first);
      if (!extras) {
        extras = [];
        const lastStart = Math.max(0, ...first.games.map((g) => Date.parse(g.commence)));
        const wk = /^Week\s*(\d+)$/i.exec(first.week ?? "");
        if (wk) {
          // football: the default page is the current week; add the next week if the window reaches past it
          if (lastStart < end) extras.push(`?week=Week${Number(wk[1]) + 1}`);
        } else {
          // daily leagues: the default page is one ET day (it can lag a day behind after midnight);
          // add the window's other ET days the default page doesn't show
          const covered = new Set(first.games.map((g) => etDay(Date.parse(g.commence))));
          const days = new Set<string>();
          for (let t = ctx.now; t < end; t += 3 * 3600_000) days.add(etDay(t));
          days.add(etDay(end));
          for (const d of [...days].sort()) if (!covered.has(d)) extras.push(`?date=${d}`);
        }
        extras = extras.slice(0, sbrOptions.maxExtraPages);
      }
      for (const q of extras) {
        if (emptyExtras.has(q)) continue; // an earlier market found nothing for that day/week
        await ctx.polite();
        try {
          const p = parseSbrPage((await getPage(url + q, ctx.signal)).text);
          if (!p.games.length) emptyExtras.add(q);
          pages.push(p);
        } catch (e) {
          if (ctx.signal.aborted) throw e;
          ctx.log(`[sbr] ${league} ${mk} ${q}: ${errMsg(e)}`);
        }
      }
    }
    if (errors && errors === markets.length) throw new Error(`SportsbookReview ${league}: ${lastErr}`);
    const region = pages.find((p) => p.region)?.region;
    const games = sbrUpcoming(pages, league, wanted, ctx.now, ctx.hoursAhead);
    ctx.log(`[sbr] ${league}: ${pages.length} page(s)${region ? ` (region ${region})` : ""}, ${games.length} upcoming game(s)`);
    return games;
  },
};
