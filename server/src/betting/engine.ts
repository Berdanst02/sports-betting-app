// Quant engine: OddsSnapshot + BetAnalysisRequest -> BetCard (without strategistReport).
//
// Pipeline per game and market:
//   1. price each selection at every target book that lists it (its own line), and keep the best one:
//      highest price at the same line, else highest EV across lines (line shopping). If no target book
//      lists the game, the best available price elsewhere is used and flagged (offeredAtTarget = false).
//   2. consensus fair probability from all books except the one whose price is used (math/consensus.ts)
//   3. implied prob, edge, EV = p*d - 1, Kelly f* = (bp - q)/b, fractional-Kelly stake
//   4. confidence grade + human-readable notes
// Then value list, most-likely list, and parlays (math/parlays.ts).

import { REFERENCE_ONLY } from "./math/consensus.js";
import type { AltPrice, BetAnalysisRequest, BetCandidate, BetCard, BookMarket, GameOdds, MarketKey, OddsSnapshot, Parlay } from "./types.js";
import { americanToDecimal, americanToImplied, expectedValue, isValidAmerican, kellyFraction } from "./math/odds.js";
import { consensusFair, expectedOutcomeNames, isLine, modalLine, type ConsensusResult } from "./math/consensus.js";
import { LEAGUE_PARAMS, marginSd, totalSd, usesNormalModel } from "./math/models.js";
import { bestValueParlays, BEST_VALUE_LEG_USES, MAX_PARLAY_LEG_PROB, PARLAY_NOTES, SAFEST_LEG_USES, safestParlays, stakeFor } from "./math/parlays.js";

export const MAX_STAKE_FRACTION = 0.05;
export const SUSPICIOUS_EV = 0.1;
/** Below this fair probability (~+3000), de-vigged estimates are too noisy to claim an edge (longshot bias). */
export const MIN_VALUE_PROB = 0.03;
const HIGH_DISPERSION = 0.04;
const HIGH_CONF_DISPERSION = 0.025;
const STALE_MINUTES = 60;

export const RESPONSIBLE_GAMBLING =
  "No method guarantees profit; markets are efficient; bet only what you can afford to lose; 1-800-GAMBLER.";

interface PricedOutcome {
  name: string;
  price: number;
  point?: number;
  book: string;
}

function findOutcome(m: BookMarket, name: string) {
  const lower = name.toLowerCase();
  return m.outcomes.find((o) => o.name === name) ?? m.outcomes.find((o) => o.name.toLowerCase() === lower);
}

function samePoint(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return Math.abs(a - b) < 1e-9;
}

/** Point an outcome must carry for a given market, given the home spread / total line. */
function pointFor(game: GameOdds, market: MarketKey, name: string, line: number | undefined): number | undefined {
  if (market === "h2h" || line === undefined) return undefined;
  if (market === "totals") return line;
  return name === game.home ? line : -line;
}

/** Best (highest decimal) price for an outcome at an exact point across the given books. */
function bestPriceAt(markets: BookMarket[], name: string, point: number | undefined): PricedOutcome | undefined {
  let best: PricedOutcome | undefined;
  for (const m of markets) {
    const o = findOutcome(m, name);
    if (!o || !isValidAmerican(o.price) || !samePoint(o.point, point)) continue;
    if (REFERENCE_ONLY.has(m.book.toLowerCase())) continue; // prediction markets inform the consensus only
    if (!best || americanToDecimal(o.price) > americanToDecimal(best.price)) best = { name, price: o.price, point: o.point, book: m.book };
  }
  return best;
}

/** Target book's complete market at its own line, or undefined if missing/malformed. */
function targetOutcomes(game: GameOdds, market: MarketKey, tgt: BookMarket | undefined): { line?: number; outs: PricedOutcome[] } | undefined {
  if (!tgt) return undefined;
  const names = expectedOutcomeNames(game, market);
  const outs = names.map((n) => findOutcome(tgt, n));
  if (outs.some((o) => !o || !isValidAmerican(o.price))) return undefined;
  let line: number | undefined;
  if (market === "spreads") {
    line = outs[0]!.point;
    if (!isLine(line) || !isLine(outs[1]!.point) || Math.abs(line + outs[1]!.point) > 1e-9) return undefined;
  } else if (market === "totals") {
    line = outs[0]!.point;
    if (!isLine(line) || !isLine(outs[1]!.point) || !samePoint(line, outs[1]!.point)) return undefined;
  }
  return { line, outs: outs.map((o, i) => ({ name: names[i]!, price: o!.price, point: o!.point, book: tgt.book })) };
}

