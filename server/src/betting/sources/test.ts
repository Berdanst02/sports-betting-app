// Odds sources smoke test.
//   npx tsx src/betting/sources/test.ts nfl nba nhl epl     live fetch (ESPN unless ODDS_API_KEY set) + fixture test
//   npx tsx src/betting/sources/test.ts fixture             only the The Odds API normalizer fixture test
//   flags: --hours=72  --markets=h2h,spreads  --source=auto|web|espn|odds-api

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BetAnalysisRequest, GameOdds, LeagueKey, MarketKey } from "../types.js";
import { fetchOdds } from "./index.js";
import { isLeagueKey } from "./leagues.js";
import { marketsFromEspnOdds, parseAmerican, parseLine } from "./espn.js";
import { normalizeOddsApiEvents, type OddsApiEvent } from "./theOddsApi.js";

function fixtureTest() {
  console.log("\n=== Fixture test: The Odds API normalizer ===");
  const path = fileURLToPath(new URL("./fixtures/theoddsapi-nfl.json", import.meta.url));
  const raw = JSON.parse(readFileSync(path, "utf8")) as OddsApiEvent[];
  const now = Date.parse("2026-12-20T18:00:00Z");
  const games = normalizeOddsApiEvents(raw, "nfl", { markets: ["h2h", "spreads", "totals"], hoursAhead: 72, now });

  // started game and game beyond 72h are filtered out
  assert.equal(games.length, 2, "2 of 4 events are in window");
  const [g1, g2] = games;
  assert.equal(g1.id, "bda33adca828c09dc3cac3a856aef176");
  assert.equal(g1.home, "Minnesota Vikings");
  assert.equal(g1.away, "Detroit Lions");
  assert.equal(g1.sport, "football");
  assert.equal(g1.commence, "2026-12-21T01:20:00.000Z");
  // 4 books x 3 markets - betmgm totals + betfair h2h only (h2h_lay dropped) = 3+3+2+3+1
  assert.equal(g1.markets.length, 12);
  assert.ok(!g1.markets.some((m) => (m.key as string) === "h2h_lay"));
  const pinSpread = g1.markets.find((m) => m.book === "pinnacle" && m.key === "spreads")!;
  assert.deepEqual(pinSpread.outcomes, [
    { name: "Detroit Lions", price: -104, point: 3.5 },
    { name: "Minnesota Vikings", price: -112, point: -3.5 },
  ]);
  assert.equal(pinSpread.bookTitle, "Pinnacle");
  const fdH2h = g1.markets.find((m) => m.book === "fanduel" && m.key === "h2h")!;
  assert.ok(fdH2h.outcomes.every((o) => o.point === undefined), "h2h has no point");
  assert.ok(fdH2h.outcomes.every((o) => o.name === g1.home || o.name === g1.away), "names match home/away");
  const dkTot = g1.markets.find((m) => m.book === "draftkings" && m.key === "totals")!;
  assert.deepEqual(dkTot.outcomes.map((o) => o.name), ["Over", "Under"]);
  assert.equal(g2.home, "Kansas City Chiefs");
  assert.equal(g2.markets.length, 9);

  // market filter
  const onlyH2h = normalizeOddsApiEvents(raw, "nfl", { markets: ["h2h"], hoursAhead: 72, now });
  assert.ok(onlyH2h.every((g) => g.markets.every((m) => m.key === "h2h")));
  assert.equal(onlyH2h[0].markets.length, 5);
  // window filter
  assert.equal(normalizeOddsApiEvents(raw, "nfl", { markets: ["h2h"], hoursAhead: 12, now }).length, 1);

  // ESPN parser on a captured soccer pickcenter-style object
  const stats = { assumedJuice: 0, soccerNoDraw: 0 };
  const epl = marketsFromEspnOdds(
    {
      provider: { id: "100", name: "DraftKings" },
      details: "CHE +105",
      overUnder: 3.5,
      spread: -0.5,
      overOdds: 130,
      underOdds: -160,
      awayTeamOdds: { moneyLine: 230, spreadOdds: -135 },
      homeTeamOdds: { moneyLine: 105, spreadOdds: 100 },
      drawOdds: { moneyLine: 290 },
    },
    { home: "Chelsea", away: "Aston Villa", homeAbbr: "CHE", awayAbbr: "AVL" },
    "soccer",
    ["h2h", "spreads", "totals"],
    stats,
  );
  assert.deepEqual(epl.find((m) => m.key === "h2h")!.outcomes, [
    { name: "Chelsea", price: 105 },
    { name: "Aston Villa", price: 230 },
    { name: "Draw", price: 290 },
  ]);
  assert.deepEqual(epl.find((m) => m.key === "spreads")!.outcomes, [
    { name: "Chelsea", price: 100, point: -0.5 },
    { name: "Aston Villa", price: -135, point: 0.5 },
  ]);
  assert.equal(stats.assumedJuice, 0);
  // missing juice -> -110 + counted
  const s2 = { assumedJuice: 0, soccerNoDraw: 0 };
  const nfl = marketsFromEspnOdds(
    { provider: { name: "ESPN BET" }, details: "MIN -3.5", overUnder: 47.5 },
    { home: "Minnesota Vikings", away: "Detroit Lions", homeAbbr: "MIN", awayAbbr: "DET" },
    "football",
    ["h2h", "spreads", "totals"],
    s2,
  );
  assert.equal(nfl[0].book, "espnbet");
  assert.deepEqual(nfl.find((m) => m.key === "spreads")!.outcomes, [
    { name: "Minnesota Vikings", price: -110, point: -3.5 },
    { name: "Detroit Lions", price: -110, point: 3.5 },
  ]);
  assert.equal(s2.assumedJuice, 2);
  assert.equal(parseAmerican("EVEN"), 100);
  assert.equal(parseAmerican("+105"), 105);
  assert.equal(parseAmerican("OFF"), undefined);
  assert.equal(parseLine("o47.5"), 47.5);
  assert.equal(parseLine("u6.5"), 6.5);

  console.log(`OK - ${games.length} games, books: ${[...new Set(games.flatMap((g) => g.markets.map((m) => m.book)))].join(", ")}`);
  console.log("sample:", JSON.stringify(g1.markets.filter((m) => m.book === "pinnacle"), null, 0));
}

