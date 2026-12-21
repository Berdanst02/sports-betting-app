// Measurement (no shared-file edits): do the exchanges / low-margin venues that SKIP_BOOKS drops carry a useful
// signal, and are near-identical Ontario books over-weighting the consensus?
//   npx tsx src/betting/sources/web/exchanges.check.ts [nfl,nba,nhl,ncaab]
// How: SKIP_BOOKS is a runtime Set exported by ../webOdds.ts; this script deletes the exchange keys from it IN MEMORY
// (only for this process) so every existing parser keeps them. globalThis.fetch is wrapped to enforce >= 1.6 s between
// requests, a hard cap of 40 requests, and a 60-min disk cache (os tmpdir) so re-runs don't re-hit the sites.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BookMarket, BookOutcome, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { parseAmerican, parseLine } from "../espn.js";
import { LEAGUES, inWindow } from "../leagues.js";
import { SKIP_BOOKS, getPage, mergeGames, parseActionNetwork, parseVegasInsider } from "../webOdds.js";
import { coversSite } from "./covers.js";
import { pickswiseSite } from "./pickswise.js";
import { sbrSite } from "./sbr.js";
import { scoresAndOddsSite } from "./scoresandodds.js";
import { sportslineSite } from "./sportsline.js";
import type { SiteCtx, WebOddsSite } from "./types.js";

// ---------- polite, capped, cached fetch ----------
const GAP = 1600;
const CAP = 40;
const CACHE = join(tmpdir(), "exchanges-check-cache");
mkdirSync(CACHE, { recursive: true });
let netRequests = 0;
let lastAt = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  const file = join(CACHE, createHash("sha1").update(url).digest("hex") + ".html");
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < 3600_000)
    return new Response(readFileSync(file, "utf8"), { status: 200, headers: { age: "0" } });
  if (netRequests >= CAP) throw new Error(`request cap ${CAP} reached (${url})`);
  const wait = lastAt + GAP - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  netRequests++;
  lastAt = Date.now();
  const res = await realFetch(input, init);
  const text = await res.text();
  if (res.ok) writeFileSync(file, text);
  return new Response(text, { status: res.status, headers: res.headers });
}) as typeof fetch;

// ---------- keep the skipped venues ----------
/** Exchanges / prediction markets / peer-to-peer / DFS venues (skipped or not). */
const EXCHANGES = new Set(["kalshi", "polymarket", "polymarketus", "novig", "prophetx", "sporttrade", "betopenly", "sleeper",
  "underdog", "prizepicks", "fliff", "rebet", "onyx", "betdex", "crypto", "robinhood", "crypto.com", "cryptocom"]);
const originallySkipped = [...SKIP_BOOKS];
for (const b of originallySkipped) if (b !== "open" && b !== "consensus") SKIP_BOOKS.delete(b);
const isEx = (book: string) => EXCHANGES.has(book.split("@")[0]);

// ---------- VegasInsider market builder (local copy of the unexported viMarkets) ----------
function viCell(cell: string): { price?: number; point?: number; ou?: "o" | "u" } {
  const ml = /class="data-moneyline">\s*([^<]+?)\s*</.exec(cell)?.[1];
  if (ml) return { price: parseAmerican(ml) };
  const val = /class="data-value">\s*([^<]+?)\s*</.exec(cell)?.[1];
  const odds = /class="data-odds">\s*([^<]+?)\s*</.exec(cell)?.[1];
  const ou = /^[ou]/i.test(val ?? "") ? (val![0].toLowerCase() as "o" | "u") : undefined;
  return { price: parseAmerican(odds), point: val ? parseLine(val) : undefined, ou };
}
function viGames(html: string, league: LeagueKey): GameOdds[] {
  return parseVegasInsider(html).map((g) => {
    const markets: BookMarket[] = [];
    for (const [book, per] of g.cells)
      for (const key of ["h2h", "spreads", "totals"] as MarketKey[]) {
        const c = per[key];
        if (!c) continue;
        const [a, h] = c.map(viCell);
        if (a.price == null || h.price == null) continue;
        let o: BookOutcome[] | undefined;
        if (key === "h2h") o = [{ name: g.home, price: h.price }, { name: g.away, price: a.price }];
        else if (key === "spreads" && h.point != null && a.point != null && Math.abs(h.point + a.point) < 1e-9)
          o = [{ name: g.home, price: h.price, point: h.point }, { name: g.away, price: a.price, point: a.point }];
        else if (key === "totals" && a.point != null && a.point > 0 && h.point === a.point && a.ou && h.ou && a.ou !== h.ou) {
          const [ov, un] = a.ou === "o" ? [a, h] : [h, a];
          o = [{ name: "Over", price: ov.price!, point: ov.point }, { name: "Under", price: un.price!, point: un.point }];
        }
        if (o) markets.push({ book, key, outcomes: o });
      }
    return { id: `vi-${g.id}`, league, sport: LEAGUES[league].sport, commence: g.commence, home: g.home, away: g.away, markets };
  });
}

