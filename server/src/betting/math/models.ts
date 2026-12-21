// Scoring models used to move a fair probability from one line to another
// (e.g. consensus books at -3 while the target book hangs -3.5), and to derive
// a moneyline probability from a spread when no moneyline consensus exists.
//
// Two model families:
//  * Normal margin / total model (football, basketball). Final margin ~ N(mu, sigma),
//    final total ~ N(mu_T, sigma_T). This is the classic model of Stern (1991,
//    "On the probability of winning a football game") and is the standard way
//    handicappers convert spreads to win probabilities.
//  * Poisson goals/runs model (soccer, hockey, baseball). Each side's score is an
//    independent Poisson variable (Maher 1982; Dixon & Coles 1997 for soccer);
//    the margin is then Skellam-distributed and the total is Poisson(lambda_h + lambda_a).
//    For MLB this is an approximation: runs are over-dispersed relative to Poisson
//    (a negative binomial fits better), so translated MLB lines are slightly
//    over-confident about tails. Run-line/total translations are only used when
//    books disagree on the line, which is uncommon in MLB.

import type { LeagueKey } from "../types.js";

export type ScoringModel = "normal" | "poisson";

export interface LeagueModelParams {
  model: ScoringModel;
  /** Normal model: standard deviation of final margin (points), around the closing spread. */
  marginSd?: number;
  /** Normal model: standard deviation of final combined score, around the closing total. */
  totalSd?: number;
  /** Poisson model: default expected combined goals/runs if no market total is available. */
  defaultExpectedTotal?: number;
}

/**
 * League parameter table (single source of truth).
 *
 * Margin SDs: commonly used empirical values for the spread of actual results around
 * the closing line: NFL ~13.5 (Stern 1991 found 13.86; 13-14 is the standard modern figure),
 * NCAAF ~16, NBA ~12, NCAAB ~11, WNBA ~11.
 * Total SDs: commonly used empirical values for actual total vs closing total:
 * NFL ~10, NCAAF ~14, NBA ~18, NCAAB ~16, WNBA ~15.
 * Poisson expected totals (only used when no market total exists): recent league
 * scoring averages — NHL ~6.2 goals, MLB ~8.8 runs, top soccer leagues ~2.7-3.0 goals.
 */
export const LEAGUE_PARAMS: Record<LeagueKey, LeagueModelParams> = {
  nfl: { model: "normal", marginSd: 13.5, totalSd: 10 },
  ncaaf: { model: "normal", marginSd: 16, totalSd: 14 },
  nba: { model: "normal", marginSd: 12, totalSd: 18 },
  ncaab: { model: "normal", marginSd: 11, totalSd: 16 },
  wnba: { model: "normal", marginSd: 11, totalSd: 15 },
  mlb: { model: "poisson", defaultExpectedTotal: 8.8 },
  nhl: { model: "poisson", defaultExpectedTotal: 6.2 },
  epl: { model: "poisson", defaultExpectedTotal: 2.85 },
  laliga: { model: "poisson", defaultExpectedTotal: 2.6 },
  bundesliga: { model: "poisson", defaultExpectedTotal: 3.1 },
  seriea: { model: "poisson", defaultExpectedTotal: 2.7 },
  ligue1: { model: "poisson", defaultExpectedTotal: 2.75 },
  mls: { model: "poisson", defaultExpectedTotal: 3.0 },
  ucl: { model: "poisson", defaultExpectedTotal: 3.0 },
};

/** NFL key numbers: margins of exactly 3 and 7 occur far more often than a normal curve predicts. */
export const KEY_NUMBERS: Partial<Record<LeagueKey, number[]>> = { nfl: [3, 7] };

// ---------------------------------------------------------------------------
// Normal distribution
// ---------------------------------------------------------------------------

/**
 * Standard normal CDF, Phi(x).
 * Hart (1968) algorithm 5666 as given by G. West, "Better approximations to cumulative
 * normal functions" (2005). Double-precision accurate (abs. error ~1e-14), well inside
 * the 1e-7 requirement.
 */
export function normalCdf(x: number): number {
  const ax = Math.abs(x);
  let c: number;
  if (ax > 37) {
    c = 0;
  } else {
    const e = Math.exp((-ax * ax) / 2);
    if (ax < 7.07106781186547) {
      let n = 3.52624965998911e-2 * ax + 0.700383064443688;
      n = n * ax + 6.37396220353165;
      n = n * ax + 33.912866078383;
      n = n * ax + 112.079291497871;
      n = n * ax + 221.213596169931;
      n = n * ax + 220.206867912376;
      let d = 8.83883476483184e-2 * ax + 1.75566716318264;
      d = d * ax + 16.064177579207;
      d = d * ax + 86.7807322029461;
      d = d * ax + 296.564248779674;
      d = d * ax + 637.333633378831;
      d = d * ax + 793.826512519948;
      d = d * ax + 440.413735824752;
      c = (e * n) / d;
    } else {
      let b = ax + 0.65;
      b = ax + 4 / b;
      b = ax + 3 / b;
      b = ax + 2 / b;
      b = ax + 1 / b;
      c = e / b / 2.506628274631;
    }
  }
  return x > 0 ? 1 - c : c;
}

