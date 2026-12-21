// Debug: show every book's prices for games matching a text: npx tsx src/betting/sources/web/game.check.ts ncaab "Iowa State"
import { fetchWebOdds } from "../webOdds.js";
const [lg, q] = process.argv.slice(2);
const r = await fetchWebOdds({ leagues: [lg], hoursAhead: 48, markets: ["h2h", "spreads", "totals"] } as any, () => {}, new AbortController().signal);
for (const g of r.games.filter((g) => `${g.home} ${g.away}`.includes(q))) {
  console.log(`${g.id} ${g.away} @ ${g.home} ${g.commence}`);
  for (const m of g.markets.sort((a, b) => a.key.localeCompare(b.key)))
    console.log(`  ${m.key.padEnd(8)} ${m.book.padEnd(18)} ${m.outcomes.map((o) => `${o.name} ${o.point ?? ""} ${o.price}`).join(" | ")}`);
}
