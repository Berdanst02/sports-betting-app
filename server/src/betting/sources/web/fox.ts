// FOX Sports betting hub pages (public, server-rendered Nuxt 3):
//   https://www.foxsports.com/betting/{nfl|college-football|nba|college-basketball|wnba|mlb|nhl}
//   (/{league}/odds 301-redirects here). The page embeds <script id="__NUXT_DATA__" type="application/json">,
//   which is plain JSON in Nuxt's "devalue" format: a flat array where objects/arrays hold integer indexes
//   into that array (wrappers like ["Reactive", i] / ["ShallowReactive", i]). We resolve it without eval.
//   Each upcoming game is a "six-pack" module model:
//     { eventTime, eventStatus, odds:{ columnHeaders:["SPREAD"|"PUCK LINE"|"RUN LINE","TO WIN","TOTAL"],
//       rows:[{ text:"NE", fullText:"New England Patriots", values:[{odds:"+10.5",betSlip:{oddsDisplay:"-109"}},
//              {odds:"+465"}, {odds:"O 37",betSlip:{oddsDisplay:"-110"}}] }, ...] },
//       entityLink:{ contentUri:"football/nfl/events/11113", layout:{tokens:{homeUri,awayUri}} } }
// IMPORTANT: FOX shows ONE line per game with NO sportsbook attribution (the multi-book comparison on the
// page is a client-side third-party widget, not in the HTML). We therefore publish it under a single
// pseudo-book key FOX_BOOK. Soccer (/betting/soccer/games) has no six-pack modules in the HTML: unsupported.
import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { LEAGUES, inWindow } from "../leagues.js";
import { getPage } from "../webOdds.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

export const FOX_BOOK = "foxsports";
export const FOX_BOOK_TITLE = "FOX Sports line";

const FOX_SLUG: Partial<Record<LeagueKey, string>> = {
  nfl: "nfl",
  ncaaf: "college-football",
  nba: "nba",
  ncaab: "college-basketball",
  wnba: "wnba",
  mlb: "mlb",
  nhl: "nhl",
};

export const foxUrl = (league: LeagueKey) => `https://www.foxsports.com/betting/${FOX_SLUG[league]}`;

const WRAPPERS = new Set(["Reactive", "ShallowReactive", "Ref", "ShallowRef", "EmptyRef", "EmptyShallowRef"]);

/** Resolve Nuxt devalue payload (flat JSON array) into a plain object graph. Pure, no eval. */
export function resolveNuxtData(arr: unknown[]): (i: number) => any {
  const memo = new Map<number, any>();
  const r = (i: unknown): any => {
    if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= arr.length) return undefined;
    if (memo.has(i)) return memo.get(i);
    const v = arr[i];
    if (Array.isArray(v)) {
      if (typeof v[0] === "string" && WRAPPERS.has(v[0])) {
        const o = r(v[1]);
        memo.set(i, o);
        return o;
      }
      if (typeof v[0] === "string") {
        // other devalue types (Date, Set, Map, ...) - not needed here
        memo.set(i, undefined);
        return undefined;
      }
      const o: any[] = [];
      memo.set(i, o);
      for (const x of v) o.push(r(x));
      return o;
    }
    if (v && typeof v === "object") {
      const o: Record<string, any> = {};
      memo.set(i, o);
      for (const [k, x] of Object.entries(v)) o[k] = r(x);
      return o;
    }
    return v; // primitive
  };
  return r;
}

const num = (s: unknown): number | undefined => {
  if (typeof s !== "string") return undefined;
  const t = s.trim();
  if (/^(even|ev)$/i.test(t)) return 100;
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};
const american = (s: unknown) => {
  const n = num(s);
  return n != null && Number.isInteger(n) && Math.abs(n) >= 100 ? n : undefined;
};

