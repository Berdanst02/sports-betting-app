// "Chrome" odds source: Claude in Chrome browser agents read sportsbook pages
// in the user's own Chrome (via Claude Code `--chrome`, on the Claude.ai
// subscription), so no API keys are needed.
//
// One agent per league that has games ("compare"): it reads a public
// odds-comparison page listing many books (FanDuel included), which gives the
// multi-book consensus the quant engine needs. Results are merged onto the base
// game list (ESPN in "chrome" mode; the free odds pages in "web-chrome" mode,
// where browser reads only fill books/markets on games already listed).
//
// No agent opens a sportsbook directly: the Claude in Chrome extension blocks
// sportsbook sites ("Claude cannot access this site") and asks not to work
// around it, so we don't. Any site the extension blocks is skipped for the rest
// of the job (see blockedHosts()).
//
// Browser agents are strictly read-only: clicking, typing, JS and uploads are
// hard-blocked at the tool level, not just by prompt.
import { runClaudeCode } from "../../agents/claudeCode.js";
import type { BookMarket, GameOdds, LeagueKey } from "../types.js";
import { LEAGUES } from "./leagues.js";
import { sameTeam, teamWords } from "./webOdds.js";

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

const LEAGUE_NAME: Record<LeagueKey, string> = {
  nfl: "NFL", ncaaf: "College Football (NCAAF)", nba: "NBA", ncaab: "Men's College Basketball (NCAAB)", wnba: "WNBA",
  mlb: "MLB", nhl: "NHL", epl: "English Premier League", laliga: "La Liga", bundesliga: "Bundesliga", seriea: "Serie A",
  ligue1: "Ligue 1", mls: "MLS", ucl: "UEFA Champions League",
};

/** "https://www.vegasinsider.com/x" -> "vegasinsider.com" */
export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return url.toLowerCase().replace(/^www\./, "");
  }
};
const hostBlocked = (host: string, blocked: Iterable<string>) => [...blocked].some((b) => host === b || host.endsWith(`.${b}`) || b.endsWith(`.${host}`));

/** Odds-comparison pages to try for a league, minus any host the extension blocked earlier in this job. */
export function compareUrls(l: LeagueKey, blocked: Iterable<string> = []): string[] {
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
  const skip = [...blocked];
  return urls.filter((u) => !hostBlocked(hostOf(u), skip));
}

export interface ChromeTask {
  id: string; // worker id, e.g. "chrome-compare-nfl"
  label: string;
  /** "fanduel" (direct sportsbook read) is never scheduled any more: the extension blocks sportsbook sites. Kept so
   *  older saved jobs / merge logic still type-check. */
  kind: "fanduel" | "compare";
  league: LeagueKey;
}

/** One odds-comparison agent per league. (No sportsbook-direct agents: the Chrome extension blocks those sites.) */
export function chromeTasks(leagues: LeagueKey[]): ChromeTask[] {
  return leagues.map((l) => ({ id: `chrome-compare-${l}`, label: `Odds comparison · ${l.toUpperCase()}`, kind: "compare" as const, league: l }));
}

const BLOCK_RE = /(cannot|can't|can not|isn't allowed to|not allowed to) access this site/i;
const HOST_RE = /\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|net|org|io|ca|us|uk|eu|bet|co\.uk))\b/gi;

/**
 * Hosts the Claude in Chrome extension refused to open ("Claude cannot access this site"), from the agent's
 * `blockedSites` field or, failing that, hostnames in the sentences of its message that quote the block.
 * These are a hard stop: the orchestrator never sends another agent to them in the same job.
 */
