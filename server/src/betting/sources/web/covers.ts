// Covers.com odds screens (server-rendered HTML, ~0.5-7 MB per page):
//   https://www.covers.com/sport/{sport}/{league}/odds      e.g. football/nfl, basketball/ncaab, soccer/premier-league
// Layout: one <div role="tabpanel" id="tab-{moneyline|spread|total|spreadtotal}"> per market (soccer: moneyline + total),
// each holding <table class="covers-odds-table"> with one <tr class="oddsGameRow"> per game:
//   td.left-cell: div.game-time "<span>Today,&nbsp;</span><span>20:15</span>" | "Dec 24, 7:00 PM" (US Eastern) | "FINAL"
//                 div.away-cell / div.home-cell: <img src=".../svg_logos/{league}/{slug}.svg"> <strong>ABBR</strong>
//   td[data-book="FanDuel"][data-game="380132"] x B:  div.away-cell / div.home-cell (/ div.draw-cell for soccer 1X2),
//                 each "<a ...>{line, e.g. +10.5 | o 36.5}&nbsp;<span class="American __american">-110</span>..."
// The page carries team ABBREVIATIONS only, so full names come from the league's teams page
//   https://www.covers.com/sport/{sport}/{league}/teams   (<a href=".../teams/main/kansas-city-chiefs"><img alt="Kansas City"
//   src=".../svg_logos/nfl/kc.svg">) keyed by the same logo slug; cached in-process for 24 h.
// Only the current slate is served (NFL: the week; other leagues: today's US-Eastern day); there is no date parameter.
//
// LOCATION: Covers geolocates the visitor (OddsPage.init({countryCode, stateProvince})) and shows that market's books.
// From a Canadian (Ontario) IP the books are Ontario's iGaming books (bet365, BetMGM, DraftKings, FanDuel, theScore Bet,
// BET99, Betway, Sports Interaction, TonyBet, Tooniebet, Betano, Betinia), whose prices can differ from the US books of
// the same name. We do not override the location (no geo workarounds); bookTitle is suffixed with the region so
// consumers can tell, e.g. "FanDuel (CA-ON)".
import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { parseAmerican, parseLine } from "../espn.js";
import { LEAGUES, inWindow } from "../leagues.js";
import { BOOK_TITLES, SKIP_BOOKS, decode, getPage, webBookKey } from "../webOdds.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

/** LeagueKey -> Covers "{sport}/{league}" path segment. */
export const COVERS_PATH: Partial<Record<LeagueKey, string>> = {
  nfl: "football/nfl",
  ncaaf: "football/ncaaf",
  nba: "basketball/nba",
  ncaab: "basketball/ncaab",
  nhl: "hockey/nhl",
  epl: "soccer/premier-league",
  ucl: "soccer/champions-league",
};

const TAB_MARKET: Record<string, MarketKey> = { moneyline: "h2h", spread: "spreads", total: "totals" };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const SLUG_WORDS: Record<string, string> = {
  la: "LA", fl: "(FL)", oh: "(OH)", uic: "UIC", ucf: "UCF", usc: "USC", ucla: "UCLA", unlv: "UNLV", utep: "UTEP", utsa: "UTSA",
  lsu: "LSU", byu: "BYU", tcu: "TCU", smu: "SMU", vcu: "VCU", uab: "UAB", uconn: "UConn", unc: "UNC", siu: "SIU", liu: "LIU",
};
const slugName = (slug: string) =>
  slug.replace(/(^|-)a-m(?=-|$)/, "$1a&m").split("-").map((w) => SLUG_WORDS[w] ?? (w === "a&m" ? "A&M" : titleCase(w))).join(" ");
