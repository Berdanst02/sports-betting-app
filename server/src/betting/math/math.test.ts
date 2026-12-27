// Run: npx tsx --test src/betting/math/math.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BetAnalysisRequest, BetCandidate, BookMarket, GameOdds, OddsSnapshot } from "../types.js";
import {
  americanToDecimal,
  americanToImplied,
  decimalToAmerican,
  devig,
  devigAmerican,
  expectedValue,
  kellyFraction,
  overround,
  shinZ,
  type DevigMethod,
} from "./odds.js";
import {
  fairSpreadFromProb,
  keyNumbersCrossed,
  normalCdf,
  normalInv,
  poissonOverProb,
  spreadCoverProb,
  totalOverProb,
  translateSpreadProb,
  translateTotalProb,
  winProbFromSpread,
} from "./models.js";
import { bookEntry, consensusFair } from "./consensus.js";
import { bestValueParlays, MAX_PARLAY_LEG_PROB, payoutLadder, priceParlay, safestParlays, topProbParlays } from "./parlays.js";
import { buildCard, buildParlayLists, targetBooksOf } from "../engine.js";

const close = (a: number, b: number, tol = 1e-4, msg?: string) =>
  assert.ok(Math.abs(a - b) <= tol, msg ?? `expected ${a} ~= ${b} (tol ${tol})`);

const METHODS: DevigMethod[] = ["multiplicative", "additive", "power", "shin"];

// ---------------------------------------------------------------- odds.ts
test("odds conversions", () => {
  close(americanToImplied(-110), 0.5238, 1e-4);
  close(americanToImplied(150), 0.4, 1e-12);
  close(americanToDecimal(-110), 1.909090909, 1e-8);
  close(americanToDecimal(150), 2.5, 1e-12);
  assert.equal(decimalToAmerican(2.5), 150);
  assert.equal(decimalToAmerican(1.909090909), -110);
  assert.equal(decimalToAmerican(2.0), 100);
  assert.equal(decimalToAmerican(americanToDecimal(-250)), -250);
  close(overround([americanToImplied(-110), americanToImplied(-110)]), 0.047619, 1e-6);
  assert.throws(() => americanToDecimal(50));
});

test("de-vig -110/-110 gives 0.5/0.5 for every method", () => {
  for (const m of METHODS) {
    const p = devigAmerican([-110, -110], m);
    close(p[0]!, 0.5, 1e-9, m);
    close(p[1]!, 0.5, 1e-9, m);
  }
});

test("de-vig outputs sum to 1 for 2-way and 3-way markets", () => {
  for (const m of METHODS) {
    for (const prices of [[-300, 250], [-150, 130], [140, 230, 210], [-200, 450, 600]]) {
      const p = devigAmerican(prices, m);
      close(p.reduce((a, b) => a + b, 0), 1, 1e-9, `${m} ${prices}`);
      assert.ok(p.every((x) => x > 0 && x < 1));
    }
  }
});

test("favourite-longshot correction: power & Shin give the favourite more than multiplicative", () => {
  const mult = devigAmerican([-300, 250], "multiplicative");
  const pow = devigAmerican([-300, 250], "power");
  const shin = devigAmerican([-300, 250], "shin");
  close(mult[0]!, 0.75 / (0.75 + 1 / 3.5), 1e-12);
  assert.ok(pow[0]! > mult[0]!, `power ${pow[0]} > mult ${mult[0]}`);
  assert.ok(shin[0]! > mult[0]!, `shin ${shin[0]} > mult ${mult[0]}`);
  // only slightly higher (well under 2 points)
  assert.ok(pow[0]! - mult[0]! < 0.02 && shin[0]! - mult[0]! < 0.02);
  // Shin z is a small positive number for a normal margin
  const z = shinZ([0.75, 1 / 3.5]);
  assert.ok(z > 0 && z < 0.1, `z=${z}`);
  // no overround -> methods are identity
  const fair = devig([0.7, 0.3], "shin");
  close(fair[0]!, 0.7, 1e-12);
});

test("EV and Kelly known values", () => {
  close(expectedValue(0.5, 2.1), 0.05, 1e-12);
  close(kellyFraction(0.55, 2.0), 0.1, 1e-12); // (1*0.55 - 0.45)/1
  close(kellyFraction(0.4, 3.0), 0.1, 1e-12); // (2*0.4 - 0.6)/2
  assert.equal(kellyFraction(0.5, americanToDecimal(-110)), 0); // -EV clamps to 0
  close(kellyFraction(0.6, 1.8), (0.8 * 0.6 - 0.4) / 0.8, 1e-12);
});

// ---------------------------------------------------------------- models.ts
test("normal CDF known values (<= 1e-7)", () => {
  close(normalCdf(0), 0.5, 1e-12);
  close(normalCdf(1), 0.8413447460685429, 1e-9);
  close(normalCdf(-1), 0.15865525393145707, 1e-9);
  close(normalCdf(1.96), 0.9750021048517795, 1e-9);
  close(normalCdf(-2.5), 0.006209665325776132, 1e-10);
  close(normalCdf(3), 0.9986501019683699, 1e-9);
  for (const p of [0.001, 0.02, 0.3, 0.5, 0.77, 0.99]) close(normalCdf(normalInv(p)), p, 1e-10);
  close(normalInv(0.975), 1.959963984540054, 1e-8);
});

test("spread model: cover prob, translation monotonicity, win prob", () => {
  // fair -3, cover at -3 is 50%, at -3.5 less, at -2.5 more
  close(spreadCoverProb(-3, -3, 13.5), 0.5, 1e-12);
  assert.ok(spreadCoverProb(-3, -3.5, 13.5) < 0.5);
  assert.ok(spreadCoverProb(-3, -2.5, 13.5) > 0.5);
  close(fairSpreadFromProb(spreadCoverProb(-6.5, -3, 13.5), -3, 13.5), -6.5, 1e-7);
  // translating to a worse number (more points to lay) must strictly decrease the prob
  let prev = 1;
  for (const pt of [-1, -2, -3, -3.5, -4, -6, -7, -7.5, -10]) {
    const p = translateSpreadProb("nfl", 0.55, -3, pt)!;
    assert.ok(p < prev, `monotone at ${pt}`);
    prev = p;
  }
  close(translateSpreadProb("nfl", 0.5, -3, -3.5)!, normalCdf(-0.5 / 13.5), 1e-9);
  // round trip
  close(translateSpreadProb("nba", translateSpreadProb("nba", 0.62, -5, -7)!, -7, -5)!, 0.62, 1e-9);
  // pick'em is 50%, favourite > 50%
  close(winProbFromSpread(0, 13.5), 0.5, 1e-12);
  assert.ok(winProbFromSpread(-7, 13.5) > 0.65 && winProbFromSpread(-7, 13.5) < 0.72);
  // key numbers
  assert.deepEqual(keyNumbersCrossed("nfl", -3, -3.5), [3]);
  assert.deepEqual(keyNumbersCrossed("nfl", 2.5, 3.5), [3]);
  assert.deepEqual(keyNumbersCrossed("nfl", -4, -5), []);
  assert.deepEqual(keyNumbersCrossed("nba", -3, -3.5), []);
});

