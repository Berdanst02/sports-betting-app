// Site fetchability probe.
//
// Run from server/:  npx tsx src/agents/sites/probe.ts [--only=espn.com,nfl.com [--merge]] [--snippets]
// (--only alone prints results; add --merge to splice them into probe-results.json)
//
// For each site we request 1-2 representative CONTENT pages (team page, injury
// report, odds page, or a recent article discovered live from a hub page) with
// plain Node fetch + a browser-like User-Agent, twice a few seconds apart, and
// classify each response:
//   OK       200 and the HTML contains real readable text
//   JS_SHELL 200 but little/no server-rendered text (SPA shell, "enable JavaScript")
//   BLOCKED  403/429/challenge page (Cloudflare, Akamai, PerimeterX, DataDome, Imperva...)
//   PAYWALL  subscriber wall / truncated stub
//   ERROR    network error, timeout, 404/5xx, bad URL
// Results are written to probe-results.json next to this file.
//
// Caveat: Claude's web_fetch runs on Anthropic's servers (different IPs, UA,
// TLS fingerprint), so results can differ. Plain-HTTP results from a residential
// IP are, if anything, optimistic: a site that blocks us will almost certainly
// block a datacenter bot too.

import * as cheerio from "cheerio";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15_000;
const REPEAT_DELAY_MS = 4_000;
const CONCURRENCY = 6;
const OK_MIN_CHARS = 1000;

export type Status = "OK" | "JS_SHELL" | "BLOCKED" | "PAYWALL" | "ERROR";

interface Target {
  /** Static content URL. */
  url?: string;
  /** Or: fetch this hub page and pick the first link matching `pick`. */
  discover?: { from: string; pick: RegExp };
  label: string;
  /** Optional: text that must appear for the page to count as real content (catches boilerplate-only pages). */
  expect?: RegExp;
}

interface Site {
  domain: string;
  targets: Target[];
}

// A standings row: club name followed by numeric columns (nav links alone do not match).
const TABLE_ROW = /(Arsenal|Liverpool|Manchester City|Chelsea)\s*\d{1,2}\s*\d{1,2}/;
const d = (from: string, pick: RegExp, label = "recent article"): Target => ({ discover: { from, pick }, label });
const u = (url: string, label: string, expect?: RegExp): Target => ({ url, label, expect });

