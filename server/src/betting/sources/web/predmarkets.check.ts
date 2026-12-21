// Check for the Kalshi + Polymarket site modules.
//   npx tsx src/betting/sources/web/predmarkets.check.ts [hoursAhead=36] [leagues=nfl,nba,nhl,ncaab] [--offline]
// 1) Offline: parse the JSON fixtures (sources/fixtures/kalshi-nfl.json, polymarket-nba.json) and assert the mapping.
// 2) Live: fetch both markets per league, then VegasInsider's pages for the same days, and compare the de-vigged
//    home win probability of each prediction market with the VegasInsider book consensus (mean of de-vigged books).
//
// Caveats printed at the end: exchange fees are not in the prices; Kalshi and Polymarket game markets include
// OT/shootouts (same as sportsbook moneylines) and an NFL tie settles 50/50 (books: push/void on 2-way ML).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { espnDays, parseAmerican } from "../espn.js";
import { inWindow } from "../leagues.js";
import { getPage, parseVegasInsider, sameTeam, sleep } from "../webOdds.js";
import { kalshiSite, parseKalshi, parsePolymarket, polymarketSite, probToAmerican } from "./predmarkets.js";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const offlineOnly = process.argv.includes("--offline");
const hoursAhead = Number(args[0] ?? 36);
const leagues = (args[1] ?? "nfl,nba,nhl,ncaab").split(",") as LeagueKey[];
const wanted: MarketKey[] = ["h2h", "spreads", "totals"];
const signal = new AbortController().signal;
const now = Date.now();

const implied = (p: number) => (p > 0 ? 100 / (p + 100) : -p / (-p + 100));
const homeProb = (g: GameOdds, book: string): number | undefined => {
  const m = g.markets.find((x) => x.book === book && x.key === "h2h");
  const h = m?.outcomes.find((o) => o.name === g.home);
  const a = m?.outcomes.find((o) => o.name === g.away);
  if (!h || !a) return undefined;
  const ph = implied(h.price);
  return ph / (ph + implied(a.price));
};
const overround = (g: GameOdds, book: string) => {
  const m = g.markets.find((x) => x.book === book && x.key === "h2h");
  return m ? m.outcomes.reduce((s, o) => s + implied(o.price), 0) - 1 : undefined;
};

