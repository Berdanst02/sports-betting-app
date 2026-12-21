// Live check for the SportsLine (and optionally Pickswise) site modules + cross-check against VegasInsider
// (via fetchWebOdds, which is VegasInsider + Action Network merged).
//   npx tsx src/betting/sources/web/sportsline.check.ts [leagues...] [--with-pickswise] [--hours=N]
//   npx tsx src/betting/sources/web/sportsline.check.ts --fixture       (parse the saved fixture only, no network)
// Default leagues: nfl nba nhl ncaab; default window 24 h (keeps the VegasInsider page count small).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BetAnalysisRequest, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { fetchWebOdds, norm, sleep } from "../webOdds.js";
import { parseSportsline, sportslineSite } from "./sportsline.js";
import type { WebOddsSite } from "./types.js";

const WANTED: MarketKey[] = ["h2h", "spreads", "totals"];
const GAP = 1500;

const fmt = (g: GameOdds, i: number) => {
  const m = g.markets[i];
  return `${g.away} @ ${g.home} ${g.commence} | ${m.book} ${m.key}: ${m.outcomes
    .map((o) => `${o.name} ${o.point ?? ""} ${o.price > 0 ? "+" : ""}${o.price}`)
    .join(" / ")}`;
};

export function summary(label: string, games: GameOdds[]) {
  const books = [...new Set(games.flatMap((g) => g.markets.map((m) => m.book)))].sort();
  const keys = [...new Set(games.flatMap((g) => g.markets.map((m) => m.key)))].sort();
  const flat = games.flatMap((g) => g.markets.map((_, i) => [g, i] as const));
  const perGame = games.length ? (new Set(games.flatMap((g) => g.markets.map((m) => `${g.id}|${m.book}`))).size / games.length).toFixed(1) : "0";
  console.log(`${label}: ${games.length} game(s), ${books.length} book(s) [${books.join(", ")}], markets [${keys.join(",")}], ${flat.length} book-market(s), ${perGame} books/game`);
  const step = Math.max(1, Math.floor(flat.length / 3));
  for (let k = 0; k < 3 && k * step < flat.length; k++) console.log("   ", fmt(flat[k * step][0], flat[k * step][1]));
}

const sameTeam = (x: string, y: string) => {
  const a = norm(x);
  const b = norm(y);
  return a === b || (a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a)));
};
const cents = (p: number) => (p > 0 ? p - 100 : p + 100);

export interface CrossStats {
  exact: number;
  close: number;
  total: number;
  lineDiff: number;
  games: number;
  diffs: string[];
  byBook: Map<string, { n: number; sum: number }>;
}

/** Compare a site's prices with the reference for shared (game, book, market, outcome, same point). */
export function crossCheck(site: GameOdds[], ref: GameOdds[], st?: CrossStats): CrossStats {
  st ??= { exact: 0, close: 0, total: 0, lineDiff: 0, games: 0, diffs: [], byBook: new Map() };
  for (const s of site) {
    const r = ref.find(
      (g) =>
        g.league === s.league &&
        Math.abs(Date.parse(g.commence) - Date.parse(s.commence)) <= 3 * 3600_000 &&
        (sameTeam(g.home, s.home) || sameTeam(g.away, s.away)),
    );
    if (!r) continue;
    st.games++;
    for (const m of s.markets) {
      const rm = r.markets.find((x) => x.book === m.book && x.key === m.key);
      if (!rm) continue;
      for (const o of m.outcomes) {
        const name = o.name === s.home ? r.home : o.name === s.away ? r.away : o.name;
        const ro = rm.outcomes.find((x) => x.name === name);
        if (!ro) continue;
        if (o.point !== ro.point) {
          st.lineDiff++;
          continue;
        }
        st.total++;
        const d = cents(o.price) - cents(ro.price);
        // mean diff only over |price| <= 1000: huge favourites (-7692 vs -8000) would swamp the average
        const b = st.byBook.get(m.book) ?? { n: 0, sum: 0 };
        const big = Math.abs(o.price) > 1000 || Math.abs(ro.price) > 1000;
        if (!big) b.n++;
        if (!big) b.sum += d;
        st.byBook.set(m.book, b);
        if (d === 0) st.exact++;
        else if (Math.abs(d) <= 10) st.close++;
        if (d !== 0 && st.diffs.length < 8)
          st.diffs.push(`${s.league} ${m.book} ${m.key} ${o.name} ${o.point ?? ""}: site ${o.price} vs ref ${ro.price}`);
      }
    }
  }
  return st;
}