// ---------- collect ----------
const leagues = (process.argv[2] ?? "nfl,nba,nhl,ncaab").split(",") as LeagueKey[];
const HOURS = 30;
const now = Date.now();
const ALL: MarketKey[] = ["h2h", "spreads", "totals"];
const signal = new AbortController().signal;
const ctx: SiteCtx = { signal, log: () => {}, polite: async () => {}, now, hoursAhead: HOURS };
const etDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(now));
const VI: Partial<Record<LeagueKey, string>> = { nfl: "nfl", nba: "nba", nhl: "nhl", ncaab: "college-basketball" };
// sbr: one page per market -> limit to h2h + spreads, no extra day pages, to stay under 40 requests
const { sbrOptions } = await import("./sbr.js");
sbrOptions.maxExtraPages = 0;
const SITES: [WebOddsSite, MarketKey[]][] = [
  [scoresAndOddsSite, ALL], [sportslineSite, ALL], [pickswiseSite, ALL], [coversSite, ALL], [sbrSite, ["h2h", "spreads"]],
];
const rawBooks = new Map<string, Set<string>>(); // source -> every book key seen (pre-skip)
const tag = (source: string, gs: GameOdds[]) => {
  const s = rawBooks.get(source) ?? new Set<string>();
  for (const g of gs) for (const m of g.markets) {
    s.add(m.book);
    if (isEx(m.book)) m.book = `${m.book}@${source}`; // keep each venue x source separately through the merge
  }
  rawBooks.set(source, s);
  return gs.filter((g) => g.markets.length && inWindow(g.commence, now, HOURS));
};
const games: GameOdds[] = [];
const errors: string[] = [];
for (const league of leagues) {
  const sources: [string, () => Promise<GameOdds[]>][] = [
    ["VI", async () => viGames((await getPage(`https://www.vegasinsider.com/${VI[league]}/odds/las-vegas/?date=${etDate}`, signal)).text, league)],
    ["AN", async () => parseActionNetwork((await getPage(`https://www.actionnetwork.com/${league}/odds`, signal)).text, [league], ALL)],
    ...SITES.map(([s, w]) => [s.name.replace(/[^A-Z]/g, ""), () => s.fetchLeague(league, w, ctx)] as [string, () => Promise<GameOdds[]>]),
  ];
  for (const [name, run] of sources) {
    try {
      const gs = tag(name, await run());
      mergeGames(games, gs);
      console.log(`${league} ${name}: ${gs.length} games`);
    } catch (e) {
      errors.push(`${league} ${name}: ${(e as Error).message}`);
    }
  }
}
console.log(`network requests: ${netRequests} (cap ${CAP})`);
if (errors.length) console.log("errors:", errors);
console.log("\nBooks seen per source (exchanges marked *):");
for (const [s, b] of rawBooks) console.log(`  ${s}: ${[...b].sort().map((x) => (isEx(x) ? `*${x}` : x)).join(", ")}`);

// ---------- analysis ----------
const imp = (p: number) => (p > 0 ? 100 / (p + 100) : -p / (-p + 100));
const fair = (m: BookMarket) => {
  const i = m.outcomes.map((o) => imp(o.price));
  const s = i.reduce((a, b) => a + b, 0);
  return { p: i.map((x) => x / s), margin: s - 1 };
};
const sig = (m: BookMarket) => m.outcomes.map((o) => `${o.name}:${o.point ?? ""}:${o.price}`).sort().join("|");
const placeholder = (m: BookMarket) =>
  m.outcomes.every((o) => Math.abs(o.price) === 100) || (m.key === "h2h" && m.outcomes.every((o) => o.price === -110));
