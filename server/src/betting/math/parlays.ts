// Parlay construction.
//
// Math (independent legs): decimal odds = product of leg decimal odds,
// hit probability = product of leg fair probabilities, EV = prob * decimal - 1,
// Kelly = single-bet Kelly on (prob, decimal). Independence is only defensible
// for legs from DIFFERENT games, so we never combine two legs from the same game
// (same-game legs such as a side and the total are correlated, and books price
// same-game parlays with their own correlation adjustments).

import type { BetCandidate, Parlay } from "../types.js";
import { decimalToAmerican, expectedValue, kellyFraction } from "./odds.js";

export interface ParlayOptions {
  maxLegs: number;
  bankroll: number;
  kellyMultiplier: number;
  /** Max stake as a fraction of bankroll (default 0.05). */
  maxStakeFraction?: number;
  /** Max parlays per list (default 10). */
  limit?: number;
  /** Leg pool size (default 15). */
  poolSize?: number;
}

/** Hard cap on legs to keep the combinatorial search bounded (C(15,6) = 5005). */
export const MAX_SUPPORTED_LEGS = 6;

export function roundCents(x: number): number {
  return Math.round(x * 100) / 100;
}

/** bankroll * kelly * multiplier, capped at maxStakeFraction of bankroll, rounded to cents. */
export function stakeFor(kellyFull: number, bankroll: number, kellyMultiplier: number, maxStakeFraction = 0.05): number {
  if (!(kellyFull > 0) || !(bankroll > 0)) return 0;
  return roundCents(Math.min(bankroll * kellyFull * kellyMultiplier, bankroll * maxStakeFraction));
}

/** Price a set of legs as an independent parlay. Throws if two legs share a game. */
export function priceParlay(legs: BetCandidate[], opts: Pick<ParlayOptions, "bankroll" | "kellyMultiplier" | "maxStakeFraction">): Parlay {
  const games = new Set(legs.map((l) => l.gameId));
  if (games.size !== legs.length) throw new Error("Parlay legs must come from different games");
  const decimalOdds = legs.reduce((a, l) => a * l.decimalOdds, 1);
  const prob = legs.reduce((a, l) => a * l.fairProb, 1);
  const ev = expectedValue(prob, decimalOdds);
  const kellyFull = kellyFraction(prob, decimalOdds);
  const notes: string[] = [
    "Legs are from different games and assumed independent (prob = product of leg fair probabilities); same-game legs are never combined because they are correlated.",
  ];
  if (legs.every((l) => l.ev > 0)) {
    notes.push("Every leg is +EV, so the parlay compounds edge (and variance).");
  } else {
    notes.push(
      `NEGATIVE-EV legs included: the bookmaker margin multiplies across legs (EV ${(ev * 100).toFixed(1)}%). This is a long-shot entertainment bet, not a value play.`,
    );
  }
  if (ev <= 0) notes.push("EV is negative: Kelly stake is 0.");
  notes.push("Payout assumes the book prices the parlay as the product of leg prices; verify the actual payout on the slip.");
  return {
    id: legs
      .map((l) => l.id)
      .sort()
      .join(" + "),
    legs,
    decimalOdds,
    americanOdds: decimalToAmerican(decimalOdds),
    prob,
    ev,
    kellyFull,
    stake: stakeFor(kellyFull, opts.bankroll, opts.kellyMultiplier, opts.maxStakeFraction),
    notes,
  };
}

/**
 * Enumerate all combinations of size minK..maxK from `pool` with legs from distinct games,
 * calling `visit` for each. Pruned depth-first search: a branch is abandoned as soon as a
 * game repeats, or when `prune(partial)` returns true.
 */
function forEachCombo(
  pool: BetCandidate[],
  minK: number,
  maxK: number,
  visit: (legs: BetCandidate[]) => void,
  prune?: (legs: BetCandidate[]) => boolean,
) {
  const cur: BetCandidate[] = [];
  const used = new Set<string>();
  const rec = (start: number) => {
    if (cur.length >= minK) visit(cur.slice());
    if (cur.length === maxK) return;
    for (let i = start; i < pool.length; i++) {
      const leg = pool[i]!;
      if (used.has(leg.gameId)) continue;
      cur.push(leg);
      used.add(leg.gameId);
      if (!prune || !prune(cur)) rec(i + 1);
      cur.pop();
      used.delete(leg.gameId);
    }
  };
  rec(0);
}

/**
 * Best-value parlays: only +EV legs (excluding candidates with low confidence or suspicious
 * EV > 10%, which are more likely data errors than real edges). Top `poolSize` legs by EV,
 * all combinations of 2..maxLegs from distinct games, ranked by EV. Because every leg is
 * +EV the parlay EV is positive; ranking by EV favours more legs, so these are high-variance.
 */
export function bestValueParlays(candidates: BetCandidate[], opts: ParlayOptions): Parlay[] {
  const maxK = Math.min(Math.max(2, opts.maxLegs), MAX_SUPPORTED_LEGS);
  const pool = candidates
    .filter((c) => c.ev > 0 && c.ev <= 0.1 && c.confidence !== "low")
    .sort((a, b) => b.ev - a.ev)
    .slice(0, opts.poolSize ?? 15);
  const out: Parlay[] = [];
  forEachCombo(pool, 2, maxK, (legs) => out.push(priceParlay(legs, opts)));
  return out.sort((a, b) => b.ev - a.ev).slice(0, opts.limit ?? 10);
}

/**
 * "Safest" parlays: highest hit probability among parlays paying at least even money
 * (american >= +100, i.e. decimal >= 2.0), built from the highest-fairProb legs
 * (fairProb <= 0.97 to skip junk heavy favourites). EV is usually negative here; the
 * notes on each parlay say so.
 */
export function safestParlays(candidates: BetCandidate[], opts: ParlayOptions): Parlay[] {
  const maxK = Math.min(Math.max(2, opts.maxLegs), MAX_SUPPORTED_LEGS);
  const pool = candidates
    .filter((c) => c.fairProb <= 0.97 && c.confidence !== "low")
    .sort((a, b) => b.fairProb - a.fairProb)
    .slice(0, opts.poolSize ?? 15);
  const out: Parlay[] = [];
  forEachCombo(pool, 2, maxK, (legs) => {
    const dec = legs.reduce((a, l) => a * l.decimalOdds, 1);
    if (dec >= 2) out.push(priceParlay(legs, opts));
  });
  return out.sort((a, b) => b.prob - a.prob || b.ev - a.ev).slice(0, opts.limit ?? 10);
}

/** Notes shown alongside the parlay lists. */
export const PARLAY_NOTES = [
  "Parlays multiply the bookmaker margin: a 3-leg parlay of -110 legs carries roughly 3x the vig of a single bet. Only a parlay whose every leg is +EV is itself +EV.",
  "Legs always come from different games; same-game legs are correlated and are excluded.",
];
