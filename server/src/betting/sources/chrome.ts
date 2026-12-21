// "Chrome" odds source: Claude in Chrome browser agents read sportsbook pages
// in the user's own Chrome (via Claude Code `--chrome`, on the Claude.ai
// subscription), so no API keys are needed.
//
// Per league, two agents run in parallel:
//   - fanduel:  reads FanDuel's league page (the book we bet at)
//   - compare:  reads a public odds-comparison page listing many books
//               (gives the multi-book consensus the quant engine needs)
// Results are merged onto ESPN's game list (canonical team names, DraftKings).
//
// Browser agents are strictly read-only: clicking, typing, JS and uploads are
// hard-blocked at the tool level, not just by prompt.
import { runClaudeCode } from "../../agents/claudeCode.js";
import type { BookMarket, GameOdds, LeagueKey } from "../types.js";
import { LEAGUES } from "./leagues.js";

const CHROME = "mcp__claude-in-chrome__";
export const CHROME_READ_TOOLS = [
  "tabs_context_mcp",
  "tabs_create_mcp",
  "tabs_close_mcp",
  "navigate",
  "get_page_text",
  "read_page",
  "find",
].map((t) => CHROME + t);
export const CHROME_BLOCKED_TOOLS = [
  "computer",
  "form_input",
  "javascript_tool",
  "file_upload",
  "upload_image",
  "browser_batch",
  "gif_creator",
].map((t) => CHROME + t);

const FANDUEL_PATH: Record<LeagueKey, string> = {
  nfl: "navigation/nfl",
  ncaaf: "navigation/ncaaf",
  nba: "navigation/nba",
  ncaab: "navigation/ncaab",
  wnba: "navigation/wnba",
  mlb: "navigation/mlb",
  nhl: "navigation/nhl",
  epl: "navigation/epl",
  laliga: "navigation/la-liga",
  bundesliga: "navigation/bundesliga",
  seriea: "navigation/serie-a",
  ligue1: "navigation/ligue-1",
  mls: "navigation/mls",
  ucl: "navigation/champions-league",
};

const LEAGUE_NAME: Record<LeagueKey, string> = {
  nfl: "NFL", ncaaf: "College Football (NCAAF)", nba: "NBA", ncaab: "Men's College Basketball (NCAAB)", wnba: "WNBA",
  mlb: "MLB", nhl: "NHL", epl: "English Premier League", laliga: "La Liga", bundesliga: "Bundesliga", seriea: "Serie A",
  ligue1: "Ligue 1", mls: "MLS", ucl: "UEFA Champions League",
};

function compareUrls(l: LeagueKey): string[] {
  const an: Partial<Record<LeagueKey, string>> = {
    nfl: "nfl", ncaaf: "ncaaf", nba: "nba", ncaab: "ncaab", wnba: "wnba", mlb: "mlb", nhl: "nhl",
  };
  const vi: Partial<Record<LeagueKey, string>> = {
    nfl: "nfl", ncaaf: "college-football", nba: "nba", ncaab: "college-basketball", wnba: "wnba", mlb: "mlb", nhl: "nhl",
  };
  const urls: string[] = [];
  if (vi[l]) urls.push(`https://www.vegasinsider.com/${vi[l]}/odds/las-vegas/`);
  if (an[l]) urls.push(`https://www.actionnetwork.com/${an[l]}/odds`);
  if (LEAGUES[l].sport === "soccer") urls.push("https://www.actionnetwork.com/soccer/odds", "https://www.oddschecker.com/football");
  return urls;
}

export interface ChromeTask {
  id: string; // worker id, e.g. "chrome-fanduel-nfl"
  label: string;
  kind: "fanduel" | "compare";
  league: LeagueKey;
}

export function chromeTasks(leagues: LeagueKey[]): ChromeTask[] {
  return leagues.flatMap((l) => [
    { id: `chrome-fanduel-${l}`, label: `FanDuel · ${l.toUpperCase()}`, kind: "fanduel" as const, league: l },
    { id: `chrome-compare-${l}`, label: `Odds comparison · ${l.toUpperCase()}`, kind: "compare" as const, league: l },
  ]);
}

