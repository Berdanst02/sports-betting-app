// Market-consensus fair probabilities.
//
// Method ("no-vig consensus", the standard approach used by sharp bettors and
// odds screens): for a given game + market, take every book EXCEPT the one we
// are betting at, remove each book's margin (power method by default, Shin for
// 3-way soccer moneylines where the draw/longshot bias is strongest), translate
// each book's fair probability to the target book's line with the scoring model
// when books hang different numbers, and take a weighted average in which
// market-making "sharp" books count more. Excluding the target book prevents
// its own (possibly stale) price from pulling the estimate toward itself.

import type { BookMarket, GameOdds, MarketKey } from "../types.js";
import { americanToImplied, devig, isValidAmerican, type DevigMethod } from "./odds.js";
import {
  fairSpreadFromProb,
  keyNumbersCrossed,
  marginSd,
  translateSpreadProb,
  translateTotalProb,
  usesNormalModel,
  winProbFromSpread,
} from "./models.js";

/**
 * Consensus weights. Pinnacle is the reference sharp market (low margin, high limits,
 * welcomes winning players); Circa, Bookmaker, BetCris, LowVig and BetOnline are widely
 * regarded as market-making / sharp-leaning books. Recreational books count 1x.
 */
export const BOOK_WEIGHTS: Record<string, number> = {
  pinnacle: 3,
  circa: 2,
  circasports: 2,
  bookmaker: 2,
  betcris: 2,
  lowvig: 2,
  betonlineag: 2,
  betonline: 2,
  heritage: 2,
  // Prediction markets / exchanges: tiny margins, good signal, but thinner liquidity (measured 2026-12-21:
  // ~0.85 pp from the sportsbook consensus, 0 outliers). Polymarket's second side is just 1 - first, so half weight.
  kalshi: 1,
  polymarket: 0.5,
  // bet99, betinia and tooniebet post identical copies of one feed (46 of ~63 markets): count them as one book.
  bet99: 1 / 3,
  betinia: 1 / 3,
  tooniebet: 1 / 3,
};

/** Venues used only as reference prices in the consensus: never offered as "the price to bet". */
export const REFERENCE_ONLY = new Set(["kalshi", "polymarket"]);

export function bookWeight(book: string): number {
  return BOOK_WEIGHTS[book.toLowerCase()] ?? 1;
}

export function isSharpBook(book: string): boolean {
  return bookWeight(book) > 1;
}

export interface ConsensusOptions {
  targetBook: string;
  /** spreads: HOME team's point at the target; totals: the target line. Ignored for h2h. */
  targetPoint?: number;
  /** Poisson leagues: expected combined score used to fit spread translations. */
  expectedTotal?: number;
  /** Override the de-vig method (default: power; Shin for 3-way markets). */
  method?: DevigMethod;
}

export interface ConsensusResult {
  /** outcome name -> fair probability at the target point */
  fairProbs: Record<string, number>;
  booksCompared: number;
  books: string[];
  method: string;
  /** Max over outcomes of the (population) stdev of the individual books' fair probs. */
  dispersion: number;
  includesSharp: boolean;
  /** True when the result came from a fallback (model or self de-vig), not a multi-book consensus. */
  lowConfidence: boolean;
  fallback: "none" | "spread-model" | "self-devig";
  /** Number of books whose line differed from the target and was model-translated. */
  translatedBooks: number;
  /** Key numbers (NFL 3/7) crossed by any translation. */
  keyNumbers: number[];
}

interface BookEntry {
  book: string;
  weight: number;
  probs: Record<string, number>;
  translated: boolean;
  keyNumbers: number[];
}


/** Outcome names expected for a market: h2h soccer is 3-way (home/away/Draw). */
export function expectedOutcomeNames(game: GameOdds, market: MarketKey): string[] {
  if (market === "totals") return ["Over", "Under"];
  if (market === "h2h" && game.sport === "soccer") return [game.home, game.away, "Draw"];
  return [game.home, game.away];
}