function gradeConfidence(fr: ConsensusResult, ev: number): BetCandidate["confidence"] {
  if (fr.lowConfidence || fr.booksCompared < 3 || ev > SUSPICIOUS_EV) return "low";
  if (fr.booksCompared >= 5 && fr.includesSharp && fr.dispersion <= HIGH_CONF_DISPERSION && fr.keyNumbers.length === 0) return "high";
  return "medium";
}

function fmtAmerican(a: number): string {
  return a > 0 ? `+${a}` : `${a}`;
}

function fmtPoint(p: number): string {
  return p > 0 ? `+${p}` : `${p}`;
}

/**
 * Candidates priced by the self de-vig fallback. That fair price is the target's own (plus at most one
 * other book's) price minus its margin, so "no value is claimed": a positive EV there only appears when
 * the quoted market sums to under 100% (a data error), and such candidates never become value bets.
 */
const selfDevigged = new WeakSet<BetCandidate>();

/**
 * Books the user bets at: request.targetBooks if non-empty, else [targetBook]; trimmed, de-duplicated, in
 * the user's order, minus reference-only venues (prediction markets inform the consensus only).
 */
export function targetBooksOf(req: Pick<BetAnalysisRequest, "targetBook" | "targetBooks">): string[] {
  const raw = req.targetBooks && req.targetBooks.length > 0 ? req.targetBooks : [req.targetBook];
  const out: string[] = [];
  for (const b of raw) {
    const k = typeof b === "string" ? b.trim() : "";
    if (k && !out.includes(k) && !REFERENCE_ONLY.has(k.toLowerCase())) out.push(k);
  }
  return out;
}

/**
 * Price every outcome of a market at one book's complete market (its own line). The consensus excludes
 * that book. Returns null when no consensus can be formed at all.
 */
