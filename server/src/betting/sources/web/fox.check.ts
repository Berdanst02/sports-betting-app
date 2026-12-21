// Live check: npx tsx src/betting/sources/web/fox.check.ts [nfl,nba,nhl,ncaab]
// Fetches FOX Sports betting pages, prints a summary, then cross-checks the single FOX line against every
// VegasInsider book (parseVegasInsider via fetchWebOdds) to see which book, if any, FOX mirrors.
import type { GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { fetchWebOdds, sleep } from "../webOdds.js";
import { foxSite } from "./fox.js";

const leagues = (process.argv[2]?.split(",") ?? ["nfl", "nba", "nhl", "ncaab"]) as LeagueKey[];
const wanted: MarketKey[] = ["h2h", "spreads", "totals"];
const signal = AbortSignal.timeout(180_000);
const now = Date.now();
const hoursAhead = 72;
let first = true;
const ctx = {
  signal,
  log: (m: string) => console.log(m),
  polite: async () => {
    if (!first) await sleep(1600, signal);
    first = false;
  },
  now,
  hoursAhead,
};

const fox: GameOdds[] = [];
for (const l of leagues) {
  try {
    const g = await foxSite.fetchLeague(l, wanted, ctx);
    fox.push(...g);
    const books = new Set(g.flatMap((x) => x.markets.map((m) => m.book)));
    const mk = new Set(g.flatMap((x) => x.markets.map((m) => m.key)));
    console.log(`\n== ${l}: ${g.length} games, books=[${[...books]}], markets=[${[...mk]}]`);
    for (const x of g.slice(0, 3))
      console.log(
        `  ${x.away} @ ${x.home} ${x.commence} :: ` +
          x.markets.map((m) => `${m.key} ${m.outcomes.map((o) => `${o.name.split(" ").pop()} ${o.point ?? ""} ${o.price}`).join(" / ")}`).join(" | "),
      );
  } catch (e) {
    console.log(`== ${l}: ERROR ${(e as Error).message}`);
  }
}

await sleep(1600, signal);
const vi = await fetchWebOdds(
  { leagues, hoursAhead, markets: wanted } as any,
  () => {},
  signal,
);
const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const same = (a: string, b: string) => n(a) === n(b) || n(a).includes(n(b)) || n(b).includes(n(a));
const stats = new Map<string, { n: number; exact: number; c10: number; lineEq: number }>();
let matchedGames = 0;
for (const f of fox) {
  const v = vi.games.find(
    (g) => g.league === f.league && Math.abs(Date.parse(g.commence) - Date.parse(f.commence)) < 3 * 3600_000 && (same(g.home, f.home) || same(g.away, f.away)),
  );
  if (!v) {
    console.log(`  unmatched: ${f.league} ${f.away} @ ${f.home} ${f.commence}`);
    continue;
  }
  matchedGames++;
  if (matchedGames <= 4) {
    const fmt = (g: GameOdds, book: string) =>
      g.markets.filter((m) => m.book === book).map((m) => `${m.key} ${m.outcomes.map((o) => `${o.point ?? ""}@${o.price}`).join("/")}`).join("  ");
    console.log(`  ${f.away} @ ${f.home}\n    FOX ${fmt(f, f.markets[0]?.book)}\n    DK  ${fmt(v, "draftkings")}\n    FD  ${fmt(v, "fanduel")}`);
  }
  for (const fm of f.markets) {
    for (const vm of v.markets.filter((m) => m.key === fm.key)) {
      const s = stats.get(vm.book) ?? { n: 0, exact: 0, c10: 0, lineEq: 0 };
      // map outcomes by role: home/away/Over/Under
      const role = (g: GameOdds, name: string) => (name === g.home ? "H" : name === g.away ? "A" : name);
      for (const fo of fm.outcomes) {
        const vo = vm.outcomes.find((o) => role(v, o.name) === role(f, fo.name));
        if (!vo) continue;
        s.n++;
        if (fo.point === vo.point) s.lineEq++;
        if (fo.point === vo.point && fo.price === vo.price) s.exact++;
        if (fo.point === vo.point && Math.abs(fo.price - vo.price) <= 10) s.c10++;
      }
      stats.set(vm.book, s);
    }
  }
}
console.log(`\nVI/AN: ${vi.games.length} games; warnings: ${vi.warnings.join("; ") || "none"}`);
console.log(`Cross-check vs VegasInsider/Action Network: ${matchedGames}/${fox.length} FOX games matched (sites: ${vi.sitesUsed})`);
for (const [b, s] of [...stats].sort((a, b) => b[1].exact / b[1].n - a[1].exact / a[1].n))
  console.log(
    `  ${b.padEnd(12)} prices=${s.n} sameLine=${s.lineEq} exact=${s.exact} (${((100 * s.exact) / s.n).toFixed(0)}%) within10c=${s.c10} (${((100 * s.c10) / s.n).toFixed(0)}%)`,
  );
