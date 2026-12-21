// Per extra site: count games where a book's moneyline favorite contradicts its own spread favorite (|spread| >= 4).
//   npx tsx src/betting/sources/web/sanity2.check.ts ncaab
import { EXTRA_SITES } from "./index.js";
const lg = (process.argv[2] ?? "ncaab") as any;
const ctx = { signal: new AbortController().signal, log: () => {}, polite: () => new Promise<void>((r) => setTimeout(r, 1200)), now: Date.now(), hoursAhead: 36 };
for (const site of EXTRA_SITES) {
  if (!site.leagues.includes(lg)) continue;
  try {
    const games = await site.fetchLeague(lg, ["h2h", "spreads"], ctx);
    let n = 0, bad = 0; const ex: string[] = [];
    for (const g of games) {
      const byBook = new Map<string, any>();
      for (const m of g.markets) byBook.set(`${m.book}|${m.key}`, m);
      for (const m of g.markets) {
        if (m.key !== "h2h") continue;
        const sp = byBook.get(`${m.book}|spreads`); if (!sp) continue;
        const sh = sp.outcomes.find((o: any) => o.name === g.home)?.point; if (sh == null || Math.abs(sh) < 4) continue;
        const h = m.outcomes.find((o: any) => o.name === g.home)?.price, a = m.outcomes.find((o: any) => o.name === g.away)?.price;
        n++;
        if (h == null || a == null) continue;
        if ((h < a) !== (sh < 0)) { bad++; if (ex.length < 3) ex.push(`${g.away} @ ${g.home} ${m.book} ML ${a}/${h} sp ${sh}`); }
      }
    }
    console.log(`${site.name}: games ${games.length}, checked ${n}, mismatches ${bad}`); ex.forEach((e) => console.log("   " + e));
  } catch (e) { console.log(`${site.name}: ERR ${(e as Error).message}`); }
}