// ---------------- 1) offline fixtures ----------------
let fails = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${msg}`);
  if (!cond) fails++;
};
{
  console.log("== offline fixtures");
  const fx = join(dirname(fileURLToPath(import.meta.url)), "../fixtures");
  ok(probToAmerican(0.6) === -150 && probToAmerican(0.4) === 150 && probToAmerican(0.5) === -100, "probToAmerican");
  const k = JSON.parse(readFileSync(join(fx, "kalshi-nfl.json"), "utf8"));
  const kg = parseKalshi(k.game, k.spread, k.total, "nfl", wanted, Date.parse("2026-12-21T21:00:00Z"));
  const sfkc = kg.find((g) => g.id === "kalshi-26DEC27SFKC");
  ok(Boolean(sfkc), `kalshi: SF@KC parsed (${kg.length} games)`);
  if (sfkc) {
    ok(sfkc.home === "Kansas City Chiefs" && sfkc.away === "San Francisco 49ers", `kalshi: names ${sfkc.away} @ ${sfkc.home}`);
    ok(sfkc.commence === "2026-12-27T21:25:00.000Z", `kalshi: commence from milestone ${sfkc.commence}`);
    const ml = sfkc.markets.find((m) => m.key === "h2h");
    ok(ml?.outcomes[0].price === probToAmerican(0.42) && ml?.outcomes[1].price === probToAmerican(0.59), `kalshi h2h ${JSON.stringify(ml?.outcomes)}`);
    const sp = sfkc.markets.find((m) => m.key === "spreads");
    ok(Boolean(sp) && sp!.outcomes[0].name === sfkc.home && sp!.outcomes[0].point === -sp!.outcomes[1].point!, `kalshi spread ${JSON.stringify(sp?.outcomes)}`);
    const tt = sfkc.markets.find((m) => m.key === "totals");
    ok(tt?.outcomes[0].name === "Over" && tt?.outcomes[0].point === 47.5, `kalshi total ${JSON.stringify(tt?.outcomes)}`);
  }
  // NE@KC (no milestone): start estimated from expected_expiration_time - 3h
  const nekc = kg.find((g) => g.id === "kalshi-26DEC21NEKC");
  ok(nekc?.home === "Kansas City Chiefs" && nekc?.commence === "2026-12-22T01:15:00.000Z", `kalshi: title-based home + estimated start ${nekc?.commence}`);
  ok(parseKalshi(k.game, undefined, undefined, "nfl", ["h2h"], Date.parse("2026-12-28T00:00:00Z")).length === 0, "kalshi: started games skipped");

  const p = JSON.parse(readFileSync(join(fx, "polymarket-nba.json"), "utf8"));
  const pg = parsePolymarket(p.moneyline, p.spreadsTotals, "nba", wanted, Date.parse("2026-12-21T21:00:00Z"));
  const nyk = pg.find((g) => g.id === "pm-nba-nyk-cle-2026-12-21");
  ok(nyk?.home === "Cleveland Cavaliers" && nyk?.away === "New York Knicks", `polymarket: names ${nyk?.away} @ ${nyk?.home}`);
  const pml = nyk?.markets.find((m) => m.key === "h2h");
  ok(pml?.outcomes[0].price === probToAmerican(1 - 0.47) && pml?.outcomes[1].price === probToAmerican(0.48), `polymarket h2h ${JSON.stringify(pml?.outcomes)}`);
  const psp = nyk?.markets.find((m) => m.key === "spreads");
  ok(Boolean(psp) && psp!.outcomes[0].name === nyk!.home && psp!.outcomes[0].point === -psp!.outcomes[1].point!, `polymarket spread ${JSON.stringify(psp?.outcomes)}`);
  const ptt = nyk?.markets.find((m) => m.key === "totals");
  ok(ptt?.outcomes[0].name === "Over", `polymarket total ${JSON.stringify(ptt?.outcomes)}`);
  console.log(fails ? `${fails} offline check(s) FAILED` : "offline checks passed");
}
if (offlineOnly) process.exit(fails ? 1 : 0);

// ---------------- 2) live ----------------
let first = true;
const polite = async () => {
  if (!first) await sleep(1200, signal);
  first = false;
};
const log = (m: string) => console.log("  " + m);
const ctx = { signal, log, polite, now, hoursAhead };

const VI_SLUG: Partial<Record<LeagueKey, string>> = {
  nfl: "nfl",
  ncaaf: "college-football",
  nba: "nba",
  ncaab: "college-basketball",
  nhl: "nhl",
  mlb: "mlb",
};

/** VegasInsider games for the window with a consensus de-vigged home win probability (mean over books). */
async function viConsensus(league: LeagueKey): Promise<{ g: { home: string; away: string; commence: string }; p: number; n: number }[]> {
  const slug = VI_SLUG[league];
  if (!slug) return [];
  const byId = new Map<string, ReturnType<typeof parseVegasInsider>[number]>();
  let coveredUntil = 0;
  for (const d of espnDays(now, hoursAhead)) {
    const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    if (coveredUntil >= Date.parse(`${iso}T23:59:59-05:00`)) continue;
    await polite();
    const { text } = await getPage(`https://www.vegasinsider.com/${slug}/odds/las-vegas/?date=${iso}`, signal);
    for (const g of parseVegasInsider(text)) {
      if (!byId.has(g.id)) byId.set(g.id, g);
      coveredUntil = Math.max(coveredUntil, Date.parse(g.commence));
    }
  }
  const ml = (cell: string) => parseAmerican(/class="data-moneyline">\s*([^<]+?)\s*</.exec(cell)?.[1]);
  const out = [];
  for (const g of byId.values()) {
    if (!inWindow(g.commence, now, hoursAhead)) continue;
    const ps: number[] = [];
    for (const per of g.cells.values()) {
      const c = per.h2h;
      if (!c) continue;
      const a = ml(c[0]);
      const h = ml(c[1]);
      if (a == null || h == null) continue;
      ps.push(implied(h) / (implied(h) + implied(a)));
    }
    if (ps.length) out.push({ g, p: ps.reduce((s, x) => s + x, 0) / ps.length, n: ps.length });
  }
  return out;
}