function priceAt(
  game: GameOdds,
  market: MarketKey,
  markets: BookMarket[],
  line: number | undefined,
  outs: PricedOutcome[],
  excludeBook: string,
  tgtMarket: BookMarket | undefined,
  offeredAtTarget: boolean,
  targets: string[],
  req: BetAnalysisRequest,
  fetchedAtMs: number,
): BetCandidate[] | null {
  const expectedTotal = usesNormalModel(game.league) ? undefined : (modalLine(game, "totals") ?? LEAGUE_PARAMS[game.league].defaultExpectedTotal);
  const fr = consensusFair(game, market, { targetBook: excludeBook, targetPoint: line, expectedTotal });
  if (!fr) return null;

  const out: BetCandidate[] = [];
  for (const o of outs) {
    const fairProb = fr.fairProbs[o.name];
    if (fairProb === undefined) continue;
    const decimalOdds = americanToDecimal(o.price);
    const impliedProb = americanToImplied(o.price);
    const ev = expectedValue(fairProb, decimalOdds);
    const kellyFull = kellyFraction(fairProb, decimalOdds);
    const best = bestPriceAt(markets, o.name, o.point);
    const notes: string[] = [];

    if (!offeredAtTarget)
      notes.push(`Not offered at target book${targets.length > 1 ? "s" : ""} (${targets.join(", ") || req.targetBook}); using best available price at ${o.book}.`);
    if (fr.lowConfidence) notes.push(fr.method);
    if (fr.translatedBooks > 0 && line !== undefined) {
      const how =
        market === "spreads"
          ? usesNormalModel(game.league)
            ? `normal margin model (sigma=${marginSd(game.league)})`
            : "Poisson/Skellam goals model"
          : usesNormalModel(game.league)
            ? `normal total model (sigma=${totalSd(game.league)})`
            : "Poisson total model";
      notes.push(`${fr.translatedBooks} book(s) hang a different line; their fair probabilities were translated to ${market === "spreads" ? fmtPoint(o.point!) : line} with the ${how}.`);
    }
    if (fr.keyNumbers.length > 0) {
      notes.push(
        `Line translation crosses NFL key number(s) ${fr.keyNumbers.join(" & ")}: margins land on 3/7 far more often than the normal model assumes, so it understates the value of that half point. Treat this fair probability with extra caution.`,
      );
    }
    if (market === "spreads" && o.point !== undefined && Number.isInteger(o.point) && usesNormalModel(game.league)) {
      notes.push("Whole-number spread: a push (stake returned) is possible; the continuous margin model ignores pushes.");
    }
    if (fr.dispersion > HIGH_DISPERSION) notes.push(`Books disagree (fair-prob stdev ${(fr.dispersion * 100).toFixed(1)}%): possible news, injury, or stale lines.`);
    if (ev > SUSPICIOUS_EV) notes.push(`EV > ${SUSPICIOUS_EV * 100}% — likely stale line or data error, verify before betting.`);
    if (best && best.book !== o.book && americanToDecimal(best.price) > decimalOdds) {
      notes.push(`Better price at ${best.book}: ${fmtAmerican(best.price)} vs ${fmtAmerican(o.price)}.`);
    }
    if (offeredAtTarget && tgtMarket?.lastUpdate && Number.isFinite(fetchedAtMs)) {
      const ageMin = (fetchedAtMs - Date.parse(tgtMarket.lastUpdate)) / 60000;
      if (ageMin > STALE_MINUTES) notes.push(`Target price last updated ${Math.round(ageMin)} min before the snapshot; it may have moved.`);
    }
    if (ev <= 0) notes.push("No edge at this price (EV <= 0).");

    if (fr.fallback === "self-devig" && ev > 0) notes.push("Positive EV only because this market's prices sum to under 100% (likely a data error); not treated as a value bet.");

    const cand: BetCandidate = {
      id: `${game.id}|${market}|${o.name}|${o.point ?? ""}`,
      gameId: game.id,
      league: game.league,
      game: `${game.away} @ ${game.home}`,
      commence: game.commence,
      market,
      selection: o.name,
      point: o.point,
      book: o.book,
      americanOdds: o.price,
      decimalOdds,
      impliedProb,
      fairProb,
      fairProbMethod: fr.method,
      edge: fairProb - impliedProb,
      ev,
      kellyFull,
      stake: stakeFor(kellyFull, req.bankroll, req.kellyMultiplier, MAX_STAKE_FRACTION),
      booksCompared: fr.booksCompared,
      bestPrice: best ? { book: best.book, americanOdds: best.price } : undefined,
      confidence: gradeConfidence(fr, ev),
      notes,
      offeredAtTarget,
    };
    if (fr.fallback === "self-devig") selfDevigged.add(cand);
    out.push(cand);
  }
  return out;
}

/**
 * Best of one selection's prices across the target books: at the same line the highest price wins (ties:
 * the earlier book in the user's list); across different lines, the higher EV wins (each line has its own
 * fair probability, so price alone can't compare them).
 */
function pickBest(all: BetCandidate[]): BetCandidate {
  // A price with EV > 10% is almost always a stale line: never let it beat a sane price at another book.
  const sane = all.filter((v) => !isSuspicious(v));
  const variants = sane.length > 0 ? sane : all;
  const byLine = new Map<string, BetCandidate>();
  for (const v of variants) {
    const k = String(v.point ?? "");
    const cur = byLine.get(k);
    if (!cur || v.decimalOdds > cur.decimalOdds + 1e-12) byLine.set(k, v);
  }
  let best: BetCandidate | undefined;
  for (const v of byLine.values()) if (!best || v.ev > best.ev + 1e-12) best = v;
  return best!;
}