// Flat, nullable fields keep the schema simple and robust for extraction.
const num = { type: ["number", "null"] };
const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "blocked", "no_odds", "error"] },
    message: { type: "string" },
    pageUrl: { type: "string" },
    games: {
      type: "array",
      items: {
        type: "object",
        properties: {
          away: { type: "string" },
          home: { type: "string" },
          start: { type: ["string", "null"], description: "ISO 8601 with timezone offset if known" },
          books: {
            type: "array",
            items: {
              type: "object",
              properties: {
                book: { type: "string" },
                ml_away: num,
                ml_home: num,
                ml_draw: num,
                spread_away_point: num,
                spread_away_price: num,
                spread_home_point: num,
                spread_home_price: num,
                total_point: num,
                over_price: num,
                under_price: num,
              },
              required: ["book"],
            },
          },
        },
        required: ["away", "home", "books"],
      },
    },
  },
  required: ["status", "games"],
};

const SYSTEM = `You extract sportsbook odds from web pages, for personal analysis, using the user's Chrome browser.

STRICTLY READ-ONLY: you may open tabs, navigate to URLs, and read page text/structure. Never try to click, place bets, open a bet slip, log in, or type into anything. If a page requires login, a location check, or shows a captcha, stop and report status "blocked" with what you saw.

Procedure:
1. Create a NEW tab for your work (don't disturb the user's tabs) and navigate to the URL you're given.
2. Read the page text. Odds pages are long; use get_page_text (and read_page/find if you need to map table columns to sportsbook names — logos often have alt text or aria labels).
3. If the page doesn't show what you need, you may navigate to other URLs on the SAME site (e.g. a moneyline or totals view whose link you found with read_page/find). Do not wander to other sites unless given as fallbacks.
4. Close the tab you created when done.

Extraction rules:
- American odds as numbers (e.g. -110, 145; "EVEN" = 100). Spread points are signed for that team (home -3.5 means home gives 3.5). total_point is the game total.
- Only report numbers you actually read on the page. Use null for anything not shown. Never estimate or invent.
- Use team names as displayed (full names preferred). "start" in ISO 8601 if the page shows a date/time (assume US Eastern if no timezone is shown, and convert to an offset like -05:00); null if not shown.
- Skip games already in progress or finished.`;

export interface ChromeOddsGame {
  away: string;
  home: string;
  start: string | null;
  books: {
    book: string;
    ml_away?: number | null;
    ml_home?: number | null;
    ml_draw?: number | null;
    spread_away_point?: number | null;
    spread_away_price?: number | null;
    spread_home_point?: number | null;
    spread_home_price?: number | null;
    total_point?: number | null;
    over_price?: number | null;
    under_price?: number | null;
  }[];
}

export interface ChromeTaskResult {
  task: ChromeTask;
  status: string;
  message?: string;
  pageUrl?: string;
  games: ChromeOddsGame[];
}