test("totals model: normal and Poisson translation", () => {
  close(totalOverProb(47.5, 47.5, 10), 0.5, 1e-12);
  assert.ok(translateTotalProb("nfl", 0.5, 47.5, 48.5)! < 0.5);
  assert.ok(translateTotalProb("nfl", 0.5, 47.5, 46.5)! > 0.5);
  // Poisson: higher line -> lower over prob
  assert.ok(poissonOverProb(6, 6.5) < poissonOverProb(6, 5.5));
  const p = translateTotalProb("nhl", 0.52, 6.5, 5.5)!;
  assert.ok(p > 0.52 && p < 0.8, `nhl translate ${p}`);
  close(translateTotalProb("epl", translateTotalProb("epl", 0.55, 2.5, 3.5)!, 3.5, 2.5)!, 0.55, 1e-6);
  // soccer Asian handicap translation monotone
  const a = translateSpreadProb("epl", 0.5, -0.5, -1.5, 2.8)!;
  const b = translateSpreadProb("epl", 0.5, -0.5, 0.5, 2.8)!;
  assert.ok(a < 0.5 && b > 0.5);
  assert.equal(translateSpreadProb("epl", 0.5, -0.25, -0.75, 2.8), null);
});

// ---------------------------------------------------------------- fixtures
const NOW = new Date("2026-12-20T12:00:00Z");
const KICK = new Date(NOW.getTime() + 24 * 3600_000).toISOString();

function mk(book: string, home: string, away: string, h2h: [number, number], spread: [number, number, number], total: [number, number, number]): BookMarket[] {
  return [
    { book, key: "h2h", outcomes: [{ name: home, price: h2h[0] }, { name: away, price: h2h[1] }] },
    {
      book,
      key: "spreads",
      outcomes: [
        { name: home, price: spread[1], point: spread[0] },
        { name: away, price: spread[2], point: -spread[0] },
      ],
    },
    {
      book,
      key: "totals",
      outcomes: [
        { name: "Over", price: total[1], point: total[0] },
        { name: "Under", price: total[2], point: total[0] },
      ],
    },
  ];
}

const HOME = "Kansas City Chiefs";
const AWAY = "New England Patriots";
const OTHER_BOOKS = ["pinnacle", "draftkings", "betmgm", "caesars", "circa", "bovada"];

function game(id: string, fdH2h: [number, number], home = HOME, away = AWAY): GameOdds {
  const markets: BookMarket[] = [];
  for (const b of OTHER_BOOKS) markets.push(...mk(b, home, away, [-150, 130], [-3, -110, -110], [47.5, -110, -110]));
  markets.push(...mk("fanduel", home, away, fdH2h, [-3, -110, -110], [47.5, -110, -110]));
  return { id, league: "nfl", sport: "football", commence: KICK, home, away, markets };
}

const REQ: BetAnalysisRequest = {
  leagues: ["nfl"],
  targetBook: "fanduel",
  bankroll: 1000,
  kellyMultiplier: 0.25,
  minEv: 0.01,
  maxParlayLegs: 3,
  hoursAhead: 72,
  markets: ["h2h", "spreads", "totals"],
  useClaude: false,
};

// ---------------------------------------------------------------- consensus.ts
test("consensus excludes the target book and translates differing lines", () => {
  const g = game("g1", [-150, 160]);
  const fr = consensusFair(g, "h2h", { targetBook: "fanduel" })!;
  assert.equal(fr.booksCompared, 6);
  assert.ok(!fr.books.includes("fanduel"));
  assert.equal(fr.dispersion, 0);
  assert.ok(fr.includesSharp);
  close(fr.fairProbs[AWAY]!, devigAmerican([-150, 130], "power")[1]!, 1e-12);

  // put pinnacle at -3.5 -> its prob is translated to -3 (home cover prob goes up vs its own -3.5 number)
  const g2 = structuredClone(g);
  const pin = g2.markets.find((m) => m.book === "pinnacle" && m.key === "spreads")!;
  pin.outcomes = [
    { name: HOME, price: -105, point: -3.5 },
    { name: AWAY, price: -115, point: 3.5 },
  ];
  const sp = consensusFair(g2, "spreads", { targetBook: "fanduel", targetPoint: -3 })!;
  assert.equal(sp.translatedBooks, 1);
  assert.deepEqual(sp.keyNumbers, [3]);
  close(sp.fairProbs[HOME]! + sp.fairProbs[AWAY]!, 1, 1e-12);

  // fallback: only target book has a moneyline -> spread model
  const g3 = structuredClone(g);
  g3.markets = g3.markets.filter((m) => m.key !== "h2h" || m.book === "fanduel");
  const fb = consensusFair(g3, "h2h", { targetBook: "fanduel" })!;
  assert.equal(fb.fallback, "spread-model");
  assert.ok(fb.lowConfidence);
  close(fb.fairProbs[HOME]!, winProbFromSpread(-3, 13.5), 1e-6); // books are 50/50 at -3 -> fair spread -3
});

// ---------------------------------------------------------------- parlays.ts
function cand(id: string, gameId: string, dec: number, p: number, confidence: BetCandidate["confidence"] = "high"): BetCandidate {
  return {
    id,
    gameId,
    league: "nfl",
    game: gameId,
    commence: KICK,
    market: "h2h",
    selection: id,
    book: "fanduel",
    americanOdds: decimalToAmerican(dec),
    decimalOdds: dec,
    impliedProb: 1 / dec,
    fairProb: p,
    fairProbMethod: "test",
    edge: p - 1 / dec,
    ev: p * dec - 1,
    kellyFull: kellyFraction(p, dec),
    stake: 0,
    booksCompared: 6,
    confidence,
    notes: [],
  };
}