/** Parse a FOX Sports betting page (HTML) into GameOdds for `league`. Pure; exported for testing. */
export function parseFoxBetting(html: string, league: LeagueKey, wanted: MarketKey[]): GameOdds[] {
  const m = /<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error("FOX Sports page has no __NUXT_DATA__");
  const arr = JSON.parse(m[1]);
  if (!Array.isArray(arr)) throw new Error("FOX Sports __NUXT_DATA__ is not an array");
  const r = resolveNuxtData(arr);
  const info = LEAGUES[league];
  const out = new Map<string, GameOdds>();
  for (let i = 0; i < arr.length; i++) {
    const raw = arr[i] as any;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("odds" in raw && "eventTime" in raw && "entityLink" in raw))
      continue;
    const g = r(i);
    const evUri: string | undefined = g?.entityLink?.contentUri;
    const tokens = g?.entityLink?.layout?.tokens ?? {};
    const rows: any[] = g?.odds?.rows;
    const headers: string[] = (g?.odds?.columnHeaders ?? []).map((h: unknown) => String(h).toUpperCase());
    if (!evUri || !Array.isArray(rows) || rows.length !== 2 || !g.eventTime) continue;
    if (g.eventStatus != null && Number(g.eventStatus) !== 2) continue; // 2 = pre-game (live/final differ)
    const commence = new Date(g.eventTime).toISOString();
    // which row is home: match row's betEntityUri ("team:<uri>") against layout.tokens.homeUri
    const rowUri = (row: any): string | undefined => {
      for (const v of row?.values ?? []) {
        const u = v?.betSlip?.trackingData?.betEntityUri;
        if (typeof u === "string") return u.replace(/^team:/, "");
      }
      return undefined;
    };
    let hi = 1; // FOX lists away first, home second
    const u0 = rowUri(rows[0]);
    const u1 = rowUri(rows[1]);
    if (tokens.homeUri && u0 === tokens.homeUri) hi = 0;
    else if (tokens.homeUri && u1 !== tokens.homeUri && u0 !== tokens.homeUri) continue; // cannot orient
    const H = rows[hi];
    const A = rows[1 - hi];
    const home = typeof H?.fullText === "string" ? H.fullText.trim() : "";
    const away = typeof A?.fullText === "string" ? A.fullText.trim() : "";
    if (!home || !away) continue;
    const col = (name: RegExp) => headers.findIndex((h) => name.test(h));
    const cell = (row: any, c: number) => (c >= 0 ? row?.values?.[c] : undefined);
    const markets: BookMarket[] = [];
    const add = (key: MarketKey, outcomes: BookOutcome[]) =>
      markets.push({ book: FOX_BOOK, bookTitle: FOX_BOOK_TITLE, key, outcomes });
    if (wanted.includes("h2h") && info.sport !== "soccer") {
      const c = col(/^TO WIN$|MONEY/);
      const h = american(cell(H, c)?.odds);
      const a = american(cell(A, c)?.odds);
      if (h != null && a != null) add("h2h", [{ name: home, price: h }, { name: away, price: a }]);
    }
    if (wanted.includes("spreads")) {
      const c = col(/SPREAD|PUCK LINE|RUN LINE/);
      const hc = cell(H, c);
      const ac = cell(A, c);
      const hp = num(hc?.odds);
      const ap = num(ac?.odds);
      const ho = american(hc?.betSlip?.oddsDisplay);
      const ao = american(ac?.betSlip?.oddsDisplay);
      if (hp != null && ap != null && ho != null && ao != null && Math.abs(hp + ap) < 1e-9)
        add("spreads", [{ name: home, price: ho, point: hp }, { name: away, price: ao, point: ap }]);
    }
    if (wanted.includes("totals")) {
      const c = col(/^TOTAL/);
      const side = (x: any) => {
        const mm = /^\s*([OU])\s*(\d+(?:\.\d+)?)\s*$/i.exec(String(x?.odds ?? ""));
        return mm ? { ou: mm[1].toUpperCase(), pt: Number(mm[2]), price: american(x?.betSlip?.oddsDisplay) } : undefined;
      };
      const s1 = side(cell(A, c));
      const s2 = side(cell(H, c));
      if (s1 && s2 && s1.ou !== s2.ou && s1.pt === s2.pt && s1.pt > 0 && s1.price != null && s2.price != null) {
        const [o, u] = s1.ou === "O" ? [s1, s2] : [s2, s1];
        add("totals", [{ name: "Over", price: o.price!, point: o.pt }, { name: "Under", price: u.price!, point: u.pt }]);
      }
    }
    const id = `fox-${evUri.replace(/[^a-z0-9]+/gi, "-")}`;
    if (!out.has(id)) out.set(id, { id, league, sport: info.sport, commence, home, away, markets });
  }
  return [...out.values()];
}

export const foxSite: WebOddsSite = {
  name: "FOX Sports",
  leagues: Object.keys(FOX_SLUG) as LeagueKey[],
  async fetchLeague(league: LeagueKey, wanted: MarketKey[], ctx: SiteCtx): Promise<GameOdds[]> {
    if (!FOX_SLUG[league]) return [];
    await ctx.polite();
    const { text } = await getPage(foxUrl(league), ctx.signal);
    const games = parseFoxBetting(text, league, wanted).filter(
      (g) => g.markets.length && inWindow(g.commence, ctx.now, ctx.hoursAhead),
    );
    ctx.log(`[web] ${league}: FOX Sports ${games.length} upcoming game(s) (single unattributed line)`);
    return games;
  },
};