export async function runChromeTask(
  task: ChromeTask,
  opts: { model?: string; effort?: string; hoursAhead: number; signal: AbortSignal; log: (m: string) => void },
): Promise<ChromeTaskResult & { usage: { inputTokens: number; outputTokens: number; webSearches: number } }> {
  const league = LEAGUE_NAME[task.league];
  const window = `games starting within the next ${opts.hoursAhead} hours (today is ${new Date().toISOString().slice(0, 10)})`;
  const prompt =
    task.kind === "fanduel"
      ? `Read FanDuel Sportsbook odds for ${league}: ${window}.
URL: https://sportsbook.fanduel.com/${FANDUEL_PATH[task.league]}
If that URL isn't the ${league} odds page, navigate from https://sportsbook.fanduel.com/ to the right league page using links you can read.
For every game report one entry in "books" with book "FanDuel": moneyline (ml_away/ml_home, ml_draw for soccer 3-way), spread (points + prices for both teams) and total (point + over/under prices).`
      : `Read an odds-comparison page for ${league} that lists many sportsbooks side by side: ${window}.
Try these URLs in order until one works: ${compareUrls(task.league).join(" , ")}
For every game report one entry in "books" PER SPORTSBOOK shown (e.g. FanDuel, DraftKings, BetMGM, Caesars, BetRivers, ESPN BET, Fanatics, bet365, Pinnacle…), with whichever of moneyline / spread / total that page shows for that book. If the page only shows spreads by default and a moneyline/totals view exists at another URL on the same site, read that too. Ignore "consensus"/"open"/"best odds" columns — only real sportsbooks.`;

  const r = await runClaudeCode({
    systemPrompt: SYSTEM,
    prompt,
    model: opts.model || "claude-sonnet-5-5",
    effort: opts.effort || "low",
    tools: [],
    chrome: true,
    allowedTools: CHROME_READ_TOOLS,
    disallowedTools: CHROME_BLOCKED_TOOLS,
    jsonSchema: OUTPUT_SCHEMA,
    signal: opts.signal,
    log: opts.log,
  });
  const out = (r.structured ?? {}) as Partial<ChromeTaskResult>;
  return {
    task,
    status: out.status ?? (r.structured ? "ok" : "error"),
    message: out.message ?? (r.structured ? undefined : r.text.slice(0, 300)),
    pageUrl: out.pageUrl,
    games: Array.isArray(out.games) ? out.games : [],
    usage: r.usage,
  };
}

// ---------- merging browser results into GameOdds ----------

const STOP = new Set(["fc", "cf", "sc", "afc", "the", "de", "club", "state", "st", "university"]);
const tokens = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));

/** 0..3 similarity between two team names (nickname match is strongest). */
export function teamScore(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  if (ta.join(" ") === tb.join(" ")) return 3;
  let s = 0;
  if (ta[ta.length - 1] === tb[tb.length - 1]) s += 2;
  const setB = new Set(tb);
  if (ta.some((t) => setB.has(t))) s += 1;
  else if (ta.some((t) => tb.some((u) => t.length >= 3 && u.length >= 3 && (t.startsWith(u) || u.startsWith(t))))) s += 1;
  return Math.min(s, 3);
}

