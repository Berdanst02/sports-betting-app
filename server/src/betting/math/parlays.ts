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
  /**
   * Minimum total decimal odds a parlay must pay, applied before ranking/truncating.
   * Safest parlays default to 2.0 (even money); best-value parlays default to no floor.
   */
  minDecimal?: number;
  /** Minimum parlay hit probability (product of leg fair probabilities). Default 0. */
  minProb?: number;
  /** Max parlays any one leg may appear in (safest default 2, best-value default 3). */
  maxLegUses?: number;
  /**
   * Every leg of a parlay must be priced at the same book (a parlay is one ticket at one book). Needed
   * whenever the legs come from more than one book (multi-book line shopping). Default false.
   */
  sameBook?: boolean;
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
export function priceParlay(legs: BetCandidate[], opts: Pick<ParlayOptions, "bankroll" | "kellyMultiplier" | "maxStakeFraction" | "sameBook">): Parlay {
  const games = new Set(legs.map((l) => l.gameId));
  if (games.size !== legs.length) throw new Error("Parlay legs must come from different games");
  const books = new Set(legs.map((l) => l.book));
  if (opts.sameBook && books.size > 1) throw new Error("Parlay legs must all be priced at the same book");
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
  if (opts.sameBook) notes.push(`Every leg is priced at ${legs[0]!.book}: place the whole parlay there.`);
  notes.push("Payout assumes the book prices the parlay as the product of leg prices; verify the actual payout on the slip.");
  return {
    // Multi-book runs can hold the same selections at two books: the book keeps the ids unique.
    id:
      legs
        .map((l) => l.id)
        .sort()
        .join(" + ") + (opts.sameBook ? ` @ ${legs[0]!.book}` : ""),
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
  sameBook = false,
) {
  const cur: BetCandidate[] = [];
  const used = new Set<string>();
  const rec = (start: number) => {
    if (cur.length >= minK) visit(cur.slice());
    if (cur.length === maxK) return;
    for (let i = start; i < pool.length; i++) {
      const leg = pool[i]!;
      if (used.has(leg.gameId)) continue;
      if (sameBook && cur.length > 0 && leg.book !== cur[0]!.book) continue;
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
 * Parlay leg quality cap: legs likelier than this (~-1300 fair) are left out of every parlay pool.
 * Such a leg adds at most ~7.5% to the payout, yet still carries the full book margin and the risk
 * of a stale/erroneous quote (e.g. a -2300 moneyline lifts a parlay's payout by ~4%).
 */
export const MAX_PARLAY_LEG_PROB = 0.93;
/** Max parlays a single leg may appear in across the safest list (best-value: BEST_VALUE_LEG_USES). */
export const SAFEST_LEG_USES = 2;
export const BEST_VALUE_LEG_USES = 3;

/** Legs usable in any parlay: real price, not junk-heavy, not low confidence, not flagged "avoid" by an analyst. */
export function parlayLegOk(c: BetCandidate): boolean {
  return (
    c.fairProb > 0 &&
    c.fairProb <= MAX_PARLAY_LEG_PROB &&
    c.decimalOdds > 1 &&
    c.confidence !== "low" &&
    c.ai?.verdict !== "avoid"
  );
}

/**
 * Leg-use budget for greedy diversity filtering of a ranked list: keep a parlay only if none of its legs is already used
 * `maxLegUses` times and none of its games `maxLegUses + 1` times (the same game's ML and spread are
 * near-duplicates). One budget is shared across all bands of a list.
 */
class UseBudget {
  private legs = new Map<string, number>();
  private games = new Map<string, number>();
  private maxLegUses: number;
  constructor(maxLegUses: number) {
    this.maxLegUses = maxLegUses;
  }
  fits(p: Parlay): boolean {
    return p.legs.every((l) => (this.legs.get(l.id) ?? 0) < this.maxLegUses && (this.games.get(l.gameId) ?? 0) < this.maxLegUses + 1);
  }
  take(p: Parlay) {
    for (const l of p.legs) {
      this.legs.set(l.id, (this.legs.get(l.id) ?? 0) + 1);
      this.games.set(l.gameId, (this.games.get(l.gameId) ?? 0) + 1);
    }
  }
}

/**
 * With `sameBook`, the top `size` of each book's legs (so every book gets a full pool, as in a single-book run);
 * otherwise the top `size` overall. `ranked` must already be sorted best first.
 */
function topPerBook(ranked: BetCandidate[], size: number, sameBook: boolean | undefined): BetCandidate[] {
  if (!sameBook) return ranked.slice(0, size);
  const n = new Map<string, number>();
  return ranked.filter((c) => {
    const k = n.get(c.book) ?? 0;
    n.set(c.book, k + 1);
    return k < size;
  });
}

/** Pick up to `limit` parlays from a ranked list, best first, respecting the per-leg use cap. */
export function diversify(ranked: Parlay[], limit: number, maxLegUses: number): Parlay[] {
  const budget = new UseBudget(maxLegUses);
  const out: Parlay[] = [];
  for (const p of ranked) {
    if (out.length >= limit) break;
    if (budget.fits(p)) {
      budget.take(p);
      out.push(p);
    }
  }
  return out;
}

/**
 * Best-value parlays: only +EV legs (excluding candidates with low confidence, "avoid" verdicts,
 * fairProb above MAX_PARLAY_LEG_PROB, or suspicious EV > 10%, which are more likely data errors than
 * real edges). Top `poolSize` legs by EV, all combinations of 2..maxLegs from distinct games paying at
 * least `minDecimal` (if set), ranked by EV, then thinned so no leg appears in more than
 * BEST_VALUE_LEG_USES parlays. Because every leg is +EV the parlay EV is positive; ranking by EV
 * favours more legs, so these are high-variance.
 */
export function bestValueParlays(candidates: BetCandidate[], opts: ParlayOptions): Parlay[] {
  const maxK = Math.min(Math.max(2, opts.maxLegs), MAX_SUPPORTED_LEGS);
  const ranked = candidates
    .filter((c) => c.ev > 0 && c.ev <= 0.1 && parlayLegOk(c))
    .sort((a, b) => b.ev - a.ev || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || (a.book < b.book ? -1 : a.book > b.book ? 1 : 0));
  const pool = topPerBook(ranked, opts.poolSize ?? 15, opts.sameBook);
  const floor = (opts.minDecimal ?? 1) - 1e-9;
  const out: Parlay[] = [];
  const minP = (opts.minProb ?? 0) - 1e-12;
  forEachCombo(
    pool,
    2,
    maxK,
    (legs) => {
      if (legs.reduce((a, l) => a * l.decimalOdds, 1) >= floor) out.push(priceParlay(legs, opts));
    },
    // adding legs only lowers the hit probability, so a branch below the floor is dead
    (legs) => legs.reduce((a, l) => a * l.fairProb, 1) < minP,
    opts.sameBook,
  );
  out.sort((a, b) => b.ev - a.ev || b.prob - a.prob);
  return diversify(out, opts.limit ?? 10, opts.maxLegUses ?? BEST_VALUE_LEG_USES);
}

/** Default leg pool for safest parlays (searched with branch-and-bound, so it can be much larger). */
export const SAFEST_POOL_SIZE = 120;
/** Safety cap on search nodes per search (huge payout floors on big slates); best found so far is returned. */
export const SAFEST_NODE_BUDGET = 3_000_000;

/** A payout band of the safest-parlay ladder: decimal odds in [min, max) (max undefined = open-ended). */
export interface PayoutBand {
  min: number;
  max?: number;
  label: string;
}

/** Standard rungs (decimal odds) of the safest-parlay ladder: even money, +200, +400, +900, +1900. */
export const LADDER_RUNGS = [2, 3, 5, 10, 20];
/** Bands in the ladder (the last one is open-ended). */
export const LADDER_BANDS = 4;

const pctText = (dec: number) => `+${Math.round((dec - 1) * 100)}%`;

/**
 * Payout ladder starting at `floor` (decimal): the floor, then every standard rung at least 25% above
 * it (so the first band isn't a sliver), LADDER_BANDS bands at most, the last open-ended.
 * floor 1.25 -> [1.25,2) [2,3) [3,5) [5,inf); floor 2 -> [2,3) [3,5) [5,10) [10,inf).
 */
export function payoutLadder(floor: number): PayoutBand[] {
  const f = Math.max(floor, 1.01);
  const mins = [f, ...LADDER_RUNGS.filter((r) => r >= f * 1.25)].slice(0, LADDER_BANDS);
  return mins.map((min, i) => {
    const max = mins[i + 1];
    const label =
      max === undefined
        ? `Pays ${pctText(min)} or more`
        : `Pays ${pctText(min)} to +${Math.round((max - 1) * 100) - 1}%`;
    return max === undefined ? { min, label } : { min, max, label };
  });
}

/**
 * Exact top-`limit` parlays by hit probability (ties: higher EV) among 2..maxLegs-leg parlays from
 * distinct games with decimal odds in [minDecimal, maxDecimal), using legs that pass parlayLegOk.
 *
 * Pool: the poolSize/2 likeliest legs overall, plus for each leg count k the poolSize/4 likeliest
 * legs paying at least floor^(1/k) (every k-leg parlay that reaches the floor has such a leg). A plain
 * top-15-by-probability pool failed on full slates: those legs are all heavy favourites and no 2-3 of
 * them reach even money, so the list came back empty.
 *
 * Search: one exact branch-and-bound pass per leg count k = 2..maxLegs, depth-first in fairProb
 * order. Once `limit` parlays are held (k-th best probability P*):
 *   - the r legs still to add are no likelier than the current one, so prob * p^r < P* cuts this
 *     branch and every later sibling;
 *   - a partial parlay at decimal D still needs R = floor / D more odds; each further leg has
 *     p = (p*d) / d, so the remaining legs' joint probability is <= prod(p*d) / R <= max(p*d)^r / R.
 * Always: a branch that can't reach the floor even with the highest-paying remaining legs is cut, and
 * (every decimal is > 1) a partial parlay already at or above maxDecimal is cut.
 */
export function topProbParlays(candidates: BetCandidate[], opts: ParlayOptions & { maxDecimal?: number }): Parlay[] {
  const maxK = Math.min(Math.max(2, opts.maxLegs), MAX_SUPPORTED_LEGS);
  const limit = opts.limit ?? 10;
  if (limit <= 0) return [];
  const floor = (opts.minDecimal ?? 2) - 1e-9;
  const ceil = opts.maxDecimal === undefined ? Infinity : opts.maxDecimal - 1e-9;
  const minP = (opts.minProb ?? 0) - 1e-12;
  const size = opts.poolSize ?? SAFEST_POOL_SIZE;
  const byProb = (a: BetCandidate, b: BetCandidate) =>
    b.fairProb - a.fairProb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || (a.book < b.book ? -1 : a.book > b.book ? 1 : 0);
  const eligible = candidates.filter(parlayLegOk).sort(byProb);
  // sameBook: each book gets its own pool of this size (legs of one parlay all come from one book).
  const picked = new Set(topPerBook(eligible, Math.ceil(size / 2), opts.sameBook));
  for (let k = 2; k <= maxK; k++) {
    const need = Math.pow(Math.max(floor, 1), 1 / k);
    for (const c of topPerBook(eligible.filter((x) => x.decimalOdds >= need && x.decimalOdds < ceil), Math.ceil(size / 4), opts.sameBook)) picked.add(c);
  }
  const pool = [...picked].sort(byProb);

  // Suffix tables over pool[i..]: max p*d (= 1 + leg EV) and product of the s highest decimals.
  const n = pool.length;
  const sufPd = new Array<number>(n + 1).fill(0);
  const sufTop: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(maxK + 1).fill(1));
  let top: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const l = pool[i]!;
    sufPd[i] = Math.max(sufPd[i + 1]!, l.fairProb * l.decimalOdds);
    top = [...top, l.decimalOdds].sort((a, b) => b - a).slice(0, maxK);
    for (let s = 1; s <= maxK; s++) sufTop[i]![s] = sufTop[i]![s - 1]! * (top[s - 1] ?? 1);
  }

  type Hit = { legs: BetCandidate[]; prob: number; ev: number };
  const best: Hit[] = []; // sorted: prob desc, then ev desc
  const better = (a: Hit, b: Hit) => b.prob - a.prob || b.ev - a.ev;
  const kth = () => (best.length < limit ? -1 : best[best.length - 1]!.prob);
  const cur: BetCandidate[] = [];
  const used = new Set<string>();
  let nodes = 0;
  // Exactly k legs per pass; fewer legs (less compounded vig) usually win, and their P* then prunes the deeper passes.
  const rec = (start: number, dec: number, prob: number, k: number) => {
    const depth = cur.length + 1;
    const left = k - depth; // legs still to add after this one
    for (let i = start; i < n && nodes < SAFEST_NODE_BUDGET; i++) {
      const leg = pool[i]!;
      if (used.has(leg.gameId)) continue;
      // the suffix bounds below span every book, so they stay valid (just looser) under this filter
      if (opts.sameBook && cur.length > 0 && leg.book !== cur[0]!.book) continue;
      const np = prob * leg.fairProb;
      if (np < minP) break; // pool is sorted by fairProb, so every later leg is worse too
      // later legs are no likelier than this one (and each further leg multiplies by <= its fairProb)
      if (np * Math.pow(leg.fairProb, left) < kth()) break;
      nodes++;
      const nd = dec * leg.decimalOdds;
      if (nd >= ceil) continue; // already pays too much for this band, and more legs only raise it
      if (left === 0) {
        if (nd >= floor) {
          const hit = { legs: [...cur, leg], prob: np, ev: np * nd - 1 };
          let lo = 0;
          let hi = best.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (better(best[mid]!, hit) <= 0) lo = mid + 1;
            else hi = mid;
          }
          best.splice(lo, 0, hit); // stable: equal hits keep discovery order
          if (best.length > limit) best.pop();
        }
        continue;
      }
      if (nd * sufTop[i + 1]![left]! < floor) continue; // can't reach the floor
      if (nd < floor) {
        const m = sufPd[i + 1]!;
        if ((np * Math.pow(m, left) * nd) / floor < kth()) continue;
      }
      cur.push(leg);
      used.add(leg.gameId);
      rec(i + 1, nd, np, k);
      cur.pop();
      used.delete(leg.gameId);
    }
  };
  for (let k = 2; k <= maxK; k++) rec(0, 1, 1, k);
  return best.map((h) => priceParlay(h.legs, opts));
}

/**
 * Split `limit` slots over `bands` bands: an even share each, the remainder going to the middle bands
 * first (band 1, 2, ...) so the payouts above the floor get the extra picks.
 */
function bandQuotas(bands: number, limit: number): number[] {
  const q = new Array<number>(bands).fill(Math.floor(limit / bands));
  const order = bands > 1 ? [...Array.from({ length: bands - 1 }, (_, i) => i + 1), 0] : [0];
  for (let r = limit % bands, j = 0; r > 0; r--, j++) q[order[j % order.length]!]!++;
  return q;
}

/**
 * "Safest" parlays as a payout ladder: for each band of payoutLadder(minDecimal) (default floor even
 * money), the highest-hit-probability parlays paying within that band. Slots are shared out evenly
 * (bandQuotas) and filled round-robin across bands (pickLadder), best first, so no leg appears in more than
 * `maxLegUses` (default SAFEST_LEG_USES) parlays of the whole list; slots a band can't fill go to the
 * other bands. Output: grouped by band (lowest payout first), likeliest first within a band; each
 * parlay carries its `band`. EV is usually negative here; the notes on each parlay say so.
 */
export function safestParlays(candidates: BetCandidate[], opts: ParlayOptions): Parlay[] {
  const limit = opts.limit ?? 10;
  if (limit <= 0) return [];
  const bands = payoutLadder(opts.minDecimal ?? 2);
  const quotas = bandQuotas(bands.length, limit);
  // Ranked depth per band, so the diversity cap has alternatives; deepened if a band runs dry at the cut.
  let deep = Math.max(40, limit * 6);
  for (let attempt = 0; ; attempt++) {
    const ranked = bands.map((b) =>
      topProbParlays(candidates, { ...opts, minDecimal: b.min, maxDecimal: b.max, limit: deep }).map((p) => ({ ...p, band: { ...b } })),
    );
    const chosen = pickLadder(ranked, quotas, limit, opts.maxLegUses ?? SAFEST_LEG_USES);
    const filled = chosen.reduce((a, c) => a + c.length, 0);
    if (filled >= limit || attempt >= 2 || !ranked.some((r) => r.length >= deep)) {
      return chosen.flatMap((c) => c.sort((a, b) => b.prob - a.prob || b.ev - a.ev));
    }
    deep *= 4;
  }
}

/**
 * Fill each band from its ranked list, round-robin across bands so no band hogs the shared leg budget:
 * pass 1 up to each band's quota, pass 2 hands unfilled slots to bands that still have parlays.
 */
function pickLadder(ranked: Parlay[][], quotas: number[], limit: number, maxLegUses: number): Parlay[][] {
  const chosen: Parlay[][] = ranked.map(() => []);
  const next = ranked.map(() => 0);
  const budget = new UseBudget(maxLegUses);
  let total = 0;
  /** Next parlay of band b that fits the leg budget (skipped ones can never fit later: the budget only tightens). */
  const takeFrom = (b: number): boolean => {
    const list = ranked[b]!;
    while (next[b]! < list.length) {
      const p = list[next[b]!++]!;
      if (budget.fits(p)) {
        budget.take(p);
        chosen[b]!.push(p);
        total++;
        return true;
      }
    }
    return false;
  };
  for (const capped of [true, false]) {
    let progress = true;
    while (progress && total < limit) {
      progress = false;
      for (let b = 0; b < ranked.length && total < limit; b++) {
        if (capped && chosen[b]!.length >= quotas[b]!) continue;
        if (takeFrom(b)) progress = true;
      }
    }
  }
  return chosen;
}

/** Notes shown alongside the parlay lists. */
export const PARLAY_NOTES = [
  "Parlays multiply the bookmaker margin: a 3-leg parlay of -110 legs carries roughly 3x the vig of a single bet. Only a parlay whose every leg is +EV is itself +EV.",
  "Legs always come from different games; same-game legs are correlated and are excluded.",
  "When you bet at several books, every leg of a parlay is priced at the same book (one ticket), using that book's own price and line for each leg.",
];
