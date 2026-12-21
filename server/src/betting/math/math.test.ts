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
import { consensusFair } from "./consensus.js";
import { bestValueParlays, priceParlay, safestParlays } from "./parlays.js";
import { buildCard } from "../engine.js";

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
  assert.equal(card.valueBets[0]!.id, s.id); // sorted by EV desc

  // parlays: g2 & g3 underdogs are +EV and in different games; stale leg excluded
  assert.ok(card.parlays.bestValue.length >= 1);
  const top = card.parlays.bestValue[0]!;
  assert.ok(top.legs.every((l) => l.gameId === "g2" || l.gameId === "g3"));
  assert.ok(top.ev > 0);
  for (const p of card.parlays.safest) assert.ok(p.americanOdds >= 100);
});
