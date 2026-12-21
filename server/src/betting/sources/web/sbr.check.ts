// Live check for the SportsbookReview site module + cross-check against VegasInsider (via fetchWebOdds).
//   npx tsx src/betting/sources/web/sbr.check.ts [leagues...] [--extra=N]   (default: nfl nba nhl ncaab epl; N = extra day/week pages)
//   npx tsx src/betting/sources/web/sbr.check.ts --fixture          (parse the saved fixture only, no network)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BetAnalysisRequest, GameOdds, LeagueKey, MarketKey } from "../../types.js";
import { fetchWebOdds, norm, sleep } from "../webOdds.js";
import { parseSbrPage, sbrOptions, sbrSite, sbrToGameOdds } from "./sbr.js";

const WANTED: MarketKey[] = ["h2h", "spreads", "totals"];
const HOURS = 72;
const GAP = 1500;

const line = (g: GameOdds, i: number) => {
  const m = g.markets[i];
  if (!m) return "";
  return `${g.away} @ ${g.home} ${g.commence} | ${m.book} ${m.key}: ${m.outcomes
    .map((o) => `${o.name} ${o.point ?? ""} ${o.price > 0 ? "+" : ""}${o.price}`)
    .join(" / ")}`;
};

function summary(label: string, games: GameOdds[]) {
  const books = [...new Set(games.flatMap((g) => g.markets.map((m) => m.book)))].sort();
  const n = games.reduce((s, g) => s + g.markets.length, 0);
  console.log(`${label}: ${games.length} game(s), ${books.length} book(s) [${books.join(", ")}], ${n} market(s)`);
  const step = Math.max(1, Math.floor(n / 3));
  const flat = games.flatMap((g) => g.markets.map((_, i) => [g, i] as const));
  for (let k = 0; k < 3 && k * step < flat.length; k++) console.log("   ", line(flat[k * step][0], flat[k * step][1]));
}

const sameTeam = (x: string, y: string) => {
  const a = norm(x);
  const b = norm(y);
  return a === b || (a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a)));
};

function crossCheck(sbr: GameOdds[], ref: GameOdds[]) {
  let exact = 0, close = 0, total = 0, lineDiff = 0;
  const diffs: string[] = [];
  for (const s of sbr) {
    const r = ref.find(
      (g) => Math.abs(Date.parse(g.commence) - Date.parse(s.commence)) <= 3 * 3600_000 && sameTeam(g.home, s.home) && sameTeam(g.away, s.away),
    );
    if (!r) continue;
    for (const m of s.markets) {
      const rm = r.markets.find((x) => x.book === m.book && x.key === m.key);
      if (!rm) continue;
      for (const o of m.outcomes) {
        const name = o.name === s.home ? r.home : o.name === s.away ? r.away : o.name;
        const ro = rm.outcomes.find((x) => x.name === name);
        if (!ro) continue;
        if (o.point !== ro.point) {
          lineDiff++;
          continue;
        }
        total++;
        const d = Math.abs(toCents(o.price) - toCents(ro.price));
        if (d === 0) exact++;
        else if (d <= 10) close++;
        if (d > 0 && diffs.length < 6) diffs.push(`${m.book} ${m.key} ${o.name} ${o.point ?? ""}: sbr ${o.price} vs vi ${ro.price}`);
      }
    }
  }
  console.log(
    `   cross-check vs VegasInsider/web: ${total} same-line price(s): ${exact} exact, ${close} within 10c, ${total - exact - close} off;` +
      ` ${lineDiff} outcome(s) on a different line`,
  );
  for (const d of diffs) console.log("     diff:", d);
}

// American odds on a continuous "cents" scale (-110 -> -10, +120 -> 20) so -105 vs +105 is 10 cents apart.
const toCents = (p: number) => (p >= 100 ? p - 100 : p + 100);

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--fixture")) {
    const path = fileURLToPath(new URL("../fixtures/sbr-nfl.html", import.meta.url));
    const page = parseSbrPage(readFileSync(path, "utf8"));
    console.log(`fixture: market=${page.market} week=${page.week} region=${page.region} rows=${page.games.length}`);
    summary("fixture nfl (no time filter)", sbrToGameOdds([page], "nfl", WANTED));
    return;
  }
  const leagues = (args.filter((a) => !a.startsWith("--")).length ? args.filter((a) => !a.startsWith("--")) : ["nfl", "nba", "nhl", "ncaab", "epl"]) as LeagueKey[];
  const ex = args.find((a) => a.startsWith("--extra="));
  if (ex) sbrOptions.maxExtraPages = Number(ex.slice(8));
  const signal = new AbortController().signal;
  let first = true;
  let requests = 0;
  const polite = async () => {
    if (!first) await sleep(GAP, signal);
    first = false;
    requests++;
  };
  for (const league of leagues) {
    const before = requests;
    const now = Date.now();
    const games = await sbrSite.fetchLeague(league, WANTED, { signal, log: (m) => console.log("  " + m), polite, now, hoursAhead: HOURS });
    console.log(`\n== ${league} (${requests - before} SBR request(s))`);
    summary("  SBR", games);
    if (!games.length) continue;
    await sleep(GAP, signal);
    const req = { leagues: [league], markets: WANTED, hoursAhead: HOURS } as unknown as BetAnalysisRequest;
    const ref = await fetchWebOdds(req, () => {}, signal);
    summary(`  ref (${ref.sitesUsed.join("+") || "none"})`, ref.games);
    crossCheck(games, ref.games);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
