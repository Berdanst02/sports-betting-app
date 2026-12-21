// npx tsx --test src/betting/sources/web/merge.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameTeam, mergeGames } from "../webOdds.js";

test("sameTeam", () => {
  assert.ok(sameTeam("Iowa State Cyclones", "Iowa State"));
  assert.ok(sameTeam("Kansas City Chiefs", "Chiefs"));
  assert.ok(sameTeam("Miami (FL) Hurricanes", "Miami (FL)"));
  assert.ok(sameTeam("St. John's Red Storm", "St John's"));
  assert.ok(sameTeam("LA Clippers", "Los Angeles Clippers"));
  assert.ok(sameTeam("Michigan St. Spartans", "Michigan State"));
  assert.ok(!sameTeam("East Carolina Pirates", "Eastate Carolina"));
  assert.ok(!sameTeam("LA Clippers", "Los Angeles Lakers"));
  assert.ok(!sameTeam("Northern Arizona Lumberjacks", "Arizona"));
  assert.ok(!sameTeam("Northern Arizona Lumberjacks", "Arizona Wildcats"));
  assert.ok(!sameTeam("Iowa State Cyclones", "Iowa"));
  assert.ok(!sameTeam("Iowa Hawkeyes", "Iowa State Cyclones"));
});

test("mergeGames needs both teams and handles swaps", () => {
  const t = "2026-12-21T23:00:00Z";
  const g = (id: string, home: string, away: string, book: string, hp: number, ap: number) => ({
    id, league: "ncaab" as const, sport: "basketball" as const, commence: t, home, away,
    markets: [{ book, key: "h2h" as const, outcomes: [{ name: home, price: hp }, { name: away, price: ap }] }],
  });
  const base = [g("a", "Iowa State Cyclones", "Northern Arizona Lumberjacks", "fanduel", -20000, 3000)];
  // different game sharing a substring: must NOT merge
  mergeGames(base, [g("b", "Arizona Wildcats", "Northern Colorado", "betmgm", -130, 110)]);
  assert.equal(base.length, 2);
  assert.equal(base[0].markets.length, 1);
  // same game listed home/away swapped: merges with correct names
  mergeGames(base, [g("c", "Northern Arizona", "Iowa State", "draftkings", 2500, -15000)]);
  const dk = base[0].markets.find((m) => m.book === "draftkings")!;
  assert.deepEqual(dk.outcomes.find((o) => o.name === "Iowa State Cyclones")!.price, -15000);
});

import { dropOutliers } from "../webOdds.js";
test("dropOutliers removes a moneyline far from all other books", () => {
  const mk = (book: string, hp: number, ap: number) => ({ book, key: "h2h" as const, outcomes: [{ name: "H", price: hp }, { name: "A", price: ap }] });
  const g = { id: "x", league: "ncaab" as const, sport: "basketball" as const, commence: "2026-12-21T23:00:00Z", home: "H", away: "A",
    markets: [mk("a", -5000, 1800), mk("b", -6000, 2000), mk("c", -4000, 1500), mk("bad", 110, -130)] };
  const d = dropOutliers([g]);
  assert.equal(d.length, 1);
  assert.deepEqual(g.markets.map((m) => m.book), ["a", "b", "c"]);
});