/** All candidates for one game + market. */
function candidatesFor(game: GameOdds, market: MarketKey, req: BetAnalysisRequest, targets: string[], fetchedAtMs: number, warnings: string[]): BetCandidate[] {
  const markets = game.markets.filter((m) => m.key === market);
  if (markets.length === 0) return [];
  const names = expectedOutcomeNames(game, market);

  // 1. Every target book that lists a complete market, each at its own line, consensus excluding that book.
  const perBook: BetCandidate[][] = [];
  let offered = false;
  for (const b of targets) {
    const tgtMarket = markets.find((m) => m.book === b);
    const tgt = targetOutcomes(game, market, tgtMarket);
    if (!tgt) continue;
    offered = true;
    const priced = priceAt(game, market, markets, tgt.line, tgt.outs, b, tgtMarket, true, targets, req, fetchedAtMs);
    if (priced) perBook.push(priced);
  }
  if (offered && perBook.length === 0) {
    warnings.push(`${game.away} @ ${game.home}: no usable ${market} market to price.`);
    return [];
  }
  if (perBook.length === 1) return perBook[0]!;
  if (perBook.length > 1) {
    const out: BetCandidate[] = [];
    for (const n of names) {
      const variants = perBook.map((list) => list.find((c) => c.selection === n)).filter((c): c is BetCandidate => !!c);
      if (variants.length === 0) continue;
      const best = pickBest(variants);
      const others = variants.filter((v) => v !== best);
      if (others.length) {
        best.altPrices = others.map(
          (v): AltPrice => ({
            book: v.book,
            americanOdds: v.americanOdds,
            ...(v.point !== undefined ? { point: v.point } : {}),
            fairProb: v.fairProb,
            fairProbMethod: v.fairProbMethod,
            booksCompared: v.booksCompared,
            confidence: v.confidence,
          }),
        );
        const fmtAlt = (v: BetCandidate) => `${v.book} ${v.point !== undefined && v.point !== best.point ? `${market === "spreads" ? fmtPoint(v.point) : v.point} ` : ""}${fmtAmerican(v.americanOdds)}${isSuspicious(v) ? " (EV > 10%: likely stale, skipped)" : ""}`;
        best.notes.unshift(`Best of your books: ${fmtAmerican(best.americanOdds)} at ${best.book} (also ${others.map(fmtAlt).join(", ")}).`);
      }
      out.push(best);
    }
    return out;
  }

  // 2. Fallback: no target book lists this market -> best available price elsewhere (flagged).
  const line = market === "h2h" ? undefined : modalLine(game, market);
  if (market !== "h2h" && line === undefined) return [];
  const priced = names.map((n) => bestPriceAt(markets, n, pointFor(game, market, n, line)));
  if (priced.some((p) => !p)) return [];
  const exclude = targets[0] ?? req.targetBook;
  const out = priceAt(game, market, markets, line, priced as PricedOutcome[], exclude, undefined, false, targets, req, fetchedAtMs);
  if (!out) {
    warnings.push(`${game.away} @ ${game.home}: no usable ${market} market to price.`);
    return [];
  }
  return out;
}

/** An AltPrice expanded back into a full candidate (used for same-book parlay legs). */
function altCandidate(c: BetCandidate, a: AltPrice, req: Pick<BetAnalysisRequest, "bankroll" | "kellyMultiplier">): BetCandidate {
  const decimalOdds = americanToDecimal(a.americanOdds);
  const impliedProb = americanToImplied(a.americanOdds);
  const ev = expectedValue(a.fairProb, decimalOdds);
  const kellyFull = kellyFraction(a.fairProb, decimalOdds);
  const { altPrices: _drop, ...base } = c;
  return {
    ...base,
    id: `${c.gameId}|${c.market}|${c.selection}|${a.point ?? ""}`,
    point: a.point,
    book: a.book,
    americanOdds: a.americanOdds,
    decimalOdds,
    impliedProb,
    fairProb: a.fairProb,
    fairProbMethod: a.fairProbMethod,
    edge: a.fairProb - impliedProb,
    ev,
    kellyFull,
    stake: stakeFor(kellyFull, req.bankroll, req.kellyMultiplier, MAX_STAKE_FRACTION),
    booksCompared: a.booksCompared,
    confidence: a.confidence,
    notes: [
      `Priced at ${a.book} so every leg of this parlay is at one book (best price for this pick among your books: ${fmtAmerican(c.americanOdds)} at ${c.book}).`,
      ...(ev <= 0 ? ["No edge at this price (EV <= 0)."] : []),
    ],
    offeredAtTarget: true,
  };
}

/**
 * Candidates the user can actually bet: those offered at a target book. If NONE is (none of the user's
 * books is in the odds data), every candidate is kept, as before, priced at the best book elsewhere.
 */
function bettable(candidates: BetCandidate[]): BetCandidate[] {
  const at = candidates.filter((c) => c.offeredAtTarget !== false);
  return at.length > 0 ? at : candidates;
}