// Seasons as of Dec 2026: NFL 2026, NBA/NHL 2026-27 (ref sites call it 2027), MLB 2026 (complete).
export const SITES: Site[] = [
  { domain: "espn.com", targets: [u("https://www.espn.com/nfl/injuries", "NFL injuries", /Questionable|Injured Reserve|Out/), d("https://www.espn.com/nfl/", /\/nfl\/story\/_\/id\/\d+/)] },
  { domain: "cbssports.com", targets: [u("https://www.cbssports.com/nfl/injuries/", "NFL injuries", /Questionable|Doubtful|Out|Injured Reserve/), d("https://www.cbssports.com/nfl/", /\/nfl\/news\/[a-z0-9-]+\/?$/)] },
  { domain: "foxsports.com", targets: [u("https://www.foxsports.com/nfl/kansas-city-chiefs-team-injuries", "KC injuries", /Questionable|Out|Injured Reserve|IR/), d("https://www.foxsports.com/nfl", /\/stories\/nfl\/[a-z0-9-]+/)] },
  { domain: "nbcsports.com", targets: [u("https://www.nbcsports.com/fantasy/football/player-news", "player news"), d("https://www.nbcsports.com/nfl/profootballtalk", /\/nfl\/profootballtalk\/rumor-mill\/news\/[a-z0-9-]+/)] },
  { domain: "sports.yahoo.com", targets: [u("https://sports.yahoo.com/nfl/teams/kansas-city/injuries/", "KC injuries", /Injured Reserve|Questionable|Out/), d("https://sports.yahoo.com/nfl/", /\/(nfl\/)?articles?\/[a-z0-9-]+\.html/)] },
  { domain: "si.com", targets: [d("https://www.si.com/nfl", /si\.com\/nfl\/[a-z0-9-]{25,}|^\/nfl\/[a-z0-9-]{25,}/)] },
  { domain: "nytimes.com", targets: [d("https://www.nytimes.com/athletic/nfl/", /\/athletic\/\d{5,}\/\d{4}\/\d{2}\/\d{2}\//, "Athletic article")] },
  { domain: "theathletic.com", targets: [u("https://theathletic.com/nfl/", "NFL hub (redirects to nytimes)")] },
  { domain: "bleacherreport.com", targets: [d("https://bleacherreport.com/nfl", /\/articles\/\d+/)] },
  { domain: "usatoday.com", targets: [d("https://www.usatoday.com/sports/nfl/", /\/story\/sports\/nfl\//)] },
  { domain: "apnews.com", targets: [d("https://apnews.com/hub/nfl", /apnews\.com\/article\/[a-z0-9-]+/)] },
  { domain: "reuters.com", targets: [d("https://www.reuters.com/sports/", /\/sports\/[a-z-]+\/[a-z0-9-]+-\d{4}-\d{2}-\d{2}\/?$/)] },
  { domain: "nfl.com", targets: [u("https://www.nfl.com/injuries/", "injury report", /Questionable|Doubtful|Out/), d("https://www.nfl.com/news/", /^(https:\/\/www\.nfl\.com)?\/news\/[a-z0-9-]{20,}$/)] },
  { domain: "nba.com", targets: [u("https://www.nba.com/players/todays-lineups", "today's lineups", /Lakers|Celtics|Knicks|Warriors|Nuggets/), d("https://www.nba.com/news", /^(https:\/\/www\.nba\.com)?\/news\/[a-z0-9-]{15,}$/)] },
  { domain: "mlb.com", targets: [u("https://www.mlb.com/injury-report", "injury report", /IL|injured list/i), d("https://www.mlb.com/news", /^(https:\/\/www\.mlb\.com)?\/news\/[a-z0-9-]{15,}$/)] },
  { domain: "nhl.com", targets: [u("https://www.nhl.com/standings", "standings", /Maple Leafs|Bruins|Rangers|Oilers/), d("https://www.nhl.com/news", /^(https:\/\/www\.nhl\.com)?\/news\/[a-z0-9-]{15,}$/)] },
  { domain: "premierleague.com", targets: [u("https://www.premierleague.com/en/tables", "table", TABLE_ROW), d("https://www.premierleague.com/en/news", /\/en\/news\/\d+\/[a-z0-9-]+/)] },
  { domain: "bbc.com", targets: [u("https://www.bbc.com/sport/football/premier-league/table", "PL table", TABLE_ROW), d("https://www.bbc.com/sport/football", /\/sport\/football\/articles\/[a-z0-9]+$/)] },
  { domain: "skysports.com", targets: [u("https://www.skysports.com/premier-league-table", "PL table", TABLE_ROW), d("https://www.skysports.com/football/news", /\/football\/news\/\d+\/\d+\/[a-z0-9-]+/)] },
  { domain: "rotowire.com", targets: [u("https://www.rotowire.com/football/injury-report.php", "NFL injury report", /Questionable|Doubtful|Out|IR/), u("https://www.rotowire.com/basketball/nba-lineups.php", "NBA lineups")] },
  { domain: "fantasypros.com", targets: [u("https://www.fantasypros.com/nfl/stats/qb.php", "QB stats"), u("https://www.fantasypros.com/nfl/injury-news.php", "NFL injury news"), d("https://www.fantasypros.com/nfl/news/", /\/nfl\/news\/\d+\/[a-z0-9-]+\.php/, "player news item")] },
  { domain: "pro-football-reference.com", targets: [u("https://www.pro-football-reference.com/teams/kan/2026.htm", "KC 2026"), u("https://www.pro-football-reference.com/years/2026/", "2026 season")] },
  { domain: "basketball-reference.com", targets: [u("https://www.basketball-reference.com/teams/LAL/2027.html", "LAL 2026-27"), u("https://www.basketball-reference.com/leagues/NBA_2027.html", "NBA 2026-27")] },
  { domain: "baseball-reference.com", targets: [u("https://www.baseball-reference.com/teams/NYY/2026.shtml", "NYY 2026")] },
  { domain: "hockey-reference.com", targets: [u("https://www.hockey-reference.com/teams/TOR/2027.html", "TOR 2026-27")] },
  { domain: "fbref.com", targets: [u("https://fbref.com/en/comps/9/Premier-League-Stats", "PL stats")] },
  { domain: "teamrankings.com", targets: [u("https://www.teamrankings.com/nfl/stat/points-per-game", "NFL PPG"), u("https://www.teamrankings.com/nfl/trends/ats_trends/", "ATS trends")] },
  { domain: "covers.com", targets: [u("https://www.covers.com/sport/football/nfl/odds", "NFL odds"), d("https://www.covers.com/nfl", /covers\.com\/nfl\/[a-z0-9-]{20,}|^\/nfl\/[a-z0-9-]{20,}/)] },
  { domain: "actionnetwork.com", targets: [u("https://www.actionnetwork.com/nfl/odds", "NFL odds"), d("https://www.actionnetwork.com/nfl", /\/nfl\/[a-z0-9-]{25,}$/)] },
  { domain: "vegasinsider.com", targets: [u("https://www.vegasinsider.com/nfl/odds/las-vegas/", "NFL odds"), u("https://www.vegasinsider.com/nfl/matchups/", "NFL matchups")] },
  { domain: "oddsshark.com", targets: [u("https://www.oddsshark.com/nfl/odds", "NFL odds"), u("https://www.oddsshark.com/nfl/computer-picks", "computer picks")] },
  { domain: "sportsbookreview.com", targets: [u("https://www.sportsbookreview.com/betting-odds/nfl-football/", "NFL odds"), d("https://www.sportsbookreview.com/picks/nfl/", /\/picks\/nfl\/[a-z0-9-]{20,}/)] },
  { domain: "dknetwork.draftkings.com", targets: [d("https://dknetwork.draftkings.com/", /dknetwork\.draftkings\.com\/\d{4}\/\d{1,2}\/\d{1,2}\/|dknetwork\.draftkings\.com\/[a-z-]+\/[a-z0-9-]{25,}/, "DK Network article")] },
  { domain: "sportsbook.draftkings.com", targets: [u("https://sportsbook.draftkings.com/leagues/football/nfl", "NFL lines")] },
  { domain: "fanduel.com", targets: [d("https://www.fanduel.com/research", /\/research\/[a-z0-9-]{20,}/, "Research article")] },
  { domain: "spotrac.com", targets: [u("https://www.spotrac.com/nfl/kansas-city-chiefs/cap/", "KC cap")] },
  { domain: "overthecap.com", targets: [u("https://overthecap.com/salary-cap/kansas-city-chiefs", "KC cap")] },
  { domain: "wikipedia.org", targets: [u("https://en.wikipedia.org/wiki/2026_Kansas_City_Chiefs_season", "KC 2026 season"), u("https://en.wikipedia.org/wiki/2026_NFL_season", "2026 NFL season")] },
  { domain: "reddit.com", targets: [u("https://www.reddit.com/r/nfl/", "r/nfl"), u("https://old.reddit.com/r/nfl/", "old r/nfl")] },
  { domain: "x.com", targets: [u("https://x.com/AdamSchefter", "Schefter profile")] },
  { domain: "twitter.com", targets: [u("https://twitter.com/AdamSchefter", "Schefter profile")] },
  { domain: "chiefs.com", targets: [d("https://www.chiefs.com/news/", /\/news\/[a-z0-9-]{20,}/, "team news article")] },
  { domain: "nba.com/lakers", targets: [d("https://www.nba.com/lakers/news", /\/lakers\/news\/[a-z0-9-]{10,}/, "team news article")] },
  // Extras research agents commonly land on
  { domain: "pff.com", targets: [d("https://www.pff.com/news", /\/news\/[a-z0-9-]{20,}/)] },
  { domain: "statmuse.com", targets: [u("https://www.statmuse.com/nfl/ask/patrick-mahomes-stats-this-season", "answer page")] },
  { domain: "sportingnews.com", targets: [d("https://www.sportingnews.com/us/nfl", /\/us\/nfl\/news\/[a-z0-9-]+/)] },
  { domain: "thescore.com", targets: [d("https://www.thescore.com/nfl/news", /\/nfl\/news\/\d+/)] },
  { domain: "nypost.com", targets: [d("https://nypost.com/sports/", /nypost\.com\/\d{4}\/\d{2}\/\d{2}\/sports\//)] },
  { domain: "profootballnetwork.com", targets: [d("https://www.profootballnetwork.com/nfl/", /profootballnetwork\.com\/[a-z0-9-]{25,}\/?$/)] },
  { domain: "lineups.com", targets: [u("https://www.lineups.com/nfl/depth-charts/kansas-city-chiefs", "KC depth chart")] },
  { domain: "rotoballer.com", targets: [d("https://www.rotoballer.com/player-news?sport=nfl", /rotoballer\.com\/[a-z0-9-]{25,}\/\d+/)] },
  { domain: "dailyfaceoff.com", targets: [u("https://www.dailyfaceoff.com/starting-goalies", "starting goalies"), u("https://www.dailyfaceoff.com/teams/toronto-maple-leafs/line-combinations", "TOR lines")] },
  { domain: "fangraphs.com", targets: [u("https://www.fangraphs.com/players/aaron-judge/15640/stats", "Judge stats")] },
  { domain: "baseballsavant.mlb.com", targets: [u("https://baseballsavant.mlb.com/savant-player/aaron-judge-592450", "Judge savant")] },
  { domain: "naturalstattrick.com", targets: [u("https://www.naturalstattrick.com/teamtable.php", "team table")] },
  { domain: "oddschecker.com", targets: [u("https://www.oddschecker.com/us/football/nfl", "NFL odds")] },
  { domain: "transfermarkt.com", targets: [u("https://www.transfermarkt.com/premier-league/startseite/wettbewerb/GB1", "PL overview")] },
  { domain: "whoscored.com", targets: [u("https://www.whoscored.com/Regions/252/Tournaments/2/England-Premier-League", "PL")] },
  { domain: "sofascore.com", targets: [u("https://www.sofascore.com/tournament/football/england/premier-league/17", "PL")] },
  { domain: "flashscore.com", targets: [u("https://www.flashscore.com/football/england/premier-league/standings/", "PL standings", TABLE_ROW)] },
  { domain: "goal.com", targets: [d("https://www.goal.com/en-us/news", /\/en-us\/(news|lists)\/(?!subscribe)[a-z0-9-]+\/[a-z0-9]+/)] },
  { domain: "kenpom.com", targets: [u("https://kenpom.com/", "ratings")] },
  { domain: "barttorvik.com", targets: [u("https://barttorvik.com/trank.php", "T-Rank")] },
  { domain: "sports-reference.com", targets: [u("https://www.sports-reference.com/cbb/seasons/men/2027.html", "CBB 2026-27")] },
  { domain: "espn.com/bet", targets: [u("https://www.espn.com/nfl/lines", "NFL lines")] },
  { domain: "oddstrader.com", targets: [u("https://www.oddstrader.com/nfl/", "NFL odds")] },
  { domain: "pickswise.com", targets: [d("https://www.pickswise.com/nfl/picks/", /\/nfl\/picks\/[a-z0-9-]{15,}/, "pick article")] },
  { domain: "mlbtraderumors.com", targets: [d("https://www.mlbtraderumors.com/", /mlbtraderumors\.com\/\d{4}\/\d{2}\/[a-z0-9-]+\.html/)] },
  { domain: "hoopsrumors.com", targets: [d("https://www.hoopsrumors.com/", /hoopsrumors\.com\/\d{4}\/\d{2}\/[a-z0-9-]+\.html/)] },
].filter((s) => s.targets.length > 0);

// ---------------------------------------------------------------- fetching

interface Raw {
  httpStatus: number | null;
  finalUrl: string | null;
  html: string;
  headers: Record<string, string>;
  error?: string;
  ms: number;
}

async function get(url: string): Promise<Raw> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: ctrl.signal,
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    const html = await res.text();
    const headers: Record<string, string> = {};
    for (const k of ["server", "cf-ray", "x-cache", "x-datadome", "x-akamai-transformed", "x-amz-cf-id", "content-type", "x-px"]) {
      const v = res.headers.get(k);
      if (v) headers[k] = v.slice(0, 80);
    }
    return { httpStatus: res.status, finalUrl: res.url, html, headers, ms: Date.now() - t0 };
  } catch (e: any) {
    const msg = ctrl.signal.aborted ? `timeout ${TIMEOUT_MS}ms` : String(e?.cause?.code ?? e?.message ?? e);
    return { httpStatus: null, finalUrl: null, html: "", headers: {}, error: msg, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- analysis

const CHALLENGE = [
  /<title>\s*Just a moment/i,
  /cf-browser-verification|cf_chl_opt|cf-challenge|challenges\.cloudflare\.com\/turnstile/i,
  /Attention Required! \| Cloudflare/i,
  /px-captcha|Access to this page has been denied/i,
  /captcha-delivery\.com|geo\.captcha-delivery/i,
  /Pardon Our Interruption/i,
  /Incapsula incident|_Incapsula_Resource/i,
  /<title>\s*Access Denied\s*<\/title>/i,
  /errors\.edgesuite\.net/i,
  /Enable JavaScript and cookies to continue/i,
  /Request unsuccessful\. Incapsula/i,
  /verify you are (a )?human|are you a robot|unusual traffic/i,
  /blocked by network security|You've been blocked by network security/i,
  /unable to allow access to this page|Access Restricted/i,
  /Please enable JS and disable any ad blocker/i,
  /Verifying your browser/i,
];
const JS_HINT = [
  /You need to enable JavaScript to run this app/i,
  /please enable javascript/i,
  /javascript is (disabled|required)/i,
  /enable JavaScript to (view|continue|use)/i,
];
const PAYWALL = [
  /subscribe to (continue|read|unlock|keep reading)/i,
  /already a subscriber/i,
  /this (article|content) is (only )?(available )?(for|to) (subscribers|members)/i,
  /create a free account to (continue|read)/i,
  /unlock (this|full) (article|access)/i,
  /"isAccessibleForFree"\s*:\s*(false|"False")/i,
];

function extractText(html: string): { useful: number; body: number; snippet: string } {
  const $ = cheerio.load(html);
  $("script,style,noscript,svg,iframe,template,nav,header,footer,aside,form,button,select,[aria-hidden=true]").remove();
  const clean = (s: string) => s.replace(/\s+/g, " ").trim();
  const body = clean($("body").text());
  let best = "";
  for (const sel of ["article", "main", "[role=main]", "#content", "#main"]) {
    const t = clean($(sel).map((_, el) => $(el).text()).get().join(" "));
    if (t.length > best.length) best = t;
  }
  const useful = best.length >= 300 ? best : body;
  // snippet from the middle-ish of the content to skip leftover chrome
  const start = Math.min(Math.floor(useful.length * 0.15), Math.max(0, useful.length - 300));
  return { useful: useful.length, body: body.length, snippet: useful.slice(start, start + 260) };
}

interface Attempt {
  status: Status;
  httpStatus: number | null;
  finalUrl: string | null;
  usefulChars: number;
  bodyChars: number;
  reason: string;
  snippet: string;
  ms: number;
  headers: Record<string, string>;
}

function classify(raw: Raw, expect?: RegExp): Attempt {
  const base = { httpStatus: raw.httpStatus, finalUrl: raw.finalUrl, ms: raw.ms, headers: raw.headers };
  if (raw.error) return { ...base, status: "ERROR", usefulChars: 0, bodyChars: 0, reason: raw.error, snippet: "" };
  const html = raw.html;
  const { useful, body, snippet } = extractText(html);
  const hit = (list: RegExp[]) => list.find((r) => r.test(html));
  const challenge = hit(CHALLENGE);
  const paywall = hit(PAYWALL);
  const jsHint = hit(JS_HINT);
  const s = raw.httpStatus!;
  const a = (status: Status, reason: string): Attempt => ({ ...base, status, usefulChars: useful, bodyChars: body, reason, snippet });

  // 401/402 from bot-defense (DataDome etc.) is a block, not a real paywall
  if ((s === 401 || s === 402) && (challenge || raw.headers["x-datadome"])) return a("BLOCKED", `HTTP ${s} bot-defense${raw.headers["x-datadome"] ? " (DataDome)" : ""}`);
  if (s === 401 || s === 402) return a("PAYWALL", `HTTP ${s}`);
  // ESPN/CloudFront answer bots with an empty 202
  if (s === 202 && useful < OK_MIN_CHARS) return a("BLOCKED", `HTTP 202 empty bot response (${useful} chars)`);
  if (s === 403 || s === 429 || s === 451 || (s === 503 && challenge)) return a("BLOCKED", `HTTP ${s}${challenge ? ` + challenge ${challenge.source.slice(0, 40)}` : ""}`);
  if (s >= 400) return a("ERROR", `HTTP ${s}`);
  if (challenge && useful < 3000) return a("BLOCKED", `challenge page: ${challenge.source.slice(0, 40)}`);
  if (paywall && useful < 3000) return a("PAYWALL", `paywall marker: ${paywall.source.slice(0, 40)}`);
  if (useful < OK_MIN_CHARS) return a(jsHint || paywall ? (paywall ? "PAYWALL" : "JS_SHELL") : "JS_SHELL", `only ${useful} chars of text${jsHint ? " + enable-JS notice" : ""}`);
  if (expect) {
    const txt = cheerio.load(html)("body").text().replace(/\s+/g, " ");
    if (!expect.test(txt)) return a("JS_SHELL", `${useful} chars but expected content (${expect.source.slice(0, 30)}) missing - likely client-rendered`);
  }
  return a("OK", paywall ? "text present (paywall marker seen but body rendered)" : "readable text");
}

// ---------------------------------------------------------------- discovery

async function discover(from: string, pick: RegExp): Promise<{ url: string | null; seed: Raw }> {
  const seed = await get(from);
  if (seed.error || !seed.html) return { url: null, seed };
  const $ = cheerio.load(seed.html);
  const base = seed.finalUrl ?? from;
  const seen = new Set<string>();
  for (const el of $("a[href]").toArray()) {
    const href = ($(el).attr("href") ?? "").trim();
    if (!href || seen.has(href)) continue;
    seen.add(href);
    if (pick.test(href)) {
      try {
        return { url: new URL(href, base).toString().split("#")[0], seed };
      } catch {
        /* ignore */
      }
    }
  }
  return { url: null, seed };
}

// ---------------------------------------------------------------- driver

interface TargetResult {
  label: string;
  url: string;
  discoveredFrom?: string;
  attempts: Attempt[];
  status: Status;
  usefulChars: number;
}

interface SiteResult {
  domain: string;
  status: Status;
  rateLimited: boolean;
  usefulChars: number;
  targets: TargetResult[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Worst-of for a target's two attempts; prefers the non-OK status (rate limit = blocked). */
function combineAttempts(at: Attempt[]): Status {
  const order: Status[] = ["BLOCKED", "PAYWALL", "JS_SHELL", "ERROR", "OK"];
  if (at.every((a) => a.status === "OK")) return "OK";
  // a single transient ERROR next to an OK is not disqualifying
  const nonOk = at.filter((a) => a.status !== "OK");
  if (nonOk.every((a) => a.status === "ERROR" && a.httpStatus === null) && at.some((a) => a.status === "OK")) return "OK";
  for (const s of order) if (nonOk.some((a) => a.status === s)) return s;
  return "ERROR";
}

async function probeSite(site: Site): Promise<SiteResult> {
  const targets: TargetResult[] = [];
  for (const t of site.targets) {
    let url = t.url ?? null;
    let discoveredFrom: string | undefined;
    if (t.discover) {
      discoveredFrom = t.discover.from;
      const { url: found, seed } = await discover(t.discover.from, t.discover.pick);
      if (!found) {
        // Discovery failed: the hub page itself is the best evidence we have.
        const att = classify(seed);
        att.reason = `[hub page, no article link found] ${att.reason}`;
        await sleep(REPEAT_DELAY_MS);
        const att2 = classify(await get(t.discover.from));
        att2.reason = `[hub page] ${att2.reason}`;
        const attempts = [att, att2];
        targets.push({ label: `${t.label} (hub)`, url: t.discover.from, discoveredFrom, attempts, status: combineAttempts(attempts), usefulChars: Math.min(att.usefulChars, att2.usefulChars) });
        continue;
      }
      url = found;
    }
    const attempts: Attempt[] = [];
    for (let i = 0; i < 2; i++) {
      if (i > 0) await sleep(REPEAT_DELAY_MS);
      attempts.push(classify(await get(url!), t.expect));
    }
    targets.push({ label: t.label, url: url!, discoveredFrom, attempts, status: combineAttempts(attempts), usefulChars: Math.min(...attempts.map((a) => a.usefulChars)) });
  }
  // Site status: OK if any content target is OK; otherwise the most common failure.
  const okT = targets.filter((t) => t.status === "OK");
  const rateLimited = targets.some((t) => t.attempts[0].status === "OK" && t.attempts.slice(1).some((a) => a.status === "BLOCKED"));
  let status: Status;
  if (okT.length) status = "OK";
  else {
    const counts = new Map<Status, number>();
    for (const t of targets) counts.set(t.status, (counts.get(t.status) ?? 0) + 1);
    status = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  const usefulChars = okT.length ? Math.max(...okT.map((t) => t.usefulChars)) : Math.max(0, ...targets.map((t) => t.usefulChars));
  return { domain: site.domain, status, rateLimited, usefulChars, targets };
}

async function main() {
  const args = process.argv.slice(2);
  const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
  const showSnippets = args.includes("--snippets");
  const sites = only ? SITES.filter((s) => only.includes(s.domain)) : SITES;

  const results: SiteResult[] = new Array(sites.length);
  let next = 0;
  async function worker() {
    while (next < sites.length) {
      const i = next++;
      results[i] = await probeSite(sites[i]);
      const r = results[i];
      process.stdout.write(`${r.status.padEnd(8)} ${String(r.usefulChars).padStart(7)}  ${r.domain}${r.rateLimited ? "  (rate-limited on repeat)" : ""}\n`);
      for (const t of r.targets) {
        const at = t.attempts.map((a) => `${a.status}/${a.httpStatus ?? "-"}/${a.usefulChars}`).join(" ; ");
        process.stdout.write(`           - ${t.label}: ${t.url}\n             ${at}  :: ${t.attempts[t.attempts.length - 1].reason}\n`);
        if (showSnippets) process.stdout.write(`             "${t.attempts[0].snippet.slice(0, 200)}"\n`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = join(here, "probe-results.json");
  const out = {
    generatedAt: new Date().toISOString(),
    method: { userAgent: UA, timeoutMs: TIMEOUT_MS, attemptsPerUrl: 2, repeatDelayMs: REPEAT_DELAY_MS, okMinChars: OK_MIN_CHARS },
    caveat: "Plain HTTP from a residential IP; Claude's web_fetch runs on Anthropic servers and may differ.",
    sites: results,
  };
  if (only && args.includes("--merge")) {
    const prev = JSON.parse(readFileSync(outPath, "utf8")) as typeof out;
    for (const r of results) {
      const i = prev.sites.findIndex((x) => x.domain === r.domain);
      if (i >= 0) prev.sites[i] = r;
      else prev.sites.push(r);
    }
    writeFileSync(outPath, JSON.stringify(prev, null, 2));
    process.stdout.write(`merged ${results.length} site(s) into ${outPath}
`);
  } else if (only) {
    process.stdout.write(`(--only run: not overwriting ${outPath})\n`);
  } else {
    writeFileSync(outPath, JSON.stringify(out, null, 2));
    process.stdout.write(`\nwrote ${outPath}\n`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