test("parlay math, same-game exclusion and lists", () => {
  const a = cand("A", "g1", 2.0, 0.55);
  const b = cand("B", "g2", 1.9, 0.56);
  const p = priceParlay([a, b], { bankroll: 1000, kellyMultiplier: 0.25 });
  close(p.decimalOdds, 3.8, 1e-12);
  close(p.prob, 0.55 * 0.56, 1e-12);
  close(p.ev, 0.55 * 0.56 * 3.8 - 1, 1e-12);
  close(p.kellyFull, kellyFraction(0.308, 3.8), 1e-12);
  assert.equal(p.americanOdds, 280);
  assert.ok(p.stake > 0 && p.stake <= 50);
  assert.throws(() => priceParlay([a, cand("A2", "g1", 2.0, 0.5)], { bankroll: 1000, kellyMultiplier: 0.25 }));

  const pool = [a, b, cand("A2", "g1", 2.1, 0.5), cand("C", "g3", 2.2, 0.47), cand("D", "g4", 1.5, 0.7), cand("E", "g5", 1.4, 0.72)];
  const bv = bestValueParlays(pool, { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 });
  assert.ok(bv.length > 0 && bv.length <= 10);
  for (const pr of bv) {
    assert.ok(pr.ev > 0);
    assert.ok(pr.legs.every((l) => l.ev > 0));
    assert.equal(new Set(pr.legs.map((l) => l.gameId)).size, pr.legs.length);
  }
  for (let i = 1; i < bv.length; i++) assert.ok(bv[i - 1]!.ev >= bv[i]!.ev);

  const safe = safestParlays(pool, { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 });
  assert.ok(safe.length > 0);
  for (const pr of safe) {
    assert.ok(pr.americanOdds >= 100);
    assert.equal(new Set(pr.legs.map((l) => l.gameId)).size, pr.legs.length);
    if (pr.ev < 0) assert.ok(pr.notes.some((n) => n.includes("NEGATIVE-EV") || n.includes("EV is negative")));
  }
  for (let i = 1; i < safe.length; i++) assert.ok(safe[i - 1]!.prob >= safe[i]!.prob);
});

// ---------------------------------------------------------------- engine.ts
test("buildCard end-to-end: mispriced FanDuel underdog is the only value bet", () => {
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "the-odds-api", games: [game("g1", [-150, 160])], warnings: [] };
  const card = buildCard(snap, REQ, NOW);
  assert.equal(card.gamesAnalyzed, 1);
  assert.equal(card.allCandidates.length, 6);
  assert.equal(card.strategistReport, undefined);
  assert.ok(card.booksSeen.includes("fanduel") && card.booksSeen.includes("pinnacle"));

  assert.equal(card.valueBets.length, 1);
  const v = card.valueBets[0]!;
  assert.equal(v.selection, AWAY);
  assert.equal(v.market, "h2h");
  assert.equal(v.book, "fanduel");
  assert.equal(v.americanOdds, 160);
  const fair = devigAmerican([-150, 130], "power")[1]!;
  close(v.fairProb, fair, 1e-9);
  close(v.ev, fair * 2.6 - 1, 1e-9);
  assert.ok(v.ev > 0.07 && v.ev < 0.1, `ev ${v.ev}`);
  close(v.edge, fair - 1 / 2.6, 1e-12);
  close(v.kellyFull, kellyFraction(fair, 2.6), 1e-12);
  close(v.stake, Math.round(1000 * v.kellyFull * 0.25 * 100) / 100, 1e-9);
  assert.equal(v.booksCompared, 6);
  assert.equal(v.confidence, "high");
  assert.equal(v.bestPrice?.book, "fanduel");
  assert.equal(v.id, `g1|h2h|${AWAY}|`);

  // every other candidate is -EV (fair -3 / 47.5 at -110, and the -150 favourite)
  for (const c of card.allCandidates.filter((c) => c !== v)) assert.ok(c.ev < 0, `${c.id} ev ${c.ev}`);
  const spreadHome = card.allCandidates.find((c) => c.market === "spreads" && c.selection === HOME)!;
  close(spreadHome.fairProb, 0.5, 1e-9);
  close(spreadHome.ev, 0.5 * americanToDecimal(-110) - 1, 1e-9);
  assert.equal(spreadHome.stake, 0);

  assert.ok(card.mostLikely.length > 0 && card.mostLikely[0]!.fairProb >= card.mostLikely.at(-1)!.fairProb);
  assert.equal(card.parlays.bestValue.length, 0); // single game -> no parlays
  assert.ok(card.warnings.some((w) => w.includes("1-800-GAMBLER")));
  assert.ok(card.methodology.length >= 5);
});

test("buildCard: time window, missing target book, suspicious EV, multi-game parlays", () => {
  const late = game("late", [-150, 160]);
  late.commence = new Date(NOW.getTime() + 100 * 3600_000).toISOString();
  const started = game("started", [-150, 160]);
  started.commence = new Date(NOW.getTime() - 3600_000).toISOString();
  const noFd = game("nofd", [-150, 130], "Buffalo Bills", "Miami Dolphins");
  noFd.markets = noFd.markets.filter((m) => m.book !== "fanduel");
  const stale = game("stale", [-150, 250], "Dallas Cowboys", "New York Giants"); // absurd +250
  const g2 = game("g2", [-150, 160], "Green Bay Packers", "Chicago Bears");
  const g3 = game("g3", [-150, 162], "Detroit Lions", "Minnesota Vikings");
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "the-odds-api", games: [late, started, noFd, stale, g2, g3], warnings: ["upstream note"] };
  const card = buildCard(snap, REQ, NOW);
  assert.equal(card.gamesAnalyzed, 4);
  assert.ok(card.warnings.includes("upstream note"));

  const nf = card.allCandidates.filter((c) => c.gameId === "nofd");
  assert.equal(nf.length, 6);
  assert.ok(nf.every((c) => c.book !== "fanduel" && c.notes.some((n) => n.includes("Not offered at target book"))));

  const s = card.allCandidates.find((c) => c.gameId === "stale" && c.selection === "New York Giants" && c.market === "h2h")!;
  assert.ok(s.ev > 0.1);
  assert.equal(s.confidence, "low");
  assert.ok(s.notes.some((n) => n.includes("likely stale line")));
  // EV > 10% = likely stale line: kept on the full board, out of the lists and the "best found" line
  assert.ok(!card.valueBets.some((c) => c.id === s.id) && !card.mostLikely.some((c) => c.id === s.id));
  assert.ok(card.bestEvSeen && card.bestEvSeen.id !== s.id && card.bestEvSeen.ev <= 0.1);
  assert.ok(card.warnings.some((w) => w.includes("EV above 10%") && w.includes("New York Giants")));
  // the same book's other +EV prices in that game are graded low (same stale feed)
  for (const c of card.allCandidates) if (c.gameId === "stale" && c.book === "fanduel" && c.ev > 0) assert.equal(c.confidence, "low");

  // parlays: g2 & g3 underdogs are +EV and in different games; stale leg excluded
  assert.ok(card.parlays.bestValue.length >= 1);
  const top = card.parlays.bestValue[0]!;
  assert.ok(top.legs.every((l) => l.gameId === "g2" || l.gameId === "g3"));
  assert.ok(top.ev > 0);
  for (const p of card.parlays.safest) assert.ok(p.americanOdds >= 100);
});