export function methodology(req: BetAnalysisRequest): string[] {
  const books = targetBooksOf(req);
  const multi = books.length > 1;
  return [
    multi
      ? `Line shopping across your books (${books.join(", ")}): each pick is priced at every one of them that lists it, at that book's own line, and the best is kept (highest price at the same line; highest EV when the lines differ). Picks none of your books lists are priced at the best book elsewhere, shown on the full board only, and left out of the pick lists and parlays.`
      : `Prices are taken from ${books[0] ?? req.targetBook}; if it doesn't list a game/market, the best available price elsewhere is shown on the full board (flagged) but left out of the pick lists and parlays.`,
    `Fair probabilities come from a no-vig market consensus that EXCLUDES the book whose price is used${multi ? " (your other books stay in the consensus)" : ""}: each other book's margin is removed with the power method (p_i = pi_i^k, k solved so the probabilities sum to 1), or Shin's (1993) method for 3-way soccer moneylines; both correct for the favourite-longshot bias. Prediction markets (Kalshi, Polymarket) inform the consensus but are never offered as the price to bet.`,
    "Books are weighted by sharpness: Pinnacle 3x; Circa, Bookmaker, BetCris, LowVig, BetOnline 2x; all others 1x.",
    "When books hang different spreads/totals, each book's fair probability is moved to the priced line with a scoring model: final margin ~ Normal(-spread, sigma) and total ~ Normal(total, sigma_T) for football/basketball (sigma: NFL 13.5, NCAAF 16, NBA 12, NCAAB 11, WNBA 11); independent Poisson scores (Skellam margin) for soccer, hockey and baseball.",
    "If fewer than 2 other books price a market, the moneyline is derived from the consensus spread via the normal model, or else the priced book is simply de-vigged (low confidence, no value claimed).",
    "Edge = fair prob - implied prob. EV per $1 = fair prob x decimal odds - 1 (expected profit per $1 staked). Full Kelly f* = (b*p - q)/b with b = decimal - 1 (0 if negative).",
    `Stake = bankroll x full Kelly x ${req.kellyMultiplier} (fractional Kelly), capped at ${MAX_STAKE_FRACTION * 100}% of bankroll, rounded to cents.`,
    "Confidence: high = 5+ books including a sharp book, low disagreement, no key-number translation and EV <= 10%; low = fallback pricing, < 3 books, or EV > 10% (usually a stale line); otherwise medium. EV > 10% prices are left out of every pick list and parlay (still on the full board), and that book's other +EV prices in the same game are graded low (same stale feed).",
    "Parlays use legs from different games only and assume independence: odds and probabilities multiply. Best-value parlays use only +EV legs, ranked by EV." +
      (multi ? " Every leg of a parlay is priced at the same one of your books (a parlay is one ticket), at that book's own price and line." : ""),
    `'Safest' parlays are a payout ladder: starting at even money (or at the 'Bigger payouts only' floor when that is on), each payout band (e.g. +25-99%, +100-199%, +200-399%, +400% or more) gets its highest hit-probability parlays. ${req.onlyPositiveEv ? "With 'positive expected profit only' on, they are built from +EV legs only, so every one is +EV." : "They are usually -EV."}`,
    `Parlay legs: no leg above ${Math.round(MAX_PARLAY_LEG_PROB * 100)}% to win (a -1300 or shorter leg adds almost no payout but keeps the full margin and the risk of a bad quote), no low-confidence legs, and none a Claude analyst flagged "avoid". For variety, one leg appears in at most ${SAFEST_LEG_USES} safest parlays (${BEST_VALUE_LEG_USES} best-value parlays).`,
    ...(req.onlyPositiveEv
      ? ["'Positive expected profit only': the most-likely list and both parlay lists keep only picks with EV > 0 (value bets already need EV >= your minimum). Under independence a parlay of +EV legs is itself +EV."]
      : []),
  ];
}

/** EV above SUSPICIOUS_EV: almost always a stale line or scrape error, not a real edge. */
function isSuspicious(c: Pick<BetCandidate, "ev">): boolean {
  return c.ev > SUSPICIOUS_EV;
}

/** Self de-vigged picks and suspicious (EV > 10%) prices never count as +EV (their "edge" is a data error). */
function isPositiveEv(c: BetCandidate): boolean {
  return c.ev > 0 && !selfDevigged.has(c) && !isSuspicious(c);
}

