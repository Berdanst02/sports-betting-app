// Live check: npx tsx src/betting/sources/web/covers.check.ts [nfl,nba,nhl,ncaab,ncaaf,epl]
// Runs coversSite per league (odds page + teams page, cached), prints a summary, then cross-checks prices against
// VegasInsider (one page per US league, parseVegasInsider) for books present in both.
import type { GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { parseAmerican, parseLine } from "../espn.js";
import { getPage, parseVegasInsider, sleep } from "../webOdds.js";
import { coversSite } from "./covers.js";

const leagues = (process.argv[2]?.split(",") ?? ["nfl", "nba", "nhl", "ncaab", "ncaaf", "epl"]) as LeagueKey[];
const wanted: MarketKey[] = ["h2h", "spreads", "totals"];
const signal = AbortSignal.timeout(240_000);
const now = Date.now();
const hoursAhead = 168;
let first = true;
const polite = async () => {
  if (!first) await sleep(1600, signal);
  first = false;
};
const ctx = { signal, log: (m: string) => console.log(m), polite, now, hoursAhead };
const VI_SLUG: Partial<Record<LeagueKey, string>> = { nfl: "nfl", ncaaf: "college-football", nba: "nba", ncaab: "college-basketball", nhl: "nhl" };

const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const same = (a: string, b: string) => n(a) === n(b) || (n(a).length > 3 && n(b).length > 3 && (n(a).includes(n(b)) || n(b).includes(n(a))));
const etToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(now)); // YYYY-MM-DD

function viCell(cell: string): { price?: number; point?: number } {
  const ml = /class="data-moneyline">\s*([^<]+?)\s*</.exec(cell)?.[1];
  if (ml) return { price: parseAmerican(ml) };
  const val = /class="data-value">\s*([^<]+?)\s*</.exec(cell)?.[1];
  const odds = /class="data-odds">\s*([^<]+?)\s*</.exec(cell)?.[1];
  return { price: parseAmerican(odds), point: val ? parseLine(val) : undefined };
}

const total = { n: 0, exact: 0, c10: 0, lineDiff: 0 };
for (const l of leagues) {
  let cv: GameOdds[] = [];
  try {
    cv = await coversSite.fetchLeague(l, wanted, ctx);
  } catch (e) {
    console.log(`== ${l}: ERROR ${(e as Error).message}`);
    continue;
  }
  const books = new Set(cv.flatMap((x) => x.markets.map((m) => m.book)));
  const mk = new Set(cv.flatMap((x) => x.markets.map((m) => m.key)));
  console.log(`\n== ${l}: ${cv.length} games, ${books.size} books=[${[...books]}], markets=[${[...mk]}]`);
  for (const x of cv.slice(0, 3)) {
    const fd = x.markets.filter((m) => m.book === (books.has("fanduel") ? "fanduel" : x.markets[0]?.book));
    console.log(
      `  ${x.away} @ ${x.home} ${x.commence} [${new Set(x.markets.map((m) => m.book)).size} books] ${fd[0]?.bookTitle}: ` +
        fd.map((m) => `${m.key} ${m.outcomes.map((o) => `${o.name.split(" ").pop()} ${o.point ?? ""} ${o.price}`).join(" / ")}`).join(" | "),
    );
  }

  const slug = VI_SLUG[l];
  if (!slug || !cv.length) continue;
  await polite();
  let vi;
  try {
    vi = parseVegasInsider((await getPage(`https://www.vegasinsider.com/${slug}/odds/las-vegas/?date=${etToday}`, signal)).text);
  } catch (e) {
    console.log(`  VI ERROR ${(e as Error).message}`);
    continue;
  }
  const per = new Map<string, { n: number; exact: number; c10: number; lineDiff: number }>();
  let matched = 0;
  for (const c of cv) {
    const v = vi.find((g) => Math.abs(Date.parse(g.commence) - Date.parse(c.commence)) < 3 * 3600_000 && same(g.home, c.home) && same(g.away, c.away));
    if (!v) continue;
    matched++;
    for (const m of c.markets) {
      const cell = v.cells.get(m.book)?.[m.key];
      if (!cell) continue;
      const [a, h] = cell.map(viCell);
      const st = per.get(m.book) ?? { n: 0, exact: 0, c10: 0, lineDiff: 0 };
      per.set(m.book, st);
      const pairs: [number | undefined, number | undefined, number | undefined, number | undefined][] =
        m.key === "totals"
          ? [[m.outcomes[0].price, m.outcomes[0].point, a.price, a.point], [m.outcomes[1].price, m.outcomes[1].point, h.price, h.point]]
          : [[m.outcomes[0].price, m.outcomes[0].point, h.price, h.point], [m.outcomes[1].price, m.outcomes[1].point, a.price, a.point]];
      for (const [cp, cpt, vp, vpt] of pairs) {
        if (cp == null || vp == null) continue;
        if (cpt != null && vpt != null && Math.abs(Math.abs(cpt) - Math.abs(vpt)) > 1e-9) {
          st.lineDiff++;
          continue; // different line -> price not comparable
        }
        st.n++;
        const cents = Math.abs((cp < 0 ? cp + 100 : cp - 100) - (vp < 0 ? vp + 100 : vp - 100));
        if (cp === vp) st.exact++;
        if (cents <= 10) st.c10++;
      }
    }
  }
  console.log(`  VegasInsider ${etToday}: ${vi.length} games, ${matched} matched`);
  for (const [b, s] of per) {
    console.log(`    ${b.padEnd(11)} prices ${s.n}: exact ${s.exact} (${Math.round((100 * s.exact) / (s.n || 1))}%), <=10c ${s.c10}, different line ${s.lineDiff}`);
    total.n += s.n;
    total.exact += s.exact;
    total.c10 += s.c10;
    total.lineDiff += s.lineDiff;
  }
}
console.log(`\nTOTAL vs VegasInsider: ${total.n} comparable prices, exact ${total.exact}, within 10c ${total.c10}, ${total.lineDiff} on a different line`);