/** A usable line: a finite number (rejects undefined, null and NaN from malformed source data). */
export function isLine(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

function findOutcome(m: BookMarket, name: string) {
  const lower = name.toLowerCase();
  return m.outcomes.find((o) => o.name === name) ?? m.outcomes.find((o) => o.name.toLowerCase() === lower);
}

function defaultMethod(nOutcomes: number): DevigMethod {
  return nOutcomes >= 3 ? "shin" : "power";
}

/**
 * De-vig a single book's market and (for spreads/totals) translate to the target point.
 * Returns null if the market is incomplete, malformed, or can't be translated.
 */
export function bookEntry(game: GameOdds, m: BookMarket, opts: ConsensusOptions): BookEntry | null {
  const names = expectedOutcomeNames(game, m.key);
  const outs = names.map((n) => findOutcome(m, n));
  if (outs.some((o) => !o || !isValidAmerican(o.price))) return null;
  const implied = outs.map((o) => americanToImplied(o!.price));
  const method = opts.method ?? defaultMethod(names.length);
  const fair = devig(implied, method);
  const base: BookEntry = { book: m.book, weight: bookWeight(m.book), probs: {}, translated: false, keyNumbers: [] };

  if (m.key === "h2h") {
    names.forEach((n, i) => (base.probs[n] = fair[i]!));
    return base;
  }

  if (m.key === "spreads") {
    const homePt = outs[0]!.point;
    const awayPt = outs[1]!.point;
    if (!isLine(homePt) || !isLine(awayPt) || Math.abs(homePt + awayPt) > 1e-9) return null;
    const target = opts.targetPoint ?? homePt;
    const pHome = translateSpreadProb(game.league, fair[0]!, homePt, target, opts.expectedTotal);
    if (pHome === null) return null;
    base.probs[game.home] = pHome;
    base.probs[game.away] = 1 - pHome;
    if (Math.abs(target - homePt) > 1e-9) {
      base.translated = true;
      base.keyNumbers = keyNumbersCrossed(game.league, homePt, target);
    }
    return base;
  }

  // totals
  const line = outs[0]!.point;
  if (!isLine(line) || !isLine(outs[1]!.point) || Math.abs(line - outs[1]!.point) > 1e-9) return null;
  const target = opts.targetPoint ?? line;
  const pOver = translateTotalProb(game.league, fair[0]!, line, target);
  if (pOver === null) return null;
  base.probs.Over = pOver;
  base.probs.Under = 1 - pOver;
  base.translated = Math.abs(target - line) > 1e-9;
  return base;
}

function aggregate(entries: BookEntry[], names: string[]) {
  const totalW = entries.reduce((a, e) => a + e.weight, 0);
  const fairProbs: Record<string, number> = {};
  let dispersion = 0;
  for (const n of names) {
    const vals = entries.map((e) => e.probs[n]!);
    fairProbs[n] = entries.reduce((a, e) => a + e.weight * e.probs[n]!, 0) / totalW;
    if (vals.length >= 2) {
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length);
      dispersion = Math.max(dispersion, sd);
    }
  }
  // normalise away floating error so outcomes sum to exactly 1
  const s = names.reduce((a, n) => a + fairProbs[n]!, 0);
  for (const n of names) fairProbs[n] = fairProbs[n]! / s;
  return { fairProbs, dispersion };
}

/**
 * Most common line among books for a spreads (home point) or totals market,
 * ties broken by total consensus weight. Optionally excludes a book.
 */
export function modalLine(game: GameOdds, market: "spreads" | "totals", excludeBook?: string): number | undefined {
  const tally = new Map<number, { count: number; weight: number }>();
  for (const m of game.markets) {
    if (m.key !== market || m.book === excludeBook) continue;
    const o = market === "spreads" ? findOutcome(m, game.home) : findOutcome(m, "Over");
    if (!isLine(o?.point)) continue;
    const t = tally.get(o.point) ?? { count: 0, weight: 0 };
    t.count++;
    t.weight += bookWeight(m.book);
    tally.set(o.point, t);
  }
  let best: number | undefined;
  let bestT = { count: -1, weight: -1 };
  for (const [pt, t] of tally) {
    if (t.count > bestT.count || (t.count === bestT.count && t.weight > bestT.weight)) {
      best = pt;
      bestT = t;
    }
  }
  return best;
}