// ---------------------------------------------------------------- QA regressions
/** Brute force: top `limit` parlays by (prob desc, ev desc) among 2..maxK distinct-game combos with decimal in [floor, ceil). */
function bruteSafest(c: BetCandidate[], floor: number, maxK: number, limit = 10, ceil = Infinity) {
  const pool = c.filter((x) => x.fairProb <= MAX_PARLAY_LEG_PROB && x.confidence !== "low" && x.ai?.verdict !== "avoid");
  const hits: { prob: number; ev: number }[] = [];
  const rec = (start: number, legs: BetCandidate[]) => {
    if (legs.length >= 2) {
      const dec = legs.reduce((a, l) => a * l.decimalOdds, 1);
      const prob = legs.reduce((a, l) => a * l.fairProb, 1);
      if (dec >= floor - 1e-9 && dec < ceil - 1e-9) hits.push({ prob, ev: prob * dec - 1 });
    }
    if (legs.length === maxK) return;
    for (let i = start; i < pool.length; i++) {
      if (legs.some((l) => l.gameId === pool[i]!.gameId)) continue;
      rec(i + 1, [...legs, pool[i]!]);
    }
  };
  rec(0, []);
  return hits.sort((a, b) => b.prob - a.prob || b.ev - a.ev).slice(0, limit);
}

test("topProbParlays: full slate of heavy favourites still yields even-money parlays (was empty with a top-15 pool)", () => {
  const legs: BetCandidate[] = [];
  // 20 games with a -800 favourite (p .88) and 20 games with ~-240 sides (p .69): the 15 likeliest legs are
  // all -800s, and no 3 of them reach even money (1.125^3 = 1.42).
  for (let i = 0; i < 20; i++) legs.push(cand(`F${i}`, `f${i}`, 1.125, 0.88));
  for (let i = 0; i < 20; i++) legs.push(cand(`M${i}`, `m${i}`, 1.42, 0.69 + i * 0.0001));
  const top = topProbParlays(legs, { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 });
  assert.equal(top.length, 10);
  for (const p of top) assert.ok(p.decimalOdds >= 2 - 1e-9 && p.americanOdds >= 100);
  close(top[0]!.prob, bruteSafest(legs, 2, 3)[0]!.prob, 1e-12);
  const safe = safestParlays(legs, { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 });
  assert.equal(safe.length, 10);
  assert.ok(safe.every((p) => p.decimalOdds >= 2 - 1e-9 && p.band));
});

test("topProbParlays matches brute force on random slates (floors, ceilings, leg counts, ties)", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let t = 0; t < 60; t++) {
    const legs: BetCandidate[] = [];
    const nGames = 6 + Math.floor(rnd() * 8);
    for (let g = 0; g < nGames; g++) {
      for (let s = 0; s < 2; s++) {
        const p = 0.2 + rnd() * 0.78;
        const dec = Math.round(((1 / p) * (0.9 + rnd() * 0.15)) * 100) / 100;
        const conf = rnd() < 0.1 ? "low" : "medium";
        const avoid = rnd() < 0.05;
        if (dec <= 1.01) continue;
        const c = cand(`L${g}-${s}`, `g${g}`, dec, p, conf);
        if (avoid) c.ai = { verdict: "avoid", reason: "test" };
        legs.push(c);
      }
    }
    const floor = [1.25, 1.5, 2, 3, 6][t % 5]!;
    const ceil = t % 3 === 0 ? Infinity : floor * [1.6, 2.5][t % 2]!;
    const maxK = 2 + (t % 4);
    const got = topProbParlays(legs, { maxLegs: maxK, bankroll: 100, kellyMultiplier: 0.25, minDecimal: floor, maxDecimal: ceil === Infinity ? undefined : ceil });
    const want = bruteSafest(legs, floor, maxK, 10, ceil);
    assert.equal(got.length, want.length, `t=${t}`);
    got.forEach((p, i) => {
      close(p.prob, want[i]!.prob, 1e-12, `t=${t} #${i} prob ${p.prob} vs ${want[i]!.prob}`);
      assert.ok(p.decimalOdds >= floor - 1e-9 && p.decimalOdds < ceil);
      assert.equal(new Set(p.legs.map((l) => l.gameId)).size, p.legs.length);
      assert.ok(p.legs.length >= 2 && p.legs.length <= maxK);
    });
  }
});

/** A realistic slate: n games, each with a favourite at fav price and the dog, all fairly priced with ~4.5% vig. */
function slate(n: number): BetCandidate[] {
  const out: BetCandidate[] = [];
  for (let i = 0; i < n; i++) {
    const pFav = 0.5 + ((i * 37) % 45) / 100; // 0.50 .. 0.94
    const vig = 1.045;
    out.push(cand(`fav${i}`, `g${i}`, Math.round((1 / (pFav * vig)) * 1000) / 1000, pFav, "medium"));
    out.push(cand(`dog${i}`, `g${i}`, Math.round((1 / ((1 - pFav) * vig)) * 1000) / 1000, 1 - pFav, "medium"));
  }
  return out;
}

test("payoutLadder: bands from the floor, standard rungs, open-ended top", () => {
  const l = payoutLadder(1.25);
  assert.deepEqual(l.map((b) => [b.min, b.max]), [[1.25, 2], [2, 3], [3, 5], [5, undefined]]);
  assert.deepEqual(l.map((b) => b.label), ["Pays +25% to +99%", "Pays +100% to +199%", "Pays +200% to +399%", "Pays +400% or more"]);
  assert.deepEqual(payoutLadder(2).map((b) => [b.min, b.max]), [[2, 3], [3, 5], [5, 10], [10, undefined]]);
  // A floor just under a rung skips it rather than making a sliver band.
  assert.deepEqual(payoutLadder(1.8).map((b) => [b.min, b.max]), [[1.8, 3], [3, 5], [5, 10], [10, undefined]]);
  assert.deepEqual(payoutLadder(3).map((b) => [b.min, b.max]), [[3, 5], [5, 10], [10, 20], [20, undefined]]);
});

test("safestParlays: payout ladder spreads picks over bands, each within its band, floor respected", () => {
  const legs = slate(30);
  const base = { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 };
  const safe = safestParlays(legs, { ...base, minDecimal: 1.25 });
  assert.equal(safe.length, 10);
  const bands = payoutLadder(1.25);
  const counts = bands.map((b) => safe.filter((p) => p.band?.min === b.min).length);
  assert.deepEqual(counts, [2, 3, 3, 2], `per-band counts ${counts}`);
  for (const p of safe) {
    assert.ok(p.band, "every safest parlay carries its band");
    assert.ok(p.decimalOdds >= p.band!.min - 1e-9 && (p.band!.max === undefined || p.decimalOdds < p.band!.max));
    assert.ok(p.decimalOdds >= 1.25 - 1e-9);
  }
  // grouped by band (lowest payout first), likeliest first within a band
  for (let i = 1; i < safe.length; i++) {
    const a = safe[i - 1]!, b = safe[i]!;
    assert.ok(a.band!.min < b.band!.min || (a.band!.min === b.band!.min && a.prob >= b.prob));
  }
  // even-money default when no floor is given
  assert.ok(safestParlays(legs, base).every((p) => p.decimalOdds >= 2 - 1e-9));
  // a band that can't be filled hands its slots to the others: one game pair only -> everything else empty
  const two = [cand("A", "g1", 1.5, 0.64), cand("B", "g2", 1.5, 0.64)];
  assert.equal(safestParlays(two, { ...base, minDecimal: 1.25 }).length, 1);
  assert.equal(safestParlays(legs, { ...base, minDecimal: 1.25, limit: 4 }).length, 4);
});