export function printCross(label: string, st: CrossStats) {
  const pct = (n: number) => (st.total ? ((100 * n) / st.total).toFixed(1) : "0");
  console.log(
    `\n${label} vs VegasInsider/ActionNetwork: ${st.games} shared game(s), ${st.total} shared prices: ` +
      `${st.exact} exact (${pct(st.exact)}%), ${st.close} within 10c (${pct(st.exact + st.close)}% cumulative); ` +
      `${st.lineDiff} outcome(s) skipped because the line differs`,
  );
  for (const [b, v] of st.byBook) console.log(`   ${b}: n=${v.n}, mean diff ${(v.n ? v.sum / v.n : 0).toFixed(2)}c (site - ref, |price|<=1000)`);
  for (const d of st.diffs) console.log("   diff:", d);
}

export async function runCheck(sites: WebOddsSite[], leagues: LeagueKey[], hours: number) {
  const ac = new AbortController();
  let first = true;
  const ctx = {
    signal: ac.signal,
    log: (m: string) => console.log(m),
    polite: async () => {
      if (!first) await sleep(GAP, ac.signal);
      first = false;
    },
    now: Date.now(),
    hoursAhead: hours,
  };
  const got = new Map<string, GameOdds[]>();
  for (const site of sites) {
    const all: GameOdds[] = [];
    for (const l of leagues) {
      if (!site.leagues.includes(l)) {
        console.log(`${site.name} ${l}: not supported`);
        continue;
      }
      try {
        const g = await site.fetchLeague(l, WANTED, ctx);
        summary(`${site.name} ${l}`, g);
        all.push(...g);
      } catch (e) {
        console.log(`${site.name} ${l}: FAILED ${e instanceof Error ? e.message : e}`);
      }
    }
    got.set(site.name, all);
  }
  await sleep(GAP, ac.signal);
  const req: BetAnalysisRequest = {
    leagues,
    targetBook: "fanduel",
    bankroll: 1000,
    kellyMultiplier: 0.25,
    minEv: 0.01,
    maxParlayLegs: 3,
    hoursAhead: hours,
    markets: WANTED,
    useClaude: false,
  };
  const ref = await fetchWebOdds(req, () => {}, ac.signal);
  console.log(`\nreference: ${ref.games.length} game(s) from ${ref.sitesUsed.join(", ")}; warnings: ${ref.warnings.join(" | ") || "none"}`);
  for (const [name, games] of got) printCross(name, crossCheck(games, ref.games));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--fixture")) {
    const html = readFileSync(fileURLToPath(new URL("../fixtures/sportsline-nfl.html", import.meta.url)), "utf8");
    summary("SportsLine fixture nfl (no time filter)", parseSportsline(html, "nfl", WANTED).filter((g) => g.markets.length));
    return;
  }
  const hours = Number(args.find((a) => a.startsWith("--hours="))?.slice(8)) || 24;
  const leagues = args.filter((a) => !a.startsWith("--")) as LeagueKey[];
  const sites: WebOddsSite[] = [sportslineSite];
  if (args.includes("--with-pickswise")) sites.push((await import("./pickswise.js")).pickswiseSite);
  await runCheck(sites, leagues.length ? leagues : ["nfl", "nba", "nhl", "ncaab"], hours);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