function methodLabel(names: string[], opts: ConsensusOptions): string {
  return opts.method ?? defaultMethod(names.length);
}

/**
 * Fair probability of each outcome of `market` for `game`, from all books except the target.
 * Fallbacks when fewer than 2 other books have a usable market:
 *   1. h2h in a normal-model league: win probability from the consensus spread
 *      (fair spread S -> P(win) = Phi(-S/sigma)).
 *   2. De-vig the target book itself (plus any single other book). This only removes
 *      the margin, so EV comes out ~ -vig: no value is claimed. Flagged low confidence.
 * Returns null if no usable market exists anywhere.
 */
export function consensusFair(game: GameOdds, market: MarketKey, opts: ConsensusOptions): ConsensusResult | null {
  const names = expectedOutcomeNames(game, market);
  const markets = game.markets.filter((m) => m.key === market);
  const others: BookEntry[] = [];
  for (const m of markets) {
    if (m.book === opts.targetBook) continue;
    const e = bookEntry(game, m, opts);
    if (e) others.push(e);
  }
  const label = methodLabel(names, opts);

  const build = (entries: BookEntry[], method: string, fallback: ConsensusResult["fallback"]): ConsensusResult => {
    const { fairProbs, dispersion } = aggregate(entries, names);
    return {
      fairProbs,
      booksCompared: entries.length,
      books: entries.map((e) => e.book),
      method,
      dispersion,
      includesSharp: entries.some((e) => isSharpBook(e.book)),
      lowConfidence: fallback !== "none",
      fallback,
      translatedBooks: entries.filter((e) => e.translated).length,
      keyNumbers: [...new Set(entries.flatMap((e) => e.keyNumbers))].sort((a, b) => a - b),
    };
  };

  if (others.length >= 2) {
    const translated = others.some((e) => e.translated);
    const method =
      `No-vig consensus of ${others.length} books (${label} de-vig, sharp-weighted: Pinnacle 3x, other sharp books 2x)` +
      (translated ? `; differing lines translated with the ${usesNormalModel(game.league) ? "normal margin/total" : "Poisson"} model` : "");
    return build(others, method, "none");
  }

  // Fallback 1: moneyline from consensus spread (normal-model leagues, 2-way only).
  if (market === "h2h" && names.length === 2 && usesNormalModel(game.league)) {
    const spreadPt = modalLine(game, "spreads", opts.targetBook);
    if (spreadPt !== undefined) {
      const sc = consensusFair(game, "spreads", { ...opts, targetPoint: spreadPt, method: undefined });
      if (sc && sc.fallback === "none") {
        const sigma = marginSd(game.league);
        const fairSpread = fairSpreadFromProb(sc.fairProbs[game.home]!, spreadPt, sigma);
        const pHome = winProbFromSpread(fairSpread, sigma);
        return {
          fairProbs: { [game.home]: pHome, [game.away]: 1 - pHome },
          booksCompared: sc.booksCompared,
          books: sc.books,
          method: `Model: win probability from consensus spread (fair home spread ${fairSpread.toFixed(1)}, normal margin model sigma=${sigma}); fewer than 2 other books had a moneyline`,
          dispersion: sc.dispersion,
          includesSharp: sc.includesSharp,
          lowConfidence: true,
          fallback: "spread-model",
          translatedBooks: 0,
          keyNumbers: [],
        };
      }
    }
  }

  // Fallback 2: self de-vig (target book + whatever else exists).
  const entries = [...others];
  const tgt = markets.find((m) => m.book === opts.targetBook);
  if (tgt) {
    const e = bookEntry(game, tgt, opts);
    if (e) entries.push(e);
  }
  if (entries.length === 0) return null;
  return build(
    entries,
    `Low confidence: only ${others.length} other book(s) available; fair price is the ${label} de-vig of ${entries
      .map((e) => e.book)
      .join(", ")} (removes the margin only, so no value is claimed)`,
    "self-devig",
  );
}