export function normBook(name: string): string {
  const k = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (k.startsWith("fanduel")) return "fanduel";
  if (k.startsWith("draftkings")) return "draftkings";
  if (k.includes("mgm")) return "betmgm";
  if (k.startsWith("caesars") || k.startsWith("williamhill")) return "caesars";
  if (k.startsWith("espnbet") || k === "espn") return "espnbet";
  if (k.startsWith("betrivers")) return "betrivers";
  if (k.startsWith("fanatics")) return "fanatics";
  if (k.startsWith("bet365")) return "bet365";
  if (k.startsWith("hardrock")) return "hardrockbet";
  if (k.startsWith("pinnacle")) return "pinnacle";
  if (k.startsWith("circa")) return "circa";
  if (k.startsWith("betonline")) return "betonlineag";
  return k;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x !== 0;
const validPrice = (x: unknown): x is number => isNum(x) && (x >= 100 || x <= -100);

function marketsFor(g: ChromeOddsGame["books"][number], home: string, away: string, soccer: boolean, at: string): BookMarket[] {
  const book = normBook(g.book);
  const out: BookMarket[] = [];
  if (validPrice(g.ml_home) && validPrice(g.ml_away) && (!soccer || validPrice(g.ml_draw))) {
    const outcomes = [
      { name: home, price: g.ml_home },
      { name: away, price: g.ml_away },
    ];
    if (soccer && validPrice(g.ml_draw)) outcomes.push({ name: "Draw", price: g.ml_draw });
    out.push({ book, bookTitle: g.book, key: "h2h", outcomes, lastUpdate: at });
  }
  if (validPrice(g.spread_home_price) && validPrice(g.spread_away_price) && typeof g.spread_home_point === "number") {
    const hp = g.spread_home_point;
    const ap = typeof g.spread_away_point === "number" ? g.spread_away_point : -hp;
    if (Math.abs(hp + ap) < 0.01) {
      out.push({
        book,
        bookTitle: g.book,
        key: "spreads",
        outcomes: [
          { name: home, price: g.spread_home_price, point: hp },
          { name: away, price: g.spread_away_price, point: ap },
        ],
        lastUpdate: at,
      });
    }
  }
  if (isNum(g.total_point) && validPrice(g.over_price) && validPrice(g.under_price)) {
    out.push({
      book,
      bookTitle: g.book,
      key: "totals",
      outcomes: [
        { name: "Over", price: g.over_price, point: g.total_point },
        { name: "Under", price: g.under_price, point: g.total_point },
      ],
      lastUpdate: at,
    });
  }
  return out;
}

/**
 * Merge browser results onto a base game list (ESPN). Games are matched by
 * team-name similarity (+ start time within 36h when both known); outcome
 * names are rewritten to the base game's canonical names. Unmatched browser
 * games become new GameOdds. Duplicate (book, market) pairs keep the first
 * seen — FanDuel-direct results are merged before comparison sites.
 */
export function mergeChromeResults(base: GameOdds[], results: ChromeTaskResult[], warnings: string[]): GameOdds[] {
  const games = base.map((g) => ({ ...g, markets: [...g.markets] }));
  const ordered = [...results].sort((a, b) => (a.task.kind === "fanduel" ? -1 : 0) - (b.task.kind === "fanduel" ? -1 : 0));
  const at = new Date().toISOString();
  let created = 0;
  for (const res of ordered) {
    const info = LEAGUES[res.task.league];
    const soccer = info.sport === "soccer";
    for (const cg of res.games) {
      if (!cg?.home || !cg?.away) continue;
      const t = cg.start ? Date.parse(cg.start) : NaN;
      let best: { g: GameOdds; s: number; swapped: boolean } | null = null;
      for (const g of games) {
        if (g.league !== res.task.league) continue;
        if (Number.isFinite(t) && Math.abs(Date.parse(g.commence) - t) > 36 * 3600_000) continue;
        const straight = Math.min(teamScore(cg.home, g.home), teamScore(cg.away, g.away));
        const swapped = Math.min(teamScore(cg.home, g.away), teamScore(cg.away, g.home));
        const s = Math.max(straight, swapped);
        if (s >= 2 && (!best || s > best.s)) best = { g, s, swapped: swapped > straight };
      }
      let target: GameOdds;
      if (best) {
        target = best.g;
        if (best.swapped) warnings.push(`${res.task.label}: home/away looked swapped for ${cg.away} @ ${cg.home}; matched to ${target.away} @ ${target.home}`);
      } else {
        if (!Number.isFinite(t)) continue; // can't place an unmatched game in time without a start
        target = {
          id: `chrome-${res.task.league}-${tokens(cg.away).join("-")}-${tokens(cg.home).join("-")}-${new Date(t).toISOString().slice(0, 10)}`,
          league: res.task.league,
          sport: info.sport,
          commence: new Date(t).toISOString(),
          home: cg.home,
          away: cg.away,
          markets: [],
        };
        games.push(target);
        created++;
      }
      // The browser's "home" prices belong to whichever canonical team it matched.
      const browserHome = best?.swapped ? target.away : target.home;
      const browserAway = best?.swapped ? target.home : target.away;
      for (const b of cg.books ?? []) {
        if (!b?.book) continue;
        for (const m of marketsFor(b, browserHome, browserAway, soccer, at)) {
          if (!target.markets.some((x) => x.book === m.book && x.key === m.key)) target.markets.push(m);
        }
      }
    }
  }
  if (created) warnings.push(`${created} game(s) found only by browser agents (not in ESPN's list).`);
  return games;
}
