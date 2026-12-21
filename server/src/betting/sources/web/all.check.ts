// Live check of ALL public odds web sources together: npx tsx src/betting/sources/web/all.check.ts nfl,nba,nhl,ncaab
import { fetchWebOdds } from "../webOdds.js";
import { buildCard } from "../../engine.js";
const leagues = (process.argv[2] ?? "nfl,nba,nhl,ncaab").split(",") as any;
const t0 = Date.now();
const req = { leagues, hoursAhead: 48, markets: ["h2h", "spreads", "totals"], targetBook: "fanduel", bankroll: 1000, kellyMultiplier: 0.25, minEv: 0.01, maxParlayLegs: 3 } as any;
const r = await fetchWebOdds(req, (m) => console.log(m), new AbortController().signal);
const books = new Set(r.games.flatMap((g) => g.markets.map((m) => m.book)));
const per = r.games.map((g) => new Set(g.markets.map((m) => m.book)).size);
console.log(`\n${((Date.now() - t0) / 1000).toFixed(0)}s  sites: ${r.sitesUsed.join(", ")}`);
console.log(`games: ${r.games.length}  books: ${books.size} [${[...books].sort().join(", ")}]`);
console.log(`avg books/game: ${(per.reduce((a, b) => a + b, 0) / Math.max(1, per.length)).toFixed(1)}  book-markets: ${r.games.reduce((a, g) => a + g.markets.length, 0)}`);
console.log("warnings:", r.warnings);
const card = buildCard({ fetchedAt: new Date().toISOString(), source: "web", games: r.games, warnings: [] }, req);
console.log(`card: valueBets ${card.valueBets.length}, parlays ${card.parlays.bestValue.length}/${card.parlays.safest.length}`);
for (const c of card.valueBets.slice(0, 5)) console.log(`  ${c.game} | ${c.selection} ${c.point ?? ""} @ ${c.americanOdds} | fair ${(c.fairProb * 100).toFixed(1)}% EV ${(c.ev * 100).toFixed(1)}%`);
