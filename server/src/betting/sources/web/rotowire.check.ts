// Fixture + live check for the RotoWire site module (Circa Sports + US books), cross-checked against VegasInsider.
//   npx tsx src/betting/sources/web/rotowire.check.ts [hoursAhead=48] [leagues=nfl,nba,nhl,ncaab]
import { readFileSync } from "node:fs";
import type { GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { fetchWebOdds, sameTeam, sleep } from "../webOdds.js";
import { etToIso, parseRotowire, rotowireCollegeName, rotowireSite } from "./rotowire.js";

const hoursAhead = Number(process.argv[2] ?? 48);
const leagues = (process.argv[3] ?? "nfl,nba,nhl,ncaab").split(",") as LeagueKey[];
const wanted: MarketKey[] = ["h2h", "spreads", "totals"];
const signal = new AbortController().signal;
const now = Date.now();
const assert = (c: unknown, m: string) => {
  if (!c) throw new Error("ASSERT: " + m);
};

// ---- fixture ----
assert(etToIso("2026-12-24 20:15:00") === "2026-12-25T01:15:00.000Z", "ET (EST) conversion");
for (const [a, b] of [["E. Tennessee State", "East Tennessee State"], ["Cal-Santa Barbara", "UC Santa Barbara"], ["St. Joseph's", "Saint Joseph's"], ["St. John's", "St. John's"], ["Wisconsin-Milwaukee", "Milwaukee"], ["Cal-Poly San Luis Obispo", "Cal Poly"]])
  assert(rotowireCollegeName(a) === b, `college name ${a} -> ${rotowireCollegeName(a)}`);
assert(etToIso("2026-07-04 19:05:00") === "2026-07-04T23:05:00.000Z", "ET (EDT) conversion");
const fx = parseRotowire(JSON.parse(readFileSync(new URL("../fixtures/rotowire-nfl.json", import.meta.url), "utf8")), "nfl", wanted);
assert(fx.length === 4, `fixture games ${fx.length}`);
for (const g of fx) {
  assert(g.home !== g.away && g.home.includes(" "), `team names ${g.away}@${g.home}`);
  const c = g.markets.filter((m) => m.book === "circa");
  assert(c.length === 3, `circa markets for ${g.away}@${g.home}: ${c.length}`);
  for (const m of g.markets) {
    if (m.key === "spreads") assert(m.outcomes[0].point === -m.outcomes[1].point!, "spread symmetry");
    if (m.key === "totals") assert(m.outcomes.map((o) => o.name).join() === "Over,Under", "totals names");
    if (m.key !== "totals") assert(m.outcomes[0].name === g.home && m.outcomes[1].name === g.away, "outcome names");
  }
}
console.log(`fixture OK: ${fx.length} games, books=${[...new Set(fx.flatMap((g) => g.markets.map((m) => m.book)))].join(",")}`);
console.log("  e.g. " + JSON.stringify(fx[0].markets.filter((m) => m.book === "circa")));

// ---- live ----
let first = true;
const polite = async () => {
  if (!first) await sleep(1500, signal);
  first = false;
};
const log = (m: string) => console.log(m);
const cents = (p: number) => (p > 0 ? p - 100 : p + 100);

const rw = new Map<LeagueKey, GameOdds[]>();
for (const l of leagues) {
  first = true;
  try {
    const games = await rotowireSite.fetchLeague(l, wanted, { signal, log, polite, now, hoursAhead });
    rw.set(l, games);
    const books = new Set(games.flatMap((g) => g.markets.map((m) => m.book)));
    const circa = games.filter((g) => g.markets.some((m) => m.book === "circa")).length;
    const perGame = games.length ? (games.reduce((s, g) => s + new Set(g.markets.map((m) => m.book)).size, 0) / games.length).toFixed(1) : "0";
    console.log(`\n== ${l}: ${games.length} games (${circa} with Circa), books=${[...books].join(",")} (avg ${perGame}/game)`);
    const g = games.find((x) => x.markets.some((m) => m.book === "circa"));
    if (g)
      console.log(
        `  ${g.away} @ ${g.home} ${g.commence} circa: ` +
          g.markets.filter((m) => m.book === "circa").map((m) => `${m.key} ${m.outcomes.map((o) => `${o.name} ${o.point ?? ""} ${o.price}`).join(" / ")}`).join(" | "),
      );
  } catch (e) {
    console.log(`\n== ${l}: FAILED ${(e as Error).message}`);
  }
  await sleep(1500, signal);
}

console.log("\n---- cross-check vs VegasInsider ----");
const vi = await fetchWebOdds(
  { leagues, targetBook: "fanduel", bankroll: 1000, kellyMultiplier: 0.25, minEv: 0.01, maxParlayLegs: 3, hoursAhead, markets: wanted, useClaude: false },
  () => {},
  signal,
);
const VI_BOOKS = new Set(["betmgm", "draftkings", "caesars", "fanduel", "hardrockbet", "fanatics", "bet365"]);
for (const l of leagues) {
  const mine = rw.get(l) ?? [];
  const theirs = vi.games.filter((g) => g.league === l && g.id.startsWith("vi-"));
  let matched = 0, sameTime = 0, compared = 0, exact = 0, within10 = 0, lineDiff = 0;
  let circaN = 0, circaVsMedian = 0;
  const diffs: string[] = [];
  const signed: Record<string, number[]> = {};
  for (const g of mine) {
    const v = theirs.find(
      (x) => Math.abs(Date.parse(x.commence) - Date.parse(g.commence)) <= 3 * 3600_000 && sameTeam(x.home, g.home) && sameTeam(x.away, g.away),
    );
    if (!v) continue;
    matched++;
    if (v.commence === g.commence) sameTime++;
    for (const m of g.markets) {
      // Circa vs median of VI books' same-line prices (sanity: Circa should sit near the market)
      if (m.book === "circa") {
        for (const o of m.outcomes) {
          const name = o.name === g.home ? v.home : o.name === g.away ? v.away : o.name;
          const ps = v.markets
            .filter((x) => x.key === m.key)
            .flatMap((x) => x.outcomes.filter((y) => y.name === name && (y.point ?? 0) === (o.point ?? 0)).map((y) => cents(y.price)))
            .sort((a, b) => a - b);
          if (!ps.length) continue;
          circaN++;
          if (Math.abs(cents(o.price) - ps[Math.floor(ps.length / 2)]) <= 15) circaVsMedian++;
        }
      }
      if (!VI_BOOKS.has(m.book)) continue;
      const vm = v.markets.find((x) => x.book === m.book && x.key === m.key);
      if (!vm) continue;
      for (const o of m.outcomes) {
        const name = o.name === g.home ? v.home : o.name === g.away ? v.away : o.name;
        const vo = vm.outcomes.find((x) => x.name === name);
        if (!vo) continue;
        if ((o.point ?? 0) !== (vo.point ?? 0)) {
          lineDiff++;
          continue;
        }
        compared++;
        const d = cents(o.price) - cents(vo.price);
        (signed[m.book] ??= []).push(d);
        if (d === 0) exact++;
        if (Math.abs(d) <= 10) within10++;
        else if (diffs.length < 4) diffs.push(`${g.away}@${g.home} ${m.book}/${m.key} ${o.name} ${o.point ?? ""}: RW ${o.price} vs VI ${vo.price}`);
      }
    }
  }
  const pct = (n: number, d = compared) => (d ? `${((100 * n) / d).toFixed(0)}%` : "-");
  console.log(
    `${l}: RW ${mine.length} / VI ${theirs.length} games, matched ${matched} (same kickoff ${sameTime}); prices compared ${compared}: exact ${exact} (${pct(exact)}), within 10c ${within10} (${pct(within10)}); different line ${lineDiff}; Circa within 15c of VI median ${circaVsMedian}/${circaN} (${pct(circaVsMedian, circaN)})`,
  );
  const bias = Object.entries(signed)
    .map(([b, ds]) => `${b} n=${ds.length} exact=${ds.filter((d) => d === 0).length} meanΔ=${(ds.reduce((s, d) => s + d, 0) / ds.length).toFixed(1)}`)
    .join("; ");
  if (bias) console.log(`  per book: ${bias}`);
  for (const d of diffs) console.log("  diff: " + d);
  const unmatched = mine.filter((g) => !theirs.some((x) => Math.abs(Date.parse(x.commence) - Date.parse(g.commence)) <= 3 * 3600_000 && sameTeam(x.home, g.home) && sameTeam(x.away, g.away)));
  if (unmatched.length) console.log(`  unmatched (${unmatched.length}): ${unmatched.slice(0, 6).map((g) => `${g.away}@${g.home}`).join(", ")}`);
  if (process.env.RW_VERBOSE)
    for (const g of unmatched) {
      const cands = theirs.filter((x) => x.commence === g.commence && (sameTeam(x.home, g.home) || sameTeam(x.away, g.away) || process.env.RW_VERBOSE === "2"));
      console.log(`    RW ${g.away} @ ${g.home}  ~ VI ${cands.map((x) => `${x.away} @ ${x.home}`).join(" ; ") || "-"}`);
    }
}
if (vi.warnings.length) console.log("VI warnings: " + vi.warnings.slice(0, 5).join(" | "));