test("parlay diversity: a leg appears in at most 2 safest / 3 best-value parlays", () => {
  const legs = slate(30);
  const base = { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 };
  const uses = (ps: { legs: BetCandidate[] }[]) => {
    const m = new Map<string, number>();
    for (const p of ps) for (const l of p.legs) m.set(l.id, (m.get(l.id) ?? 0) + 1);
    return Math.max(0, ...m.values());
  };
  const safe = safestParlays(legs, { ...base, minDecimal: 1.25 });
  assert.ok(uses(safe) <= 2, `max leg uses ${uses(safe)}`);
  // without the cap the likeliest leg would sit in most of the list
  assert.ok(uses(topProbParlays(legs, { ...base, minDecimal: 1.25 })) > 2);

  const pv: BetCandidate[] = [];
  for (let i = 0; i < 12; i++) pv.push(cand(`S${i}`, `s${i}`, 1.6, 0.66 - i * 0.002)); // all +EV
  const bv = bestValueParlays(pv, { ...base, maxLegs: 3 });
  assert.ok(bv.length > 0 && uses(bv) <= 3, `best-value max leg uses ${uses(bv)}`);
  for (let i = 1; i < bv.length; i++) assert.ok(bv[i - 1]!.ev >= bv[i]!.ev);
});

test("parlay leg quality: no legs above 93% fair, no 'avoid' legs; buildParlayLists drops avoid legs", () => {
  const legs = slate(20);
  // A -2300 moneyline (fair 95%) that would otherwise anchor every low-band parlay.
  legs.push(cand("lock", "gL", 1.0435, 0.952, "high"));
  const base = { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 };
  const all = [...safestParlays(legs, { ...base, minDecimal: 1.25 }), ...topProbParlays(legs, { ...base, minDecimal: 1.25, limit: 50 })];
  assert.ok(all.length > 0);
  assert.ok(all.every((p) => p.legs.every((l) => l.fairProb <= MAX_PARLAY_LEG_PROB)));

  // Flag the safest list's most-used leg "avoid": the rebuilt lists never contain it.
  const req = { ...REQ, minPayout: 0.25, maxParlayLegs: 3 };
  const before = buildParlayLists(legs, req).safest;
  const target = before[0]!.legs[0]!;
  const flagged = legs.map((c) => (c.id === target.id ? { ...c, ai: { verdict: "avoid" as const, reason: "injury" } } : c));
  const after = buildParlayLists(flagged, req);
  assert.ok(after.safest.length > 0);
  for (const p of [...after.safest, ...after.bestValue]) assert.ok(p.legs.every((l) => l.id !== target.id && l.ai?.verdict !== "avoid"));
  assert.ok(after.safest.every((p) => p.decimalOdds >= 1.25 - 1e-9));
  // +EV avoid legs are kept out of best value too
  const ev = [cand("V1", "v1", 2.2, 0.48), cand("V2", "v2", 2.2, 0.48), cand("V3", "v3", 2.2, 0.48)];
  ev[0]!.ai = { verdict: "avoid", reason: "test" };
  const bv = buildParlayLists(ev, { ...REQ, minPayout: 0 }).bestValue;
  assert.equal(bv.length, 1);
  assert.ok(bv[0]!.legs.every((l) => l.id !== "V1"));
});

test("minDecimal floor: safest defaults to even money, honours lower/higher floors; best-value floor applies before the top-N cut", () => {
  const legs = [cand("A", "g1", 1.25, 0.78), cand("B", "g2", 1.3, 0.75), cand("C", "g3", 1.35, 0.72), cand("D", "g4", 1.8, 0.54)];
  const base = { maxLegs: 3, bankroll: 1000, kellyMultiplier: 0.25 };
  const even = safestParlays(legs, base);
  assert.ok(even.length > 0 && even.every((p) => p.decimalOdds >= 2 - 1e-9));
  const low = safestParlays(legs, { ...base, minDecimal: 1.25 });
  assert.ok(low.some((p) => p.decimalOdds < 2), "a +25% floor admits parlays under even money");
  assert.ok(low[0]!.prob > even[0]!.prob);
  assert.ok(low.every((p) => p.decimalOdds >= 1.25 - 1e-9));
  const high = safestParlays(legs, { ...base, minDecimal: 3 });
  assert.ok(high.every((p) => p.decimalOdds >= 3 - 1e-9));
  assert.equal(safestParlays(legs, { ...base, minDecimal: 1000 }).length, 0);

  // Best value: 12 +EV short-priced legs + 3 +EV longer legs. Without the floor in the search the top-10 by EV
  // would be cut first and then filtered to nothing.
  const pv: BetCandidate[] = [];
  for (let i = 0; i < 12; i++) pv.push(cand(`S${i}`, `s${i}`, 1.3, 0.8)); // ev 4%
  for (let i = 0; i < 3; i++) pv.push(cand(`L${i}`, `l${i}`, 3, 0.34)); // ev 2%
  const bv = bestValueParlays(pv, { ...base, maxLegs: 2, minDecimal: 5 });
  assert.ok(bv.length > 0, "floor applied before ranking keeps the qualifying parlays");
  assert.ok(bv.every((p) => p.decimalOdds >= 5 - 1e-9));
  assert.equal(bestValueParlays(pv, { ...base, maxLegs: 2 }).length, 10); // no floor by default
});

test("buildCard with minPayout: every list respects the floor; safest aims at 1+minPayout", () => {
  const games = [
    game("p1", [-150, 160], "Green Bay Packers", "Chicago Bears"),
    game("p2", [-150, 162], "Detroit Lions", "Minnesota Vikings"),
    game("p3", [-150, 161], "Buffalo Bills", "Miami Dolphins"),
    game("p4", [-150, 163], "Dallas Cowboys", "New York Giants"),
  ];
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "the-odds-api", games, warnings: [] };
  for (const minPayout of [0, 0.25, 2]) {
    const card = buildCard(snap, { ...REQ, minPayout }, NOW);
    const ok = (d: number) => d - 1 >= minPayout - 1e-9;
    assert.ok(card.valueBets.every((c) => ok(c.decimalOdds) && c.ev >= REQ.minEv && c.fairProb >= 0.03));
    assert.ok(card.mostLikely.every((c) => ok(c.decimalOdds)));
    assert.ok(card.parlays.bestValue.every((p) => ok(p.decimalOdds)));
    const safeFloor = minPayout > 0 ? 1 + minPayout : 2;
    assert.ok(card.parlays.safest.length > 0, `safest non-empty at minPayout ${minPayout}`);
    assert.ok(card.parlays.safest.every((p) => p.decimalOdds >= safeFloor - 1e-9));
    for (const p of [...card.parlays.bestValue, ...card.parlays.safest]) {
      close(p.decimalOdds, p.legs.reduce((a, l) => a * l.decimalOdds, 1), 1e-12);
      assert.equal(new Set(p.legs.map((l) => l.gameId)).size, p.legs.length);
      assert.ok(p.stake >= 0 && p.stake <= REQ.bankroll * 0.05);
    }
  }
});

