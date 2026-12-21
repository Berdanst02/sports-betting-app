// Live check for the ScoresAndOdds site module + cross-check against VegasInsider.
//   npx tsx src/betting/sources/web/scoresandodds.check.ts [hoursAhead=36] [leagues=nfl,nba,nhl,ncaab]
import type { GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { fetchWebOdds, norm, sleep } from "../webOdds.js";
import { scoresAndOddsSite } from "./scoresandodds.js";

const hoursAhead = Number(process.argv[2] ?? 36);
const leagues = (process.argv[3] ?? "nfl,nba,nhl,ncaab").split(",") as LeagueKey[];
const wanted: MarketKey[] = ["h2h", "spreads", "totals"];
const signal = new AbortController().signal;
const now = Date.now();

let first = true;
const polite = async () => {
  if (!first) await sleep(1500, signal);
  first = false;
};
const log = (m: string) => console.log(m);

const fmt = (g: GameOdds, i: number) => {
  const m = g.markets[i % g.markets.length];
  return `${g.away} @ ${g.home} ${g.commence} ${m.book}/${m.key}: ${m.outcomes
    .map((o) => `${o.name} ${o.point ?? ""} ${o.price}`.replace(/\s+/g, " "))
    .join(" | ")}`;
};

/** Distance in "cents" between two American prices (+105 vs -105 = 10). */
const cents = (p: number) => (p > 0 ? p - 100 : p + 100);

const sameTeam = (x: string, y: string) => {
  const a = norm(x);
  const b = norm(y);
  return a === b || (a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a)));
};

const sao = new Map<LeagueKey, GameOdds[]>();
for (const l of leagues) {
  first = true;
  const t0 = Date.now();
  try {
    const games = await scoresAndOddsSite.fetchLeague(l, wanted, { signal, log, polite, now, hoursAhead });
    sao.set(l, games);
    const books = new Set(games.flatMap((g) => g.markets.map((m) => m.book)));
    const keys = new Set(games.flatMap((g) => g.markets.map((m) => m.key)));
    const perGame = games.length ? (games.reduce((s, g) => s + new Set(g.markets.map((m) => m.book)).size, 0) / games.length).toFixed(1) : "0";
    console.log(`\n== ${l}: ${games.length} games, books=${[...books].join(",")} (avg ${perGame}/game), markets=${[...keys].join(",")} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    if (["nfl", "nba", "nhl", "mlb", "wnba"].includes(l)) {
      const odd = [...new Set(games.flatMap((g) => [g.home, g.away]).filter((n) => !n.includes(" ")))];
      if (odd.length) console.log(`  !! unmapped pro team names: ${odd.join(", ")}`);
    }
    for (let i = 0; i < Math.min(3, games.length); i++) console.log("  " + fmt(games[i], i));
  } catch (e) {
    console.log(`\n== ${l}: FAILED ${(e as Error).message}`);
  }
}

// ---- cross-check vs VegasInsider (fetchWebOdds: VI first, so VI's own books win the merge) ----
console.log("\n---- cross-check vs VegasInsider ----");
const vi = await fetchWebOdds(
  {
    leagues,
    targetBook: "fanduel",
    bankroll: 1000,
    kellyMultiplier: 0.25,
    minEv: 0.01,
    maxParlayLegs: 3,
    hoursAhead,
    markets: wanted,
    useClaude: false,
  },
  () => {},
  signal,
);
const VI_BOOKS = new Set(["bet365", "betmgm", "draftkings", "caesars", "fanduel", "hardrockbet", "fanatics"]);
for (const l of leagues) {
  const mine = sao.get(l) ?? [];
  const theirs = vi.games.filter((g) => g.league === l && g.id.startsWith("vi-"));
  let matchedGames = 0;
  let compared = 0;
  let exact = 0;
  let within10 = 0;
  let lineDiff = 0;
  const diffs: string[] = [];
  const signed: Record<string, number[]> = {};
  for (const g of mine) {
    const v = theirs.find(
      (x) => Math.abs(Date.parse(x.commence) - Date.parse(g.commence)) <= 3 * 3600_000 && sameTeam(x.home, g.home) && sameTeam(x.away, g.away),
    );
    if (!v) continue;
    matchedGames++;
    for (const m of g.markets) {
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
        else if (diffs.length < 4) diffs.push(`${g.away}@${g.home} ${m.book}/${m.key} ${o.name} ${o.point ?? ""}: SAO ${o.price} vs VI ${vo.price}`);
      }
    }
  }
  const pct = (n: number) => (compared ? `${((100 * n) / compared).toFixed(0)}%` : "-");
  console.log(
    `${l}: SAO ${mine.length} / VI ${theirs.length} games, matched ${matchedGames}; prices compared ${compared}: exact ${exact} (${pct(exact)}), within 10c ${within10} (${pct(within10)}); different line ${lineDiff}`,
  );
  const bias = Object.entries(signed)
    .map(([b, ds]) => `${b} n=${ds.length} exact=${ds.filter((d) => d === 0).length} meanΔ=${(ds.reduce((s, d) => s + d, 0) / ds.length).toFixed(1)}`)
    .join("; ");
  if (bias) console.log(`  per book: ${bias}`);
  for (const d of diffs) console.log("  diff: " + d);
}
if (vi.warnings.length) console.log("VI warnings: " + vi.warnings.join(" | "));