const pt = (m: BookMarket) => m.outcomes[0].point;
/** Sportsbook consensus at the same line (equal weights, books with a valid 2-way market), keyed by outcome name. */
function consensus(g: GameOdds, key: MarketKey, point: number | undefined, home: string, collapseDup = false, exclude?: BookMarket) {
  let ms = g.markets.filter((m) => m !== exclude && !isEx(m.book) && m.key === key && m.outcomes.length === 2 && !placeholder(m));
  if (key !== "h2h") ms = ms.filter((m) => m.outcomes.find((o) => o.name === home)?.point === point);
  if (collapseDup) {
    const seen = new Set<string>();
    ms = ms.filter((m) => (seen.has(sig(m)) ? false : (seen.add(sig(m)), true)));
  }
  if (ms.length < 3) return undefined;
  const ps = ms.map((m) => fair(m).p[m.outcomes.findIndex((o) => o.name === home)]);
  return { p: ps.reduce((a, b) => a + b, 0) / ps.length, n: ms.length };
}
const refName = (g: GameOdds, key: MarketKey) => (key === "totals" ? "Over" : g.home);

interface VStat { byKey: Record<string, number[]>; hi: string[]; games: Set<string>; mk: Record<string, number>; margins: number[]; diffs: number[]; out5: number; stale: number; neg: number; examples: string[] }
const vs = new Map<string, VStat>();
for (const g of games)
  for (const m of g.markets) {
    if (!isEx(m.book) || m.outcomes.length !== 2) continue;
    const s = vs.get(m.book) ?? { byKey: {}, hi: [], games: new Set(), mk: {}, margins: [], diffs: [], out5: 0, stale: 0, neg: 0, examples: [] };
    vs.set(m.book, s);
    s.games.add(g.id);
    s.mk[m.key] = (s.mk[m.key] ?? 0) + 1;
    const f = fair(m);
    s.margins.push(f.margin);
    if (f.margin < 0) s.neg++;
    const fmt = `${g.away}@${g.home} ${m.key} ${m.outcomes.map((o) => `${o.point ?? ""} ${o.price}`).join("/")}`;
    if ((f.margin > 0.08 || placeholder(m) || s.hi.length < 2) && s.hi.length < 6) s.hi.push(`${(f.margin * 100).toFixed(1)}% ${fmt}`);
    if (placeholder(m)) { s.stale++; continue; }
    const ref = refName(g, m.key);
    const point = m.key === "h2h" ? undefined : m.outcomes.find((o) => o.name === g.home)?.point;
    const c = consensus(g, m.key, m.key === "totals" ? pt(m) : point, ref);
    if (!c) continue;
    const d = 100 * Math.abs(f.p[m.outcomes.findIndex((o) => o.name === ref)] - c.p);
    s.diffs.push(d);
    (s.byKey[m.key] ??= []).push(d);
    if (d > 5) {
      s.out5++;
      if (s.examples.length < 3) s.examples.push(`${g.away}@${g.home} ${m.key} ${m.outcomes.map((o) => `${o.point ?? ""}${o.price > 0 ? "+" : ""}${o.price}`).join("/")} vs cons ${(c.p * 100).toFixed(1)}% (${d.toFixed(1)}pp)`);
    }
  }
const q = (a: number[], f: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(f * (a.length - 1))] : NaN);
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const pc = (x: number) => (Number.isFinite(x) ? (100 * x).toFixed(2) + "%" : "-");

// sportsbooks baseline for comparison
const sb = { margins: [] as number[], diffs: [] as number[], out5: 0 };
const sbKey: Record<string, number[]> = {};
for (const g of games)
  for (const m of g.markets) {
    if (isEx(m.book) || m.outcomes.length !== 2 || placeholder(m)) continue;
    const f = fair(m);
    sb.margins.push(f.margin);
    const ref = refName(g, m.key);
    const point = m.key === "totals" ? pt(m) : m.key === "h2h" ? undefined : m.outcomes.find((o) => o.name === g.home)?.point;
    const c = consensus(g, m.key, point, ref, false, m);
    if (!c) continue;
    const d = 100 * Math.abs(f.p[m.outcomes.findIndex((o) => o.name === ref)] - c.p);
    sb.diffs.push(d);
    (sbKey[m.key] ??= []).push(d);
    if (d > 5) sb.out5++;
  }

