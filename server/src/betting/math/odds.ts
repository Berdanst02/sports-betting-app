// Odds conversions, overround, de-vig methods, EV and Kelly.
//
// Every function here is a standard, textbook formula; the name of each method
// is given in its doc comment. Probabilities are plain numbers in [0, 1].

export type DevigMethod = "multiplicative" | "additive" | "power" | "shin";

/** True if `american` is a usable American price (|price| >= 100, finite). */
export function isValidAmerican(american: number): boolean {
  return Number.isFinite(american) && Math.abs(american) >= 100;
}

/**
 * American -> decimal odds.
 *   +A  -> 1 + A/100      (e.g. +150 -> 2.50)
 *   -A  -> 1 + 100/A      (e.g. -110 -> 1.9091)
 */
export function americanToDecimal(american: number): number {
  if (!isValidAmerican(american)) throw new RangeError(`Invalid American odds: ${american}`);
  return american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
}

/**
 * Decimal -> American odds (rounded to the nearest integer, as books quote them).
 *   d >= 2 -> +(d-1)*100 ;  d < 2 -> -100/(d-1)
 */
export function decimalToAmerican(decimal: number): number {
  if (!Number.isFinite(decimal) || decimal <= 1) throw new RangeError(`Invalid decimal odds: ${decimal}`);
  return decimal >= 2 ? Math.round((decimal - 1) * 100) : Math.round(-100 / (decimal - 1));
}

/** Implied probability of a decimal price: 1/d (includes the bookmaker margin). */
export function decimalToImplied(decimal: number): number {
  return 1 / decimal;
}

/** Implied probability of an American price (vig included). -110 -> 0.5238, +150 -> 0.4. */
export function americanToImplied(american: number): number {
  return 1 / americanToDecimal(american);
}

/** Fair decimal odds for a probability: 1/p. */
export function probToDecimal(p: number): number {
  return 1 / p;
}

/** Fair American odds for a probability. */
export function probToAmerican(p: number): number {
  return decimalToAmerican(1 / p);
}

/** Overround (bookmaker margin / "vig"): sum of implied probabilities minus 1. */
export function overround(implied: number[]): number {
  return implied.reduce((a, b) => a + b, 0) - 1;
}

/**
 * Multiplicative (a.k.a. proportional / basic normalisation) de-vig:
 *   p_i = pi_i / sum(pi)
 * Spreads the margin across outcomes in proportion to their implied probability.
 * Known weakness: ignores the favourite-longshot bias (books shade longshots more).
 */
export function devigMultiplicative(implied: number[]): number[] {
  const s = implied.reduce((a, b) => a + b, 0);
  return implied.map((p) => p / s);
}

/**
 * Additive de-vig: subtract an equal share of the overround from every outcome,
 *   p_i = pi_i - (sum(pi) - 1)/n
 * If that drives a longshot negative (rare, only with huge margins), it is clamped
 * to a tiny positive value and the vector re-normalised.
 */
export function devigAdditive(implied: number[]): number[] {
  const n = implied.length;
  const m = overround(implied) / n;
  const raw = implied.map((p) => Math.max(p - m, 1e-9));
  const s = raw.reduce((a, b) => a + b, 0);
  return raw.map((p) => p / s);
}

/**
 * Power method de-vig (Vovk & Zhdanov; popularised by Clarke, Kovalchik & Ingram 2017):
 *   p_i = pi_i^k, with k solved so that sum(pi_i^k) = 1.
 * With an overround (sum > 1) we get k > 1, which shrinks small probabilities
 * proportionally more than large ones -> corrects the favourite-longshot bias.
 * k is found by bisection (sum(pi^k) is strictly decreasing in k for pi in (0,1)).
 */
export function devigPower(implied: number[]): number[] {
  if (implied.some((p) => !(p > 0 && p < 1))) return devigMultiplicative(implied);
  const f = (k: number) => implied.reduce((a, p) => a + Math.pow(p, k), 0) - 1;
  let lo = 1e-6; // f(lo) ~ n - 1 > 0
  let hi = 1;
  while (f(hi) > 0 && hi < 1e6) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-14) break;
  }
  const k = (lo + hi) / 2;
  // remove any residual rounding error
  return devigMultiplicative(implied.map((p) => Math.pow(p, k)));
}

/**
 * Shin's insider-trading parameter z (Shin 1993; Jullien & Salanié 1994 formulation).
 * Fair probabilities given z and implied probabilities pi_i with booksum B = sum(pi):
 *   p_i(z) = ( sqrt( z^2 + 4(1 - z) * pi_i^2 / B ) - z ) / ( 2(1 - z) )
 * z in (0,1) is solved so that sum p_i(z) = 1. sum p_i(0) = sqrt(B) > 1 and the sum
 * decreases monotonically to sum(pi^2)/B < 1 as z -> 1, so bisection is safe.
 * Returns 0 when there is no overround (Shin is undefined for B <= 1).
 */
export function shinZ(implied: number[]): number {
  const B = implied.reduce((a, b) => a + b, 0);
  if (!(B > 1)) return 0;
  const sumAt = (z: number) =>
    implied.reduce((a, pi) => a + (Math.sqrt(z * z + (4 * (1 - z) * pi * pi) / B) - z) / (2 * (1 - z)), 0);
  let lo = 0;
  let hi = 1 - 1e-12;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (sumAt(mid) > 1) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-15) break;
  }
  return (lo + hi) / 2;
}

/** Shin (1993) de-vig using the z from {@link shinZ}. Falls back to multiplicative if B <= 1. */
export function devigShin(implied: number[]): number[] {
  const B = implied.reduce((a, b) => a + b, 0);
  if (!(B > 1)) return devigMultiplicative(implied);
  const z = shinZ(implied);
  const p = implied.map((pi) => (Math.sqrt(z * z + (4 * (1 - z) * pi * pi) / B) - z) / (2 * (1 - z)));
  return devigMultiplicative(p); // residual is ~1e-15; normalise for exactness
}

/** Dispatch to a de-vig method. Works for any n-way market (2-way, 3-way, ...). */
export function devig(implied: number[], method: DevigMethod = "power"): number[] {
  switch (method) {
    case "multiplicative":
      return devigMultiplicative(implied);
    case "additive":
      return devigAdditive(implied);
    case "power":
      return devigPower(implied);
    case "shin":
      return devigShin(implied);
  }
}

/** Convenience: de-vig a set of American prices. */
export function devigAmerican(prices: number[], method: DevigMethod = "power"): number[] {
  return devig(prices.map(americanToImplied), method);
}

/** Expected value per 1 unit staked: EV = p * d - 1 (d = decimal odds incl. stake). */
export function expectedValue(p: number, decimal: number): number {
  return p * decimal - 1;
}

/**
 * Full Kelly criterion for a single binary bet (Kelly 1956):
 *   f* = (b*p - q) / b,  b = d - 1 (net odds), q = 1 - p
 * Clamped at 0: never bet a negative-EV proposition.
 */
export function kellyFraction(p: number, decimal: number): number {
  const b = decimal - 1;
  if (!(b > 0)) return 0;
  const f = (b * p - (1 - p)) / b;
  return f > 0 ? f : 0; // also maps NaN (bad input) to 0; Math.max(0, NaN) would be NaN
}