export function blockedHosts(r: { message?: string; blockedSites?: string[] }): string[] {
  const out = new Set<string>();
  for (const s of r.blockedSites ?? []) if (typeof s === "string" && s.trim()) out.add(hostOf(/^https?:/i.test(s) ? s : `https://${s.trim()}`));
  const msg = r.message ?? "";
  if (!out.size && BLOCK_RE.test(msg)) {
    const sentences = msg.split(/(?<=[.!?]["')]?)\s+(?=[A-Z])/);
    sentences.forEach((sen, i) => {
      if (!BLOCK_RE.test(sen)) return;
      // the host is usually in the same sentence; else the one before ("…wouldn't open x.com. It returned …")
      let hits = [...sen.matchAll(HOST_RE)];
      if (!hits.length && i > 0) hits = [...sentences[i - 1].matchAll(HOST_RE)];
      for (const m of hits) out.add(hostOf(`https://${m[1]}`));
    });
  }
  return [...out].filter(Boolean);
}

// Flat, nullable fields keep the schema simple and robust for extraction.
const num = { type: ["number", "null"] };
const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "blocked", "no_odds", "error"] },
    message: { type: "string" },
    pageUrl: { type: "string" },
    blocked_sites: {
      type: "array",
      items: { type: "string" },
      description: 'Hostnames the browser extension refused to open ("Claude cannot access this site"), e.g. "example.com". Empty if none.',
    },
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
- Skip games already in progress or finished, and games that start after the cutoff you're given.

Site blocks: never open a sportsbook's own site (FanDuel, DraftKings, BetMGM, Caesars, etc.); the extension blocks them. Use only the comparison pages you're given. If the extension says "Claude cannot access this site" for any URL, don't retry it or reach that site another way (no mirrors, caches, alternate domains or search results): move on to the next URL you were given, and list the blocked hostname in "blocked_sites".`;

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
  /** Hosts the extension refused to open (hard skip for the rest of the job). */
  blockedSites?: string[];
  games: ChromeOddsGame[];
}