const slugify =(s: string) => s.toLowerCase().replace(/&amp;|&/g, "").replace(/['.]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Parse a Covers teams page into logo-slug -> full team name. Pro leagues: "Kansas City" + slug "kansas-city-chiefs"
 * -> "Kansas City Chiefs". College: "New Orleans" + "new-orleans-privateers" -> "New Orleans Privateers"; when the slug
 * doesn't extend the school name ("Nebraska Omaha" / "omaha-mavericks") the school name alone is used. Soccer: the
 * display name ("Arsenal", "AFC Bournemouth").
 */
export function parseCoversTeams(html: string, soccer = false): Map<string, string> {
  const out = new Map<string, string>();
  const re = /<a[^>]*href="[^"]*\/teams\/main\/([a-z0-9-]+)"[^>]*>\s*<img alt="([^"]+)"[^>]*svg_logos\/[^/"]+\/([a-z0-9_-]+)\.svg/g;
  for (const m of html.matchAll(re)) {
    const [, urlSlug, altRaw, logo] = m;
    const alt = decode(altRaw);
    let name = alt;
    if (!soccer) {
      const base = slugify(alt);
      if (urlSlug.startsWith(base + "-") && !alt.includes("."))
        name = `${alt} ${titleCase(urlSlug.slice(base.length + 1).replace(/-/g, " "))}`;
      else name = slugName(urlSlug); // "N.Y. Jets" -> "New York Jets", "GW" -> "George Washington Revolutionaries"
    }
    if (!out.has(logo)) out.set(logo, name);
  }
  return out;
}

/** US-Eastern wall clock -> epoch ms (handles EST/EDT). */
export function easternToUtc(y: number, mo: number, d: number, h: number, mi: number): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - t; // local - utc
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return t;
}

/** "Dec 21, 2026, 1:28 AM ET" (page "Last updated") or now -> the page's reference US-Eastern date. */
function referenceDate(html: string, now: number): { y: number; mo: number; d: number } {
  const m = /Last updated\s+([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),\s*(\d{4})/.exec(html);
  if (m) return { y: +m[3], mo: MONTHS.indexOf(m[1].toLowerCase()) + 1, d: +m[2] };
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(new Date(now))
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year, mo: +p.month, d: +p.day };
}

/** "Today, 20:15" | "Tomorrow, 7:00 PM" | "Dec 24, 13:00" -> ISO, else undefined (FINAL / live / postponed). */
export function parseCoversTime(text: string, ref: { y: number; mo: number; d: number }): string | undefined {
  const m = /^(Today|Tomorrow|([A-Z][a-z]{2})[a-z]*\.? (\d{1,2})),?\s+(\d{1,2}):(\d{2})\s*([AP]M)?$/i.exec(text.trim());
  if (!m) return undefined;
  let { y, mo, d } = ref;
  if (/^tomorrow$/i.test(m[1])) {
    const t = new Date(Date.UTC(y, mo - 1, d + 1));
    [y, mo, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  } else if (m[2]) {
    const mm = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    if (!mm) return undefined;
    if (mm < ref.mo - 6) y++; // Dec page listing a Jan game
    else if (mm > ref.mo + 6) y--;
    [mo, d] = [mm, +m[3]];
  }
  let h = +m[4];
  if (m[6]) h = (h % 12) + (m[6].toUpperCase() === "PM" ? 12 : 0);
  return new Date(easternToUtc(y, mo, d, h, +m[5])).toISOString();
}

interface Side {
  price?: number;
  point?: number;
  ou?: "o" | "u";
}

function side(seg: string | undefined): Side {
  if (!seg) return {};
  const i = seg.indexOf('class="American __american"');
  if (i < 0) return {};
  const priceTxt = decode(/^[^>]*>([^<]*)</.exec(seg.slice(i))?.[1].replace(/&#x2B;/gi, "+") ?? "");
  const lineTxt = decode(seg.slice(0, i).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&#x2B;/gi, "+")).replace(/<span\s*$/, "").trim();
  const ou = /^[ou]\s*\d/i.test(lineTxt) ? (lineTxt[0].toLowerCase() as "o" | "u") : undefined;
  return { price: parseAmerican(priceTxt), point: lineTxt ? parseLine(lineTxt.replace(/\s+/g, "")) : undefined, ou };
}

function cellSides(td: string): { away: Side; home: Side; draw: Side } {
  const parts = td.split(/<div class="td-cell (away|home|draw)-cell[^"]*">/);
  const got: Record<string, string> = {};
  for (let k = 1; k + 1 < parts.length; k += 2) got[parts[k]] = parts[k + 1];
  return { away: side(got.away), home: side(got.home), draw: side(got.draw) };
}

export interface CoversParseOpts {
  league: LeagueKey;
  wanted: MarketKey[];
  /** logo slug -> full team name (parseCoversTeams). Games with an unknown team are dropped. */
  teams: Map<string, string>;
  /** Used only if the page has no "Last updated" date. */
  now?: number;
  /** Suffix for bookTitle, e.g. "CA-ON" (from the page's OddsPage.init). */
  region?: string;
}

/** The visitor region Covers rendered the page for, e.g. "CA-ON" / "US-NJ". */
export function coversRegion(html: string): string | undefined {
  const c = /OddsPage\.init\(\{\s*countryCode:\s*"([A-Za-z]*)"(?:,\s*stateProvince:\s*"([A-Za-z]*)")?/.exec(html);
  if (!c?.[1]) return undefined;
  return c[2] ? `${c[1]}-${c[2]}`.toUpperCase() : c[1].toUpperCase();
}

/** Parse one Covers odds page into pre-game GameOdds (no time-window filtering). Exported for testing. */
export function parseCovers(html: string, opts: CoversParseOpts): GameOdds[] {
  const { league, wanted, teams } = opts;
  const sport = LEAGUES[league].sport;
  const soccer = sport === "soccer";
  const ref = referenceDate(html, opts.now ?? Date.now());
  const games = new Map<string, GameOdds>();
  const seen = new Set<string>();

  const tabRe = /<div role="tabpanel"[^>]*\sid="tab-([a-z]+)"/g;
  const tabs = [...html.matchAll(tabRe)].map((m) => ({ id: m[1], at: m.index! }));
  tabs.forEach((tab, ti) => {
    const key = TAB_MARKET[tab.id];
    if (!key || !wanted.includes(key) || (soccer && key === "spreads")) return;
    const section = html.slice(tab.at, ti + 1 < tabs.length ? tabs[ti + 1].at : undefined);
    const rows = section.split(/<tr\b[^>]*class="oddsGameRow"[^>]*>/).slice(1);
    for (const rowRaw of rows) {
      const row = rowRaw.split(/<\/tr>/)[0];
      const timeHtml = /<div class="td-cell game-time[^"]*">([\s\S]*?)<\/div>/.exec(row)?.[1] ?? "";
      if (/final|live|postp|cancel|susp|delay/i.test(timeHtml)) continue;
      const commence = parseCoversTime(decode(timeHtml.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ")), ref);
      if (!commence) continue;
      const teamsDiv = /<div class="div-cell teams-div">([\s\S]*?)<div class="div-cell opening-lines-div">/.exec(row)?.[1] ?? row;
      const logo = (cls: string) =>
        new RegExp(`<div class="td-cell ${cls}-cell[^"]*">[\\s\\S]*?svg_logos/[^/"]+/([a-z0-9_-]+)\\.svg`).exec(teamsDiv)?.[1];
      // the odds page and the teams page can use different logo slugs ("totten" / "spurs" for Tottenham):
      // fall back to the one team whose name starts with the slug
      const teamOf = (slug: string | undefined) => {
        if (!slug) return undefined;
        const hit = teams.get(slug);
        if (hit || slug.length < 4) return hit;
        const cands = [...new Set(teams.values())].filter((n) => slugify(n).replace(/-/g, "").startsWith(slug.replace(/[-_]/g, "")));
        return cands.length === 1 ? cands[0] : undefined;
      };
      const away = teamOf(logo("away"));
      const home = teamOf(logo("home"));
      if (!away || !home || away === home) continue;
      const tds = row.split(/<td\b(?=[^>]*\sdata-book=)/).slice(1);
      for (const td of tds) {
        const bookName = decode(/data-book="([^"]*)"/.exec(td)?.[1] ?? "");
        const gameId = /data-game="(\d+)"/.exec(td)?.[1];
        if (!bookName || !gameId) continue;
        const book = webBookKey(bookName);
        if (SKIP_BOOKS.has(book)) continue;
        const id = `covers-${gameId}`;
        let g = games.get(id);
        if (!g) games.set(id, (g = { id, league, sport, commence, home, away, markets: [] }));
        const sk = `${id}|${book}|${key}`;
        if (seen.has(sk)) continue;
        const { away: a, home: h, draw } = cellSides(td);
        if (a.price == null || h.price == null) continue;
        let outcomes: BookOutcome[] | undefined;
        if (key === "h2h") {
          if (!soccer) outcomes = [{ name: home, price: h.price }, { name: away, price: a.price }];
          else if (draw.price != null)
            outcomes = [{ name: home, price: h.price }, { name: away, price: a.price }, { name: "Draw", price: draw.price }];
        } else if (key === "spreads") {
          if (a.point != null && h.point != null && Math.abs(a.point + h.point) < 1e-9)
            outcomes = [{ name: home, price: h.price, point: h.point }, { name: away, price: a.price, point: a.point }];
        } else if (a.point != null && a.point > 0 && a.point === h.point && a.ou && h.ou && a.ou !== h.ou) {
          const [o, u] = a.ou === "o" ? [a, h] : [h, a];
          outcomes = [{ name: "Over", price: o.price!, point: o.point }, { name: "Under", price: u.price!, point: u.point }];
        }
        if (!outcomes) continue;
        seen.add(sk);
        const base = BOOK_TITLES[book] ?? bookName;
        const m: BookMarket = { book, bookTitle: opts.region ? `${base} (${opts.region})` : base, key, outcomes };
        const ts = Number(/data-date="(\d+)"/.exec(td)?.[1]);
        if (ts > 1e9) m.lastUpdate = new Date(ts * 1000).toISOString();
        g.markets.push(m);
      }
    }
  });
  return [...games.values()].filter((g) => g.markets.length);
}

const TEAMS_TTL_MS = 24 * 3600_000;
const teamCache = new Map<LeagueKey, { at: number; map: Map<string, string> }>();

async function teamsFor(league: LeagueKey, path: string, ctx: SiteCtx): Promise<Map<string, string>> {
  const c = teamCache.get(league);
  if (c && Date.now() - c.at < TEAMS_TTL_MS) return c.map;
  await ctx.polite();
  const { text } = await getPage(`https://www.covers.com/sport/${path}/teams`, ctx.signal);
  const map = parseCoversTeams(text, LEAGUES[league].sport === "soccer");
  if (map.size < 8) throw new Error(`Covers ${league} teams page layout changed (${map.size} teams)`);
  teamCache.set(league, { at: Date.now(), map });
  return map;
}

export const coversSite: WebOddsSite = {
  name: "Covers",
  leagues: Object.keys(COVERS_PATH) as LeagueKey[],
  async fetchLeague(league, wanted, ctx) {
    const path = COVERS_PATH[league];
    if (!path) return [];
    await ctx.polite();
    const { text } = await getPage(`https://www.covers.com/sport/${path}/odds`, ctx.signal);
    if (!/class="covers-odds-table"/.test(text)) throw new Error(`Covers ${league} odds page layout changed (no odds table)`);
    if (!/class="oddsGameRow"/.test(text)) return [];
    const teams = await teamsFor(league, path, ctx);
    const region = coversRegion(text);
    const games = parseCovers(text, { league, wanted, teams, now: ctx.now, region }).filter((g) =>
      inWindow(g.commence, ctx.now, ctx.hoursAhead),
    );
    ctx.log(`[web] ${league}: Covers ${games.length} upcoming game(s)${region ? ` (books for ${region})` : ""}`);
    return games;
  },
};