/**
 * Stale-feed guard: when a book shows a suspicious price (EV > 10%) in one market of a game, its other
 * markets in that game usually come from the same stale feed. Downgrade that book's +EV prices there to
 * low confidence (keeps them out of parlays, flags them in the lists). Alt prices are checked the same way.
 */
function flagStaleSiblings(all: BetCandidate[]): void {
  const altEv = (a: AltPrice) => expectedValue(a.fairProb, americanToDecimal(a.americanOdds));
  const stale = new Set<string>();
  for (const c of all) {
    if (isSuspicious(c)) stale.add(`${c.gameId}|${c.book}`);
    for (const a of c.altPrices ?? []) if (altEv(a) > SUSPICIOUS_EV) stale.add(`${c.gameId}|${a.book}`);
  }
  if (stale.size === 0) return;
  for (const c of all) {
    if (c.ev > 0 && !isSuspicious(c) && c.confidence !== "low" && stale.has(`${c.gameId}|${c.book}`)) {
      c.confidence = "low";
      c.notes.push(`${c.book} shows a likely stale line (EV > ${SUSPICIOUS_EV * 100}%) in another market of this game, so this price may be stale too: verify before betting.`);
    }
    for (const a of c.altPrices ?? []) {
      const ev = altEv(a);
      if (ev > 0 && ev <= SUSPICIOUS_EV && stale.has(`${c.gameId}|${a.book}`)) a.confidence = "low";
    }
  }
}

/**
 * Best-value and safest parlay lists from any candidate array (the engine's own, or card.allCandidates
 * after Claude analysts attached verdicts: legs with ai.verdict "avoid" are dropped). Applies the
 * minPayout floor inside the search (before the top-N cut), keeps long shots under MIN_VALUE_PROB out
 * of best-value legs (de-vig noise), builds the safest payout ladder, and caps how often a leg repeats.
 * Multi-book: each candidate also yields its altPrices at the other target books, and every parlay's
 * legs are priced at one book. onlyPositiveEv: only +EV legs (so every parlay is +EV) and only +EV parlays.
 */
export function buildParlayLists(candidates: BetCandidate[], req: BetAnalysisRequest): { bestValue: Parlay[]; safest: Parlay[] } {
  const minPay = req.minPayout ?? 0;
  const minHit = req.minHitProb ?? 0;
  const posOnly = !!req.onlyPositiveEv;
  const paysEnough = (p: Parlay) => p.decimalOdds - 1 >= minPay - 1e-9 && p.prob >= minHit - 1e-12 && (!posOnly || p.ev > 0);
  const expanded = bettable(candidates).flatMap((c) => [c, ...(c.altPrices ?? []).map((a) => altCandidate(c, a, req))]);
  const sameBook = new Set(expanded.map((c) => c.book)).size > 1;
  const legs = expanded.filter((c) => c.ai?.verdict !== "avoid" && c.fairProb >= minHit && (!posOnly || isPositiveEv(c)));
  const opts = {
    minProb: minHit,
    maxLegs: req.maxParlayLegs,
    bankroll: req.bankroll,
    kellyMultiplier: req.kellyMultiplier,
    maxStakeFraction: MAX_STAKE_FRACTION,
    sameBook,
  };
  const bestValue = bestValueParlays(
    legs.filter((c) => c.fairProb >= MIN_VALUE_PROB),
    { ...opts, minDecimal: 1 + minPay },
  ).filter(paysEnough);
  // With the payout switch on, the safest ladder starts at the user's floor instead of even money.
  const safest = safestParlays(legs, { ...opts, minDecimal: minPay > 0 ? 1 + minPay : 2 }).filter(paysEnough);
  return { bestValue, safest };
}

function selectionLabel(c: BetCandidate): string {
  if (c.point === undefined) return c.market === "h2h" ? `${c.selection} (moneyline)` : c.selection;
  return `${c.selection} ${c.market === "spreads" ? fmtPoint(c.point) : c.point}`;
}

const pct1 = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

/**
 * Build the bet card. `now` is injectable for testing (defaults to the current time).
 */