/** Standard normal density. */
export function normalPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/**
 * Inverse standard normal CDF, Phi^-1(p).
 * P. J. Acklam's rational approximation (rel. error 1.15e-9), followed by one
 * Newton-Raphson refinement step against {@link normalCdf}.
 */
export function normalInv(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425;
  let x: number;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else if (p <= 1 - pLow) {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  // one Newton step
  const pdf = normalPdf(x);
  if (pdf > 0) x = x - (normalCdf(x) - p) / pdf;
  return x;
}

// ---------------------------------------------------------------------------
// Normal margin / total model (football, basketball)
// ---------------------------------------------------------------------------

export function marginSd(league: LeagueKey): number {
  return LEAGUE_PARAMS[league].marginSd ?? 13.5;
}

export function totalSd(league: LeagueKey): number {
  return LEAGUE_PARAMS[league].totalSd ?? 10;
}

export function usesNormalModel(league: LeagueKey): boolean {
  return LEAGUE_PARAMS[league].model === "normal";
}

/**
 * Probability that a team covers spread `point` given its fair spread.
 * Fair spread S means the team's margin M ~ N(-S, sigma) (S = -3 -> expected to win by 3).
 * Covering `point` means M + point > 0, so
 *   P(cover) = Phi( (point - S) / sigma ).
 * (Continuous model: pushes on integer lines are ignored.)
 */
export function spreadCoverProb(fairSpread: number, point: number, sigma: number): number {
  return normalCdf((point - fairSpread) / sigma);
}

/** Inverse of {@link spreadCoverProb}: the fair spread implied by P(cover at `point`) = p. */
export function fairSpreadFromProb(p: number, point: number, sigma: number): number {
  return point - sigma * normalInv(p);
}

/** Moneyline win probability from a fair spread under the normal model: Phi(-S / sigma). Ties ignored. */
export function winProbFromSpread(fairSpread: number, sigma: number): number {
  return normalCdf(-fairSpread / sigma);
}

/** P(total > line) given a fair (median) total under the normal model: 1 - Phi((line - mean)/sigma). */
export function totalOverProb(fairTotal: number, line: number, sigma: number): number {
  return 1 - normalCdf((line - fairTotal) / sigma);
}

/** Inverse of {@link totalOverProb}: fair total implied by P(over `line`) = p. */
export function fairTotalFromOverProb(p: number, line: number, sigma: number): number {
  return line + sigma * normalInv(p);
}

// ---------------------------------------------------------------------------
// Poisson / Skellam model (soccer, hockey, baseball)
// ---------------------------------------------------------------------------

/** Poisson pmf P(N = k), computed in log space for stability. */
export function poissonPmf(k: number, lambda: number): number {
  if (k < 0 || lambda <= 0) return k === 0 && lambda <= 0 ? 1 : 0;
  let logFact = 0;
  for (let i = 2; i <= k; i++) logFact += Math.log(i);
  return Math.exp(k * Math.log(lambda) - lambda - logFact);
}

function poissonCdf(k: number, lambda: number): number {
  let s = 0;
  for (let i = 0; i <= k; i++) s += poissonPmf(i, lambda);
  return Math.min(1, s);
}

/** True for Asian quarter lines (x.25 / x.75), which split the stake and are not modelled here. */
export function isQuarterLine(x: number): boolean {
  const frac = Math.abs(x * 4) % 2;
  return Math.abs(frac - 1) < 1e-9;
}

function isInteger(x: number): boolean {
  return Math.abs(x - Math.round(x)) < 1e-9;
}

/**
 * P(over `line`) for a Poisson(lambda) total. On integer lines the bet pushes on N == line,
 * and two-way prices are conditional on no push, so we return P(N > L) / (1 - P(N = L)).
 */
export function poissonOverProb(lambda: number, line: number): number {
  if (isInteger(line)) {
    const L = Math.round(line);
    const pPush = poissonPmf(L, lambda);
    const pOver = 1 - poissonCdf(L, lambda);
    return pOver / (1 - pPush);
  }
  return 1 - poissonCdf(Math.floor(line), lambda);
}

/** Solve lambda such that poissonOverProb(lambda, line) = p (bisection; monotone increasing in lambda). */
export function solvePoissonMean(p: number, line: number): number {
  let lo = 0.01;
  let hi = 80;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (poissonOverProb(mid, line) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Skellam cover probability: home goals H ~ Poisson(lh), away goals A ~ Poisson(la), independent.
 * Home covers `point` if H - A + point > 0; integer lines are conditional on no push.
 */
export function skellamCoverProb(lh: number, la: number, point: number): number {
  const maxG = Math.ceil(Math.max(lh, la) + 10 * Math.sqrt(Math.max(lh, la, 1)) + 10);
  const ph: number[] = [];
  const pa: number[] = [];
  for (let k = 0; k <= maxG; k++) {
    ph.push(poissonPmf(k, lh));
    pa.push(poissonPmf(k, la));
  }
  let win = 0;
  let push = 0;
  for (let h = 0; h <= maxG; h++) {
    for (let a = 0; a <= maxG; a++) {
      const v = h - a + point;
      const pr = ph[h]! * pa[a]!;
      if (Math.abs(v) < 1e-9) push += pr;
      else if (v > 0) win += pr;
    }
  }
  return push > 0 ? win / (1 - push) : win;
}

/**
 * Solve the home share s of expected total goals (lh = s*T, la = (1-s)*T) such that
 * skellamCoverProb(lh, la, point) = p. Cover probability is increasing in s.
 */
function solveSkellamShare(p: number, point: number, expectedTotal: number): number {
  let lo = 0.001;
  let hi = 0.999;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (skellamCoverProb(mid * expectedTotal, (1 - mid) * expectedTotal, point) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// ---------------------------------------------------------------------------
// Line translation (league-aware dispatch)
// ---------------------------------------------------------------------------

const clampP = (p: number) => Math.min(1 - 1e-6, Math.max(1e-6, p));

/**
 * Move a fair cover probability `p` for a team at spread `fromPoint` to spread `toPoint`.
 * Normal leagues: P' = Phi( Phi^-1(p) + (toPoint - fromPoint)/sigma ) (same fair spread).
 * Poisson leagues: fit the Skellam home/away split at the expected total, re-evaluate at toPoint.
 * `pointsFromHome` = true if `fromPoint`/`toPoint` are the home team's spread (only matters for
 * Poisson, where the fitted split is attributed to home vs away).
 * Returns null if the translation is not supported (Asian quarter lines).
 */
export function translateSpreadProb(
  league: LeagueKey,
  p: number,
  fromPoint: number,
  toPoint: number,
  expectedTotal?: number,
): number | null {
  if (Math.abs(fromPoint - toPoint) < 1e-9) return p;
  const params = LEAGUE_PARAMS[league];
  if (params.model === "normal") {
    const sigma = marginSd(league);
    return clampP(normalCdf(normalInv(clampP(p)) + (toPoint - fromPoint) / sigma));
  }
  if (isQuarterLine(fromPoint) || isQuarterLine(toPoint)) return null;
  const T = expectedTotal && expectedTotal > 0 ? expectedTotal : (params.defaultExpectedTotal ?? 3);
  // Treat the team as "home" in the Skellam fit; the model is symmetric in labelling.
  const s = solveSkellamShare(clampP(p), fromPoint, T);
  return clampP(skellamCoverProb(s * T, (1 - s) * T, toPoint));
}

/**
 * Move a fair P(over) at `fromLine` to `toLine`.
 * Normal leagues: P' = Phi( Phi^-1(p) - (toLine - fromLine)/sigma_T ).
 * Poisson leagues: solve the Poisson mean from (p, fromLine), re-evaluate at toLine.
 */
export function translateTotalProb(league: LeagueKey, pOver: number, fromLine: number, toLine: number): number | null {
  if (Math.abs(fromLine - toLine) < 1e-9) return pOver;
  const params = LEAGUE_PARAMS[league];
  if (params.model === "normal") {
    const sigma = totalSd(league);
    return clampP(normalCdf(normalInv(clampP(pOver)) - (toLine - fromLine) / sigma));
  }
  if (isQuarterLine(fromLine) || isQuarterLine(toLine)) return null;
  const lambda = solvePoissonMean(clampP(pOver), fromLine);
  return clampP(poissonOverProb(lambda, toLine));
}

/**
 * Key numbers touched when moving a spread from `fromPoint` to `toPoint`.
 * Covering spread X means margin > -X, so the threshold moves from -from to -to; a key
 * margin k (or -k) inside that closed interval changes push/win/loss outcomes on a
 * margin that happens far more often than the normal model assumes. In the NFL roughly
 * 15% of games land on exactly 3 and ~9% on 7 (vs ~3% for a typical number), so the
 * normal model UNDERSTATES the value of a half point across 3 or 7. We flag it rather
 * than applying an un-sourced bump table.
 */
export function keyNumbersCrossed(league: LeagueKey, fromPoint: number, toPoint: number): number[] {
  const keys = KEY_NUMBERS[league];
  if (!keys || Math.abs(fromPoint - toPoint) < 1e-9) return [];
  const lo = Math.min(-fromPoint, -toPoint);
  const hi = Math.max(-fromPoint, -toPoint);
  const out: number[] = [];
  for (const k of keys) {
    if ((k >= lo && k <= hi) || (-k >= lo && -k <= hi)) out.push(k);
  }
  return out;
}