const summary: string[] = [];
const allDiffs: Record<string, number[]> = { kalshi: [], polymarket: [] };
for (const league of leagues) {
  console.log(`\n== ${league}`);
  const sites: [string, GameOdds[]][] = [];
  for (const site of [kalshiSite, polymarketSite]) {
    if (!site.leagues.includes(league)) continue;
    try {
      const games = await site.fetchLeague(league, wanted, ctx);
      const keys = games.flatMap((g) => g.markets.map((m) => m.key));
      const cnt = (k: string) => keys.filter((x) => x === k).length;
      const vig = games.map((g) => overround(g, site.name.toLowerCase())).filter((x): x is number => x != null);
      const avgVig = vig.length ? ((100 * vig.reduce((s, x) => s + x, 0)) / vig.length).toFixed(1) : "-";
      console.log(`  ${site.name}: ${games.length} games (h2h ${cnt("h2h")}, spreads ${cnt("spreads")}, totals ${cnt("totals")}), avg h2h overround ${avgVig}%`);
      for (const g of games.slice(0, 2))
        console.log(`    ${g.away} @ ${g.home} ${g.commence}: ` + g.markets.map((m) => `${m.key} ${m.outcomes.map((o) => `${o.name.split(" ").pop()} ${o.point ?? ""} ${o.price}`).join("/")}`).join(" | "));
      sites.push([site.name.toLowerCase(), games]);
    } catch (e) {
      console.log(`  ${site.name}: FAILED ${(e as Error).message}`);
    }
  }
  let vi: Awaited<ReturnType<typeof viConsensus>> = [];
  try {
    vi = await viConsensus(league);
    console.log(`  VegasInsider: ${vi.length} games with moneylines`);
  } catch (e) {
    console.log(`  VegasInsider: FAILED ${(e as Error).message}`);
  }
  for (const [book, games] of sites) {
    const diffs: number[] = [];
    const worst: string[] = [];
    let unmatched = 0;
    for (const g of games) {
      const p = homeProb(g, book);
      if (p == null) continue;
      const t = Date.parse(g.commence);
      const near = vi.filter((v) => Math.abs(Date.parse(v.g.commence) - t) <= 3 * 3600_000);
      let v = near.find((x) => sameTeam(x.g.home, g.home) && sameTeam(x.g.away, g.away));
      let pv = v?.p;
      if (!v) {
        v = near.find((x) => sameTeam(x.g.home, g.away) && sameTeam(x.g.away, g.home));
        pv = v ? 1 - v.p : undefined;
      }
      if (pv == null) {
        unmatched++;
        continue;
      }
      const d = 100 * (p - pv);
      diffs.push(d);
      if (Math.abs(d) > 4 && worst.length < 3) worst.push(`${g.away}@${g.home} ${book} ${(100 * p).toFixed(1)}% vs VI ${(100 * pv).toFixed(1)}%`);
    }
    allDiffs[book].push(...diffs);
    const mad = diffs.length ? diffs.reduce((s, d) => s + Math.abs(d), 0) / diffs.length : NaN;
    const bias = diffs.length ? diffs.reduce((s, d) => s + d, 0) / diffs.length : NaN;
    const line = `${league} ${book}: matched ${diffs.length}/${games.length} (unmatched ${unmatched}), MAD vs VI consensus ${mad.toFixed(2)} pts, mean signed ${bias.toFixed(2)} pts`;
    console.log("  " + line);
    for (const w of worst) console.log("    big diff: " + w);
    summary.push(line);
  }
}
console.log("\n---- summary ----");
for (const s of summary) console.log(s);
for (const [book, ds] of Object.entries(allDiffs))
  if (ds.length) console.log(`ALL ${book}: n=${ds.length}, MAD ${(ds.reduce((s, d) => s + Math.abs(d), 0) / ds.length).toFixed(2)} pts`);
console.log(
  "Caveats: prices are best asks (taker fees not included: Kalshi ~0.07*p*(1-p) per contract, Polymarket sports taker fees); " +
    "game markets include OT; NFL ties settle 50/50.",
);