console.log(`\nGames in window: ${games.length}`);
console.log("\nVENUE@SOURCE | games | h2h/spr/tot | margin mean/med/min/max | <0 | >8% | stale | n cmp | MAD pp | p90 pp | >5pp");
for (const [b, s] of [...vs].sort()) {
  console.log(`${b} | ${s.games.size} | ${s.mk.h2h ?? 0}/${s.mk.spreads ?? 0}/${s.mk.totals ?? 0} | ${pc(mean(s.margins))}/${pc(q(s.margins, 0.5))}/${pc(q(s.margins, 0))}/${pc(q(s.margins, 1))} | ${s.neg} | ${s.margins.filter((x) => x > 0.08).length} | ${s.stale} | ${s.diffs.length} | ${mean(s.diffs).toFixed(2)} | ${q(s.diffs, 0.9).toFixed(2)} | ${s.out5}`);
  console.log(`     MAD by market: ${Object.entries(s.byKey).map(([k, v]) => `${k} ${mean(v).toFixed(2)} (n${v.length})`).join(", ")}`);
  for (const e of s.hi) console.log(`     sample: ${e}`);
  for (const e of s.examples) console.log(`     outlier: ${e}`);
}
console.log(`SPORTSBOOKS leave-one-out MAD by market: ${Object.entries(sbKey).map(([k, v]) => `${k} ${mean(v).toFixed(2)}`).join(", ")}`);
console.log(`SPORTSBOOKS (all, leave-one-out) | margin mean ${pc(mean(sb.margins))} med ${pc(q(sb.margins, 0.5))} | n cmp ${sb.diffs.length} | MAD ${mean(sb.diffs).toFixed(2)} pp | p90 ${q(sb.diffs, 0.9).toFixed(2)} | >5pp ${sb.out5}`);

// would the 15-pt dropOutliers net in webOdds catch them?
// ---------- duplicates ----------
let fullMarkets = 0, dup3 = 0, dupBooksTotal = 0;
const dupKey: Record<string, [number, number]> = {};
const cluster = new Map<string, number>();
const shifts: number[] = [];
const minus110 = new Map<string, [number, number]>();
for (const g of games)
  for (const key of ALL) {
    const ms = g.markets.filter((m) => !isEx(m.book) && m.key === key && m.outcomes.length === 2);
    for (const m of ms) if (key === "h2h") {
      const t = minus110.get(m.book) ?? [0, 0];
      t[1]++;
      if (m.outcomes.every((o) => o.price === -110)) t[0]++;
      minus110.set(m.book, t);
    }
    if (ms.length < 3) continue;
    fullMarkets++;
    const dk = (dupKey[key] ??= [0, 0]);
    dk[1]++;
    const groups = new Map<string, string[]>();
    for (const m of ms) groups.set(sig(m), [...(groups.get(sig(m)) ?? []), m.book]);
    const big = [...groups.values()].filter((v) => v.length >= 3);
    if (big.length) {
      dup3++;
      dk[0]++;
      for (const v of big) {
        dupBooksTotal += v.length;
        const k = v.map((b) => b.replace(/-on$/, "")).sort().join("+");
        cluster.set(k, (cluster.get(k) ?? 0) + 1);
      }
    }
    // consensus shift if identical full markets were counted once (at the modal line for spreads/totals)
    const ref = refName(g, key);
    const point = key === "h2h" ? undefined : (() => {
      const c = new Map<number, number>();
      for (const m of ms) { const p = key === "totals" ? pt(m) : m.outcomes.find((o) => o.name === g.home)?.point; if (p != null) c.set(p, (c.get(p) ?? 0) + 1); }
      return [...c].sort((a, b) => b[1] - a[1])[0]?.[0];
    })();
    const a = consensus(g, key, point, ref);
    const b = consensus(g, key, point, ref, true);
    if (a && b) shifts.push(100 * Math.abs(a.p - b.p));
  }
console.log(`\nDUPLICATES: sportsbook markets with >=3 books: ${fullMarkets}; with a group of >=3 IDENTICAL books: ${dup3} (${pc(dup3 / fullMarkets)}), avg books in such groups ${(dupBooksTotal / Math.max(1, dup3)).toFixed(1)}`);
console.log(`consensus shift if identical copies counted once: mean ${mean(shifts).toFixed(2)} pp, p90 ${q(shifts, 0.9).toFixed(2)} pp, max ${q(shifts, 1).toFixed(2)} pp, >1pp ${shifts.filter((x) => x > 1).length}/${shifts.length}`);
console.log(`  by market: ${Object.entries(dupKey).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(", ")}`);
console.log("top identical clusters:");
for (const [k, n] of [...cluster].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${n}x ${k}`);
console.log("h2h exactly -110/-110 by book (count/total):");
for (const [b, [x, n]] of [...minus110].filter(([, [x]]) => x > 0).sort((a, b) => b[1][0] - a[1][0])) console.log(`  ${b}: ${x}/${n}`);
console.log(`\n(originally skipped: ${originallySkipped.join(", ")})`);