test("buildCard: extreme long shots (< 3%) are not used as best-value parlay legs", () => {
  // Every book has the dog at +2500 (power de-vig fair ~2.3%); FanDuel hangs +4500 -> ~+5% EV but noise-level.
  const mkLong = (id: string, home: string, away: string, fdDog: number) => {
    const g = game(id, [-5000, fdDog], home, away);
    for (const m of g.markets) if (m.key === "h2h" && m.book !== "fanduel") m.outcomes = [{ name: home, price: -5000 }, { name: away, price: 2500 }];
    return g;
  };
  const snap: OddsSnapshot = {
    fetchedAt: NOW.toISOString(),
    source: "the-odds-api",
    games: [mkLong("x1", "Green Bay Packers", "Chicago Bears", 4500), mkLong("x2", "Detroit Lions", "Minnesota Vikings", 4500)],
    warnings: [],
  };
  const card = buildCard(snap, REQ, NOW);
  const dogs = card.allCandidates.filter((c) => c.market === "h2h" && c.americanOdds === 4500);
  assert.equal(dogs.length, 2);
  assert.ok(dogs.every((c) => c.fairProb < 0.03 && c.ev > 0 && c.ev <= 0.1 && c.confidence !== "low"));
  assert.ok(!card.valueBets.some((c) => c.fairProb < 0.03));
  assert.ok(!card.parlays.bestValue.some((p) => p.legs.some((l) => l.fairProb < 0.03)));
});

test("robustness: NaN Kelly input gives 0; NaN/null line points are rejected, not propagated", () => {
  assert.equal(kellyFraction(NaN, 2), 0);
  assert.equal(kellyFraction(0.5, NaN), 0);
  const g = game("n1", [-150, 130]);
  const sp = g.markets.find((m) => m.book === "pinnacle" && m.key === "spreads")!;
  sp.outcomes = [
    { name: HOME, price: -110, point: NaN },
    { name: AWAY, price: -110, point: NaN },
  ];
  assert.equal(bookEntry(g, sp, { targetBook: "fanduel", targetPoint: -3 }), null);
  sp.outcomes = [
    { name: HOME, price: -110, point: null as unknown as number },
    { name: AWAY, price: -110, point: null as unknown as number },
  ];
  assert.equal(bookEntry(g, sp, { targetBook: "fanduel", targetPoint: -3 }), null);
  const fr = consensusFair(g, "spreads", { targetBook: "fanduel", targetPoint: -3 })!;
  assert.equal(fr.booksCompared, 5);
  assert.ok(Object.values(fr.fairProbs).every((p) => Number.isFinite(p)));
});

test("self de-vig fallback never yields value bets, even on an under-100% (data error) market", () => {
  const g: GameOdds = {
    id: "solo",
    league: "nfl",
    sport: "football",
    commence: KICK,
    home: HOME,
    away: AWAY,
    markets: [{ book: "fanduel", key: "h2h", outcomes: [{ name: HOME, price: -105 }, { name: AWAY, price: 110 }] }],
  };
  const card = buildCard({ fetchedAt: NOW.toISOString(), source: "web", games: [g], warnings: [] }, REQ, NOW);
  assert.equal(card.allCandidates.length, 2);
  assert.ok(card.allCandidates.every((c) => c.confidence === "low" && c.ev > 0)); // sum of implied 0.988 < 1
  assert.ok(card.allCandidates.every((c) => c.notes.some((n) => n.includes("under 100%"))));
  assert.equal(card.valueBets.length, 0);
});

test("minHitProb: every value bet, likely pick and parlay meets the hit-chance floor", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { buildParlayLists } = await import("../engine.js");
  const dir = new URL("../../../data/", import.meta.url);
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.includes("betlab")).slice(-3);
  } catch {
    return; // no saved runs on this machine
  }
  for (const f of files) {
    const j = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
    const all = j.betCard?.allCandidates;
    if (!Array.isArray(all) || !all.length) continue;
    for (const minHitProb of [0.5, 0.65]) {
      const { bestValue, safest } = buildParlayLists(all, { ...j.betRequest, minHitProb });
      for (const p of [...bestValue, ...safest]) assert.ok(p.prob >= minHitProb - 1e-9, `${f}: parlay ${p.prob} < ${minHitProb}`);
    }
  }
});

// ---------------------------------------------------------------- multi-book line shopping / onlyPositiveEv
/** Set one book's h2h prices in a game (home, away). */
function setH2h(g: GameOdds, book: string, home: number, away: number) {
  const m = g.markets.find((x) => x.book === book && x.key === "h2h")!;
  m.outcomes = [
    { name: g.home, price: home },
    { name: g.away, price: away },
  ];
}
const strip = (card: ReturnType<typeof buildCard>) => {
  const { request: _r, ...rest } = card;
  return JSON.parse(JSON.stringify(rest));
};

test("targetBooksOf: targetBooks overrides targetBook, dedupes, drops reference-only venues", () => {
  assert.deepEqual(targetBooksOf({ targetBook: "fanduel" }), ["fanduel"]);
  assert.deepEqual(targetBooksOf({ targetBook: "fanduel", targetBooks: [] }), ["fanduel"]);
  assert.deepEqual(targetBooksOf({ targetBook: "fanduel", targetBooks: ["bet365", "kalshi", "bet365", "polymarket", "draftkings"] }), ["bet365", "draftkings"]);
  assert.deepEqual(targetBooksOf({ targetBook: "kalshi" }), []);
});

test("multi-book: each pick takes the highest price among targetBooks; consensus excludes only the chosen book", () => {
  const g = game("g1", [-150, 150]);
  setH2h(g, "draftkings", -150, 155); // DK has the best away price of the two selected books
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "web", games: [g], warnings: [] };
  const card = buildCard(snap, { ...REQ, targetBooks: ["fanduel", "draftkings"] }, NOW);
  assert.deepEqual(card.targetBooks, ["fanduel", "draftkings"]);
  assert.equal(card.allCandidates.length, 6);
  const away = card.allCandidates.find((c) => c.market === "h2h" && c.selection === AWAY)!;
  assert.equal(away.book, "draftkings");
  assert.equal(away.americanOdds, 155);
  const fr = consensusFair(g, "h2h", { targetBook: "draftkings" })!;
  assert.ok(!fr.books.includes("draftkings") && fr.books.includes("fanduel"), "only the chosen book is excluded");
  close(away.fairProb, fr.fairProbs[AWAY]!, 1e-12);
  close(away.ev, fr.fairProbs[AWAY]! * 2.55 - 1, 1e-12);
  assert.equal(away.booksCompared, 6);
  assert.deepEqual(
    away.altPrices?.map((a) => [a.book, a.americanOdds]),
    [["fanduel", 150]],
  );
  // FanDuel's variant has its own fair prob (consensus without FanDuel, with DK)
  close(away.altPrices![0]!.fairProb, consensusFair(g, "h2h", { targetBook: "fanduel" })!.fairProbs[AWAY]!, 1e-12);
  assert.ok(away.notes[0]!.startsWith("Best of your books: +155 at draftkings"));
  // equal prices: the earlier book in the user's list wins
  const home = card.allCandidates.find((c) => c.market === "h2h" && c.selection === HOME)!;
  assert.equal(home.book, "fanduel");
  assert.equal(card.valueBets[0]!.id, away.id);
  assert.ok(card.allCandidates.every((c) => c.offeredAtTarget === true));
  // a third book not listing the game changes nothing
  const card3 = buildCard(snap, { ...REQ, targetBooks: ["fanduel", "draftkings", "nobook"] }, NOW);
  assert.deepEqual(card3.allCandidates, card.allCandidates);
});