export function buildCard(snapshot: OddsSnapshot, req: BetAnalysisRequest, now: Date = new Date()): BetCard {
  const warnings: string[] = [...snapshot.warnings];
  const nowMs = now.getTime();
  const horizonMs = nowMs + req.hoursAhead * 3600_000;
  const fetchedAtMs = Date.parse(snapshot.fetchedAt);
  const targets = targetBooksOf(req);
  const asked = req.targetBooks && req.targetBooks.length > 0 ? req.targetBooks : [req.targetBook];
  const refOnly = [...new Set(asked.filter((b) => REFERENCE_ONLY.has(String(b).trim().toLowerCase())))];
  if (refOnly.length)
    warnings.push(`${refOnly.join(", ")}: prediction market(s) are used only as reference prices in the consensus, never as the price to bet.`);

  const games = snapshot.games.filter((g) => {
    if (req.leagues.length > 0 && !req.leagues.includes(g.league)) return false;
    const t = Date.parse(g.commence);
    return Number.isFinite(t) && t > nowMs && t <= horizonMs;
  });

  const booksSeen = [...new Set(games.flatMap((g) => g.markets.map((m) => m.book)))].sort();
  if (games.length > 0) {
    const missing = targets.filter((b) => !booksSeen.includes(b));
    if (targets.length <= 1 && missing.length === 1) {
      warnings.push(`Target book "${missing[0]}" was not found in the odds data; candidates use the best available price at other books.`);
    } else if (targets.length === 0 || missing.length === targets.length) {
      warnings.push(`None of your books (${targets.join(", ") || "none selected"}) was found in the odds data; candidates use the best available price at other books.`);
    } else if (missing.length) {
      warnings.push(`Not in the odds data: ${missing.join(", ")} (the other books you picked are used).`);
    }
  }
  if (games.length === 0) warnings.push("No games found for the selected leagues within the time window.");

  const all: BetCandidate[] = [];
  for (const g of games) {
    for (const market of req.markets) {
      all.push(...candidatesFor(g, market, req, targets, fetchedAtMs, warnings));
    }
  }
  flagStaleSiblings(all);
  // Only picks at the user's books go into the lists (unless none of their books is in the data at all).
  const pickable = bettable(all);
  const offBook = all.length - pickable.length;
  if (offBook > 0) {
    const nGames = new Set(all.filter((c) => c.offeredAtTarget === false).map((c) => c.gameId)).size;
    warnings.push(
      `${offBook} pick(s) in ${nGames} game(s) aren't offered at your book${targets.length > 1 ? "s" : ""} (${targets.join(", ")}): they appear on the full board priced elsewhere, but not in the pick lists or parlays.`,
    );
  }

  // Profit-if-it-wins floor (e.g. 10% = skip heavy favorites like -1200 that win only $0.83 per $10).
  const minPay = req.minPayout ?? 0;
  const minHit = req.minHitProb ?? 0;
  const posOnly = !!req.onlyPositiveEv;
  const paysEnough = (dec: number) => dec - 1 >= minPay - 1e-9;
  const likelyEnough = (c: BetCandidate) => c.fairProb >= minHit - 1e-12;
  const valueBets = pickable
    .filter(
      (c) =>
        c.ev >= req.minEv && (!posOnly || c.ev > 0) && c.fairProb >= MIN_VALUE_PROB && paysEnough(c.decimalOdds) && likelyEnough(c) && !selfDevigged.has(c) && !isSuspicious(c) && c.confidence !== "low",
    )
    .sort((a, b) => b.ev - a.ev)
    .slice(0, 50);

  const mostLikely = pickable
    .filter((c) => c.fairProb <= 0.97 && paysEnough(c.decimalOdds) && likelyEnough(c) && !isSuspicious(c) && (!posOnly || (isPositiveEv(c) && c.confidence !== "low")))
    .sort((a, b) => b.fairProb - a.fairProb)
    .slice(0, 15);

  const { bestValue, safest } = buildParlayLists(all, req);

  // Best EV among the picks the user can bet (self de-vigged and EV > 10% prices excluded: their EV is a data artefact).
  let bestEv: BetCandidate | undefined;
  for (const c of pickable) if (!selfDevigged.has(c) && !isSuspicious(c) && (!bestEv || c.ev > bestEv.ev)) bestEv = c;
  const bestEvSeen: BetCard["bestEvSeen"] = bestEv
    ? {
        ev: bestEv.ev,
        selection: selectionLabel(bestEv),
        book: bestEv.book,
        americanOdds: bestEv.americanOdds,
        game: bestEv.game,
        market: bestEv.market,
        fairProb: bestEv.fairProb,
        id: bestEv.id,
      }
    : null;
  const bestText = bestEv ? `best was ${bestEvSeen!.selection} ${fmtAmerican(bestEv.americanOdds)} at ${bestEv.book} in ${bestEv.game} (EV ${pct1(bestEv.ev)})` : "";

  // Low confidence = stale-looking line, few books, or a wide line translation: the "edge" is more likely a data
  // problem than a real price, so it never becomes a recommended bet (it stays on the All markets board).
  const lowConf = pickable.filter((c) => c.ev >= req.minEv && c.ev > 0 && c.confidence === "low" && !isSuspicious(c));
  if (lowConf.length)
    warnings.push(
      `${lowConf.length} low-confidence +EV price(s) left out of value bets (likely stale line or too few books): ${lowConf
        .slice(0, 4)
        .map((c) => `${c.selection}${c.point != null ? ` ${c.point > 0 ? "+" : ""}${c.point}` : ""} at ${c.book} (EV +${(c.ev * 100).toFixed(1)}%)`)
        .join("; ")}${lowConf.length > 4 ? "…" : ""}. They stay on the All markets board.`,
    );
  const longshots = pickable.filter((c) => c.ev >= req.minEv && c.fairProb < MIN_VALUE_PROB).length;
  if (longshots)
    warnings.push(`${longshots} extreme long shot(s) (under ${MIN_VALUE_PROB * 100}% to win) left out of value bets: their "edge" is within the noise of the de-vig.`);
  if (minHit > 0) {
    const cut = pickable.filter((c) => c.ev >= req.minEv && c.fairProb >= MIN_VALUE_PROB && !likelyEnough(c)).length;
    if (cut) warnings.push(`${cut} +EV bet(s) hidden because their hit chance is under ${Math.round(minHit * 100)}%.`);
  }
  if (minPay > 0) {
    const cut = pickable.filter((c) => c.ev >= req.minEv && !paysEnough(c.decimalOdds)).length;
    if (cut) warnings.push(`${cut} +EV bet(s) hidden because they pay less than ${Math.round(minPay * 100)}% profit if they win.`);
  }
  if (posOnly) {
    const pos = pickable.filter(isPositiveEv);
    const where = targets.length > 1 ? "your books" : (targets[0] ?? "your book");
    if (pos.length === 0) {
      warnings.push(`No bet at ${where} had positive expected profit${bestText ? `; ${bestText}` : ""}. Passing is the correct play; adding more books to shop lines may help.`);
    } else {
      if (mostLikely.length === 0)
        warnings.push(`${pos.length} pick(s) at ${where} have positive expected profit, but none meet your hit-chance / payout filters.`);
      if (bestValue.length === 0 && safest.length === 0)
        warnings.push(
          `No positive-EV parlay fits your filters: a parlay needs 2+ +EV legs from different games${targets.length > 1 ? " at the same book" : ""} (${pos.length} +EV pick(s) available).`,
        );
    }
  }

  const suspicious = pickable.filter(isSuspicious).sort((a, b) => b.ev - a.ev);
  if (suspicious.length) {
    const ex = suspicious
      .slice(0, 3)
      .map((c) => `${selectionLabel(c)} ${fmtAmerican(c.americanOdds)} at ${c.book} (EV ${pct1(c.ev)})`)
      .join("; ");
    warnings.push(
      `${suspicious.length} pick(s) show EV above ${SUSPICIOUS_EV * 100}% (${ex}): that is almost always a stale line or a scrape error, so they are left out of the pick lists and parlays (still on the All markets board).`,
    );
  }
  if (req.maxParlayLegs > 6) warnings.push("Parlays are limited to 6 legs.");
  warnings.push(RESPONSIBLE_GAMBLING);

  return {
    generatedAt: now.toISOString(),
    request: req,
    source: snapshot.source,
    gamesAnalyzed: games.length,
    booksSeen,
    valueBets,
    mostLikely,
    parlays: { bestValue, safest },
    allCandidates: all,
    strategistReport: undefined,
    methodology: [...methodology(req), ...PARLAY_NOTES],
    warnings,
    bestEvSeen,
    targetBooks: targets,
  };
}