function summarize(league: LeagueKey, games: GameOdds[]) {
  const gs = games.filter((g) => g.league === league);
  console.log(`\n--- ${league.toUpperCase()}: ${gs.length} game(s) with odds ---`);
  if (!gs.length) return;
  const books = [...new Set(gs.flatMap((g) => g.markets.map((m) => m.book)))];
  console.log(`books seen: ${books.join(", ")}`);
  for (const g of gs) {
    const byKey: Record<string, number> = {};
    for (const m of g.markets) byKey[m.key] = (byKey[m.key] ?? 0) + 1;
    // consistency: h2h/spreads outcome names must match home/away (or Draw)
    const bad = g.markets
      .filter((m) => m.key !== "totals")
      .flatMap((m) => m.outcomes)
      .filter((o) => o.name !== g.home && o.name !== g.away && o.name !== "Draw");
    console.log(
      `  ${g.commence}  ${g.away} @ ${g.home}  markets: ${Object.entries(byKey).map(([k, v]) => `${k}x${v}`).join(" ") || "none"}` +
        (bad.length ? `  !! NAME MISMATCH: ${bad.map((o) => o.name).join(",")}` : ""),
    );
  }
  console.log("sample:", JSON.stringify(gs[0], null, 1));
}

async function main() {
  const args = process.argv.slice(2);
  const flags = Object.fromEntries(args.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=") as [string, string]));
  const names = args.filter((a) => !a.startsWith("--"));
  if (names.includes("fixture")) return fixtureTest();

  const leagues = names.filter(isLeagueKey);
  const bad = names.filter((n) => !isLeagueKey(n));
  if (bad.length) console.warn(`ignoring unknown league(s): ${bad.join(", ")}`);
  const req: BetAnalysisRequest = {
    leagues: leagues.length ? leagues : ["nfl", "nba", "nhl", "epl"],
    targetBook: "fanduel",
    bankroll: 1000,
    kellyMultiplier: 0.25,
    minEv: 0.01,
    maxParlayLegs: 3,
    hoursAhead: Number(flags.hours ?? 72),
    markets: (flags.markets?.split(",") as MarketKey[]) ?? ["h2h", "spreads", "totals"],
    useClaude: false,
    oddsSource: (flags.source as BetAnalysisRequest["oddsSource"]) ?? "auto",
  };
  const t0 = Date.now();
  const snap = await fetchOdds(req, (m) => console.log(m), AbortSignal.timeout(90_000));
  console.log(`\n=== ${snap.source} snapshot @ ${snap.fetchedAt} (${Date.now() - t0}ms): ${snap.games.length} game(s) ===`);
  if (snap.quota) console.log("quota:", snap.quota);
  for (const l of req.leagues) summarize(l, snap.games);
  console.log("\nwarnings:");
  for (const w of snap.warnings) console.log("  - " + w);
  fixtureTest();
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