export async function runChromeTask(
  task: ChromeTask,
  opts: {
    model?: string;
    effort?: string;
    hoursAhead: number;
    signal: AbortSignal;
    log: (m: string) => void;
    /** Hosts blocked earlier in this job: never sent to the agent. */
    blocked?: Iterable<string>;
    /** Games already on the slate ("Away @ Home, start"): the agent only needs to read these. */
    slate?: string[];
  },
): Promise<ChromeTaskResult & { usage: { inputTokens: number; outputTokens: number; webSearches: number } }> {
  const none = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
  // Sportsbook-direct reads are blocked by the extension; never start one (0 tokens).
  if (task.kind !== "compare") return { task, status: "blocked", message: "Sportsbook sites are blocked by the Claude in Chrome extension; not opened.", games: [], usage: none };
  const urls = compareUrls(task.league, opts.blocked ?? []);
  if (!urls.length) return { task, status: "blocked", message: "Every odds-comparison site for this league was blocked by the Chrome extension earlier in this job; not retried.", games: [], usage: none };
  const league = LEAGUE_NAME[task.league];
  const now = new Date();
  const cutoff = new Date(now.getTime() + opts.hoursAhead * 3600_000);
  const window = `games starting between now (${now.toISOString()}) and ${cutoff.toISOString()} (the next ${opts.hoursAhead} hours); skip later games`;
  const slate = (opts.slate ?? []).slice(0, 60);
  const prompt = `Read an odds-comparison page for ${league} that lists many sportsbooks side by side: ${window}.
Try these URLs in order until one works: ${urls.join(" , ")}
Do not open any sportsbook's own site; only these comparison pages (and other pages on the same sites).
For every game report one entry in "books" PER SPORTSBOOK shown (e.g. FanDuel, DraftKings, BetMGM, Caesars, BetRivers, ESPN BET, Fanatics, bet365, Pinnacle…), with whichever of moneyline / spread / total that page shows for that book. If the page only shows spreads by default and a moneyline/totals view exists at another URL on the same site, read that too. Ignore "consensus"/"open"/"best odds" columns — only real sportsbooks.${
    slate.length
      ? `\nOnly these games matter (they're already on our slate; skip any other game): \n${slate.map((g) => `- ${g}`).join("\n")}`
      : ""
  }`;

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
  const out = (r.structured ?? {}) as Partial<ChromeTaskResult> & { blocked_sites?: unknown };
  const message = out.message ?? (r.structured ? undefined : r.text.slice(0, 300));
  const listed = Array.isArray(out.blocked_sites) ? out.blocked_sites.filter((x): x is string => typeof x === "string") : [];
  return {
    task,
    status: out.status ?? (r.structured ? "ok" : "error"),
    message,
    pageUrl: out.pageUrl,
    blockedSites: blockedHosts({ message, blockedSites: listed }),
    games: Array.isArray(out.games) ? out.games : [],
    usage: r.usage,
  };
}

// ---------- merging browser results into GameOdds ----------

// "state" is NOT a stop word: "Michigan" and "Michigan State" are different schools.
const STOP = new Set(["fc", "cf", "sc", "afc", "the", "de", "club", "university", "of"]);
const tokens = (s: string) => teamWords(s).filter((t) => !STOP.has(t));

/**
 * 0..3 similarity between two team names. 3 = same team ("Lakers" / "Los Angeles Lakers", "Mich St Spartans" /
 * "Michigan State Spartans"); 2 = same nickname but a different-looking place ("NY Rangers" / "New York Rangers"),
 * which is only trusted when `strict` is off (pro leagues: nicknames are unique per league). College and soccer
 * share nicknames ("Arizona Wildcats" / "Kentucky Wildcats", "Manchester United" / "Newcastle United"), so `strict`
 * scores those 1 (no match).
 */
export function teamScore(a: string, b: string, strict = false): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  if (ta.join(" ") === tb.join(" ") || sameTeam(a, b)) return 3;
  const pre = (t: string, u: string) => t.length >= 2 && u.length >= 2 && (t.startsWith(u) || u.startsWith(t));
  if (ta[ta.length - 1] === tb[tb.length - 1]) {
    const ra = ta.slice(0, -1);
    const rb = tb.slice(0, -1);
    const [s, l] = ra.length <= rb.length ? [ra, rb] : [rb, ra];
    // empty rest = one name is just the other's nickname, which sameTeam() already refused ("Kentucky" / "Western Kentucky")
    if (s.length && s.every((t) => l.some((u) => pre(t, u)))) return 3;
    if (!s.length) return 1;
    return strict ? 1 : 2;
  }
  return ta.some((t) => tb.some((u) => t === u || (t.length >= 3 && u.length >= 3 && pre(t, u)))) ? 1 : 0;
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

const impliedP = (p: number) => (p > 0 ? 100 / (p + 100) : -p / (-p + 100));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * True when a browser-read market is far from what the game's other books (2+ needed, `skip` = the market it
 * would replace) say: moneyline home chance > 15 points off the median, spread on the other side / far from
 * the median line, or a total far from the median total. Same idea as dropOutliers() for the web pages.
 */
function implausible(m: BookMarket, g: GameOdds, skip: number): boolean {
  const others = g.markets.filter((x, j) => j !== skip && x.key === m.key && x.book !== m.book);
  if (others.length < 2) return false;
  if (m.key === "h2h") {
    const homeP = (x: BookMarket) => {
      const i = x.outcomes.findIndex((o) => o.name === g.home);
      const sum = x.outcomes.reduce((a, o) => a + impliedP(o.price), 0);
      return i < 0 || !sum ? NaN : impliedP(x.outcomes[i].price) / sum;
    };
    const ps = others.map(homeP).filter(Number.isFinite);
    const p = homeP(m);
    return ps.length >= 2 && (!Number.isFinite(p) || Math.abs(p - median(ps)) > 0.15);
  }
  if (m.key === "spreads") {
    const homePt = (x: BookMarket) => x.outcomes.find((o) => o.name === g.home)?.point;
    const pts = others.map(homePt).filter((x): x is number => typeof x === "number");
    const p = homePt(m);
    if (pts.length < 2 || p == null) return pts.length >= 2;
    const med = median(pts);
    const flipped = Math.abs(med) >= 1 && Math.abs(p) >= 1 && Math.sign(med) !== Math.sign(p);
    return flipped || Math.abs(p - med) > Math.max(3, Math.abs(med) * 0.5);
  }
  const tots = others.map((x) => x.outcomes[0]?.point).filter((x): x is number => typeof x === "number");
  const p = m.outcomes[0]?.point;
  if (tots.length < 2 || p == null) return false;
  const med = median(tots);
  return Math.abs(p - med) > Math.max(2, med * 0.06);
}

/**
 * Merge browser results onto a base game list (ESPN). Games are matched by
 * team-name similarity (+ start time within 36h when both known); outcome
 * names are rewritten to the base game's canonical names. Unmatched browser
 * games become new GameOdds, unless `allowNewGames` is false (web-chrome mode:
 * the odds pages own the slate; browser reads only fill books/markets). Duplicate (book, market) pairs keep the first
 * seen — FanDuel-direct results are merged before comparison sites — except
 * with `directWins`, where a FanDuel market read directly from FanDuel replaces
 * the base's FanDuel market (comparison results never replace anything).
 * Browser reads far from every other book's line are dropped (implausible()).
 */
export function mergeChromeResults(
  base: GameOdds[],
  results: ChromeTaskResult[],
  warnings: string[],
  opts: { directWins?: boolean; baseName?: string; allowNewGames?: boolean } = {},
): GameOdds[] {
  const allowNew = opts.allowNewGames ?? true;
  const games = base.map((g) => ({ ...g, markets: [...g.markets] }));
  const ordered = [...results].sort((a, b) => (a.task.kind === "fanduel" ? -1 : 0) - (b.task.kind === "fanduel" ? -1 : 0));
  const at = new Date().toISOString();
  let created = 0;
  let replaced = 0;
  let rejected = 0;
  let unlisted = 0;
  for (const res of ordered) {
    const wins = opts.directWins && res.task.kind === "fanduel";
    const info = LEAGUES[res.task.league];
    const soccer = info.sport === "soccer";
    // college + soccer share nicknames across teams: a nickname-only match is not enough there
    const strict = soccer || res.task.league === "ncaab" || res.task.league === "ncaaf";
    for (const cg of res.games) {
      if (!cg?.home || !cg?.away) continue;
      const t = cg.start ? Date.parse(cg.start) : NaN;
      let best: { g: GameOdds; s: number; dt: number; swapped: boolean } | null = null;
      for (const g of games) {
        if (g.league !== res.task.league) continue;
        const dt = Number.isFinite(t) ? Math.abs(Date.parse(g.commence) - t) : 0;
        if (dt > 36 * 3600_000) continue;
        const straight = Math.min(teamScore(cg.home, g.home, strict), teamScore(cg.away, g.away, strict));
        const swapped = Math.min(teamScore(cg.home, g.away, strict), teamScore(cg.away, g.home, strict));
        const s = Math.max(straight, swapped);
        // best score wins; equal scores -> the closer start time
        if (s >= 2 && (!best || s > best.s || (s === best.s && dt < best.dt))) best = { g, s, dt, swapped: swapped > straight };
      }
      let target: GameOdds;
      if (best) {
        target = best.g;
        if (best.swapped) warnings.push(`${res.task.label}: home/away looked swapped for ${cg.away} @ ${cg.home}; matched to ${target.away} @ ${target.home}`);
      } else {
        if (!allowNew) {
          unlisted++;
          continue;
        }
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
          const i = target.markets.findIndex((x) => x.book === m.book && x.key === m.key);
          if (i >= 0 && !(wins && m.book === "fanduel")) continue; // only a direct FanDuel read replaces a price
          // a browser read far from every other book is a misread or a wrong game match: keep it out
          if (implausible(m, target, i)) {
            rejected++;
            continue;
          }
          if (i < 0) target.markets.push(m);
          else {
            target.markets[i] = m;
            replaced++;
          }
        }
      }
    }
  }
  if (rejected) warnings.push(`${rejected} browser-read market(s) ignored: far from every other book's line (misread or wrong game match).`);
  if (replaced) warnings.push(`${replaced} FanDuel market(s) updated with prices read directly from FanDuel.`);
  if (unlisted) warnings.push(`${unlisted} browser-read game(s) not on ${opts.baseName ?? "ESPN"}'s slate ignored (browser reads only fill books/markets for listed games).`);
  if (created) warnings.push(`${created} game(s) found only by browser agents (not in ${opts.baseName ?? "ESPN"}'s list).`);
  return games;
}