test("multi-book: different spread lines are compared by EV, each priced at its own line", () => {
  const g = game("g1", [-150, 130]);
  const dk = g.markets.find((m) => m.book === "draftkings" && m.key === "spreads")!;
  dk.outcomes = [
    { name: HOME, price: -105, point: -2.5 }, // -2.5 at -105 beats -3 at -110 for the home side
    { name: AWAY, price: -115, point: 2.5 },
  ];
  const card = buildCard({ fetchedAt: NOW.toISOString(), source: "web", games: [g], warnings: [] }, { ...REQ, targetBooks: ["fanduel", "draftkings"] }, NOW);
  const home = card.allCandidates.find((c) => c.market === "spreads" && c.selection === HOME)!;
  const away = card.allCandidates.find((c) => c.market === "spreads" && c.selection === AWAY)!;
  assert.equal(home.book, "draftkings");
  assert.equal(home.point, -2.5);
  assert.equal(home.id, `g1|spreads|${HOME}|-2.5`);
  assert.equal(away.book, "fanduel"); // +3 -110 beats +2.5 -115
  assert.equal(away.point, 3);
  const fdHome = home.altPrices!.find((a) => a.book === "fanduel")!;
  assert.equal(fdHome.point, -3);
  assert.ok(home.ev > expectedValue(fdHome.fairProb, americanToDecimal(-110)));
});

test("multi-book: reference-only venues (kalshi/polymarket) are never the priced book", () => {
  const g = game("g1", [-150, 160]);
  g.markets.push({ book: "kalshi", key: "h2h", outcomes: [{ name: HOME, price: -140 }, { name: AWAY, price: 300 }] });
  g.markets.push({ book: "polymarket", key: "h2h", outcomes: [{ name: HOME, price: -140 }, { name: AWAY, price: 280 }] });
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "web", games: [g], warnings: [] };
  for (const targetBooks of [["kalshi", "fanduel"], ["polymarket", "kalshi", "fanduel", "draftkings"], ["kalshi"]]) {
    const card = buildCard(snap, { ...REQ, targetBooks }, NOW);
    assert.ok(card.allCandidates.length > 0);
    for (const c of card.allCandidates) {
      assert.ok(c.book !== "kalshi" && c.book !== "polymarket", `${targetBooks}: ${c.id} at ${c.book}`);
      assert.ok(!(c.altPrices ?? []).some((a) => a.book === "kalshi" || a.book === "polymarket"));
    }
    assert.ok(!card.targetBooks!.includes("kalshi") && !card.targetBooks!.includes("polymarket"));
    assert.ok(card.warnings.some((w) => w.includes("reference prices")));
  }
});

test("single book: targetBooks=[targetBook] gives exactly the legacy targetBook card", () => {
  const noFd = game("nofd", [-150, 130], "Buffalo Bills", "Miami Dolphins");
  noFd.markets = noFd.markets.filter((m) => m.book !== "fanduel");
  const stale = game("stale", [-150, 250], "Dallas Cowboys", "New York Giants");
  const games = [
    game("p1", [-150, 160], "Green Bay Packers", "Chicago Bears"),
    game("p2", [-150, 162], "Detroit Lions", "Minnesota Vikings"),
    game("p3", [-140, 125], "Seattle Seahawks", "Los Angeles Rams"),
    noFd,
    stale,
  ];
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "web", games, warnings: [] };
  for (const extra of [{}, { minPayout: 0.25 }, { minHitProb: 0.4 }, { onlyPositiveEv: true }]) {
    const legacy = buildCard(snap, { ...REQ, ...extra }, NOW);
    const one = buildCard(snap, { ...REQ, ...extra, targetBooks: ["fanduel"] }, NOW);
    assert.deepEqual(strip(one), strip(legacy));
    assert.ok(legacy.allCandidates.every((c) => !c.altPrices));
  }
  // pinned legacy numbers (unchanged by the multi-book work): the mispriced dogs and their EVs
  const legacy = buildCard(snap, REQ, NOW);
  const fair = devigAmerican([-150, 130], "power")[1]!;
  const dog = legacy.allCandidates.find((c) => c.gameId === "p1" && c.market === "h2h" && c.selection === "Chicago Bears")!;
  assert.equal(dog.book, "fanduel");
  close(dog.ev, fair * 2.6 - 1, 1e-12);
  assert.equal(dog.booksCompared, 6);
  assert.deepEqual(legacy.targetBooks, ["fanduel"]);
});

test("picks no selected book offers stay on the full board but out of every list and parlay", () => {
  const noFd = game("nofd", [-150, 130], "Buffalo Bills", "Miami Dolphins");
  noFd.markets = noFd.markets.filter((m) => m.book !== "fanduel");
  setH2h(noFd, "bovada", -150, 150); // +EV (about +4%), but only at a book the user doesn't use
  const games = [noFd, game("p1", [-150, 160], "Green Bay Packers", "Chicago Bears"), game("p2", [-150, 162], "Detroit Lions", "Minnesota Vikings")];
  const card = buildCard({ fetchedAt: NOW.toISOString(), source: "web", games, warnings: [] }, REQ, NOW);
  const off = card.allCandidates.filter((c) => c.gameId === "nofd");
  assert.equal(off.length, 6);
  assert.ok(off.every((c) => c.offeredAtTarget === false));
  assert.ok(off.some((c) => c.book === "bovada" && c.ev > 0));
  const listed = [...card.valueBets, ...card.mostLikely, ...[...card.parlays.bestValue, ...card.parlays.safest].flatMap((p) => p.legs)];
  assert.ok(listed.length > 0 && listed.every((c) => c.gameId !== "nofd"));
  assert.ok(card.warnings.some((w) => w.includes("6 pick(s) in 1 game(s) aren't offered at your book")));
  assert.ok(card.bestEvSeen && card.bestEvSeen.book === "fanduel");
  // none of the user's books in the data at all -> old behaviour: best price elsewhere, still listed
  const card2 = buildCard({ fetchedAt: NOW.toISOString(), source: "web", games: [noFd], warnings: [] }, REQ, NOW);
  assert.ok(card2.valueBets.some((c) => c.book === "bovada"));
  assert.ok(card2.warnings.some((w) => w.includes('Target book "fanduel" was not found')));
});

test("multi-book parlays: every leg of a parlay is priced at the same book", () => {
  // p1's +EV dog is best at DK; p2's and p3's at FanDuel; FanDuel also lists p1 at +160 (an alt price)
  const p1 = game("p1", [-150, 160], "Green Bay Packers", "Chicago Bears");
  setH2h(p1, "draftkings", -150, 175);
  const p2 = game("p2", [-150, 162], "Detroit Lions", "Minnesota Vikings");
  const p3 = game("p3", [-150, 161], "Buffalo Bills", "Miami Dolphins");
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "web", games: [p1, p2, p3], warnings: [] };
  const req = { ...REQ, targetBooks: ["fanduel", "draftkings"] };
  const card = buildCard(snap, req, NOW);
  const all = [...card.parlays.bestValue, ...card.parlays.safest];
  assert.ok(card.parlays.bestValue.length > 0 && card.parlays.safest.length > 0);
  for (const p of all) {
    assert.equal(new Set(p.legs.map((l) => l.book)).size, 1, `${p.id} mixes books`);
    assert.ok(p.id.endsWith(` @ ${p.legs[0]!.book}`));
    close(p.decimalOdds, p.legs.reduce((a, l) => a * l.decimalOdds, 1), 1e-12);
  }
  assert.equal(new Set(all.map((p) => p.id)).size, all.length, "parlay ids unique");
  // the best FanDuel value parlay uses FanDuel's own +160 on p1 (not DK's +175)
  const fdTop = card.parlays.bestValue.find((p) => p.legs[0]!.book === "fanduel" && p.legs.some((l) => l.gameId === "p1"))!;
  assert.ok(fdTop, "FanDuel parlay with the p1 dog at FanDuel's price");
  const leg = fdTop.legs.find((l) => l.gameId === "p1")!;
  assert.equal(leg.americanOdds, 160);
  close(leg.fairProb, consensusFair(p1, "h2h", { targetBook: "fanduel" })!.fairProbs["Chicago Bears"]!, 1e-12);
  // rebuilding from allCandidates (as the orchestrator does after analyst verdicts) gives the same lists
  assert.deepEqual(JSON.parse(JSON.stringify(buildParlayLists(card.allCandidates, req))), JSON.parse(JSON.stringify(card.parlays)));
});

test("onlyPositiveEv: most-likely and both parlay lists keep only +EV; empty lists explain the best EV seen", () => {
  const games = [
    game("p1", [-150, 160], "Green Bay Packers", "Chicago Bears"),
    game("p2", [-150, 162], "Detroit Lions", "Minnesota Vikings"),
    game("p3", [-150, 161], "Buffalo Bills", "Miami Dolphins"),
    game("p4", [-140, 125], "Seattle Seahawks", "Los Angeles Rams"),
  ];
  const snap: OddsSnapshot = { fetchedAt: NOW.toISOString(), source: "web", games, warnings: [] };
  for (const extra of [{}, { minPayout: 0.25 }, { minHitProb: 0.3 }, { targetBooks: ["fanduel", "draftkings"] }]) {
    const off = buildCard(snap, { ...REQ, ...extra }, NOW);
    const card = buildCard(snap, { ...REQ, ...extra, onlyPositiveEv: true }, NOW);
    const parlays = [...card.parlays.bestValue, ...card.parlays.safest];
    assert.ok(off.mostLikely.some((c) => c.ev <= 0), "without the switch the list has -EV picks");
    assert.ok(card.mostLikely.length > 0 && card.mostLikely.every((c) => c.ev > 0));
    assert.ok(card.valueBets.every((c) => c.ev > 0));
    if ("minHitProb" in extra) {
      // +EV legs here are ~41% dogs: no 2-leg parlay reaches a 30% hit chance, and the card says why
      assert.equal(parlays.length, 0);
      assert.ok(card.warnings.some((w) => w.startsWith("No positive-EV parlay fits your filters")));
    } else assert.ok(card.parlays.safest.length > 0, "safest ladder searches the +EV parlays");
    for (const p of parlays) {
      assert.ok(p.ev > 0 && p.legs.every((l) => l.ev > 0), `${p.id} ev ${p.ev}`);
      assert.ok(p.decimalOdds - 1 >= ((extra as { minPayout?: number }).minPayout ?? 0) - 1e-9);
      assert.ok(p.prob >= ((extra as { minHitProb?: number }).minHitProb ?? 0) - 1e-12);
    }
    for (let i = 1; i < card.mostLikely.length; i++) assert.ok(card.mostLikely[i - 1]!.fairProb >= card.mostLikely[i]!.fairProb);
  }
  // nothing +EV anywhere: lists empty, bestEvSeen names the least-bad pick, a warning explains it
  const flat = [game("f1", [-150, 130]), game("f2", [-150, 130], "Detroit Lions", "Minnesota Vikings")];
  const card = buildCard({ fetchedAt: NOW.toISOString(), source: "web", games: flat, warnings: [] }, { ...REQ, onlyPositiveEv: true }, NOW);
  assert.equal(card.mostLikely.length + card.valueBets.length + card.parlays.bestValue.length + card.parlays.safest.length, 0);
  const best = card.bestEvSeen!;
  assert.ok(best && best.ev < 0 && best.book === "fanduel");
  assert.equal(best.ev, Math.max(...card.allCandidates.map((c) => c.ev)));
  assert.ok(card.warnings.some((w) => w.startsWith("No bet at fanduel had positive expected profit; best was") && w.includes("EV -")), card.warnings.join(" | "));
  // without the switch the card still carries bestEvSeen, and no such warning
  const plain = buildCard({ fetchedAt: NOW.toISOString(), source: "web", games: flat, warnings: [] }, REQ, NOW);
  assert.deepEqual(plain.bestEvSeen, best);
  assert.ok(!plain.warnings.some((w) => w.includes("positive expected profit")));
});

test("stale price (EV > 10%) at one book never beats a sane price at another book", () => {
  // FanDuel's +250 dog is absurd (stale); DraftKings' +140 is a normal price for a ~+130 consensus
  const g = game("st", [-150, 250], "Dallas Cowboys", "New York Giants");
  setH2h(g, "draftkings", -150, 140);
  const card = buildCard({ fetchedAt: NOW.toISOString(), source: "web", games: [g], warnings: [] }, { ...REQ, targetBooks: ["fanduel", "draftkings"] }, NOW);
  const dog = card.allCandidates.find((c) => c.market === "h2h" && c.selection === "New York Giants")!;
  assert.equal(dog.book, "draftkings");
  assert.ok(dog.ev <= 0.1);
  assert.ok(dog.altPrices?.some((a) => a.book === "fanduel" && a.americanOdds === 250));
  assert.ok(!card.valueBets.some((c) => c.ev > 0.1) && !card.mostLikely.some((c) => c.ev > 0.1));
});
