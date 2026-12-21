// Quant engine: OddsSnapshot + BetAnalysisRequest -> BetCard (without strategistReport).
//
// Pipeline per game and market:
//   1. pick the target book's prices (or the best available price if it doesn't list the game)
//   2. consensus fair probability from all OTHER books (math/consensus.ts)
//   3. implied prob, edge, EV = p*d - 1, Kelly f* = (bp - q)/b, fractional-Kelly stake
//   4. confidence grade + human-readable notes
// Then value list, most-likely list, and parlays (math/parlays.ts).

import { REFERENCE_ONLY } from "./math/consensus.js";
import type { BetAnalysisRequest, BetCandidate, BetCard, BookMarket, GameOdds, MarketKey, OddsSnapshot } from "./types.js";
import { americanToDecimal, americanToImplied, expectedValue, isValidAmerican, kellyFraction } from "./math/odds.js";
import { consensusFair, expectedOutcomeNames, modalLine, type ConsensusResult } from "./math/consensus.js";
import { LEAGUE_PARAMS, marginSd, totalSd, usesNormalModel } from "./math/models.js";
import { bestValueParlays, PARLAY_NOTES, safestParlays, stakeFor } from "./math/parlays.js";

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
    if (REFERENCE_ONLY.has(m.book)) continue; // prediction markets inform the consensus only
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
    if (line === undefined || outs[1]!.point === undefined || Math.abs(line + outs[1]!.point!) > 1e-9) return undefined;
  } else if (market === "totals") {
    line = outs[0]!.point;
    if (line === undefined || !samePoint(line, outs[1]!.point)) return undefined;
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

/** All candidates for one game + market. */
function candidatesFor(game: GameOdds, market: MarketKey, req: BetAnalysisRequest, fetchedAtMs: number, warnings: string[]): BetCandidate[] {
  const markets = game.markets.filter((m) => m.key === market);
  if (markets.length === 0) return [];
  const names = expectedOutcomeNames(game, market);
  const tgtMarket = markets.find((m) => m.book === req.targetBook);
  const tgt = targetOutcomes(game, market, tgtMarket);
  const offeredAtTarget = !!tgt;

  let line: number | undefined;
  let outs: PricedOutcome[];
  if (tgt) {
    line = tgt.line;
    outs = tgt.outs;
  } else {
    line = market === "h2h" ? undefined : modalLine(game, market);
    if (market !== "h2h" && line === undefined) return [];
    const priced = names.map((n) => bestPriceAt(markets, n, pointFor(game, market, n, line)));
    if (priced.some((p) => !p)) return [];
    outs = priced as PricedOutcome[];
  }

  const expectedTotal = usesNormalModel(game.league) ? undefined : (modalLine(game, "totals") ?? LEAGUE_PARAMS[game.league].defaultExpectedTotal);
  const fr = consensusFair(game, market, { targetBook: req.targetBook, targetPoint: line, expectedTotal });
  if (!fr) {
    warnings.push(`${game.away} @ ${game.home}: no usable ${market} market to price.`);
    return [];
  }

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

    if (!offeredAtTarget) notes.push(`Not offered at target book (${req.targetBook}); using best available price at ${o.book}.`);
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

    out.push({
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
    });
  }
  return out;
}

export function methodology(req: BetAnalysisRequest): string[] {
  return [
    `Prices are taken from ${req.targetBook}; if it doesn't list a game/market, the best available price elsewhere is used and flagged.`,
    "Fair probabilities come from a no-vig market consensus that EXCLUDES the target book: each other book's margin is removed with the power method (p_i = pi_i^k, k solved so the probabilities sum to 1), or Shin's (1993) method for 3-way soccer moneylines; both correct for the favourite-longshot bias.",
    "Books are weighted by sharpness: Pinnacle 3x; Circa, Bookmaker, BetCris, LowVig, BetOnline 2x; all others 1x.",
    "When books hang different spreads/totals, each book's fair probability is moved to the target line with a scoring model: final margin ~ Normal(-spread, sigma) and total ~ Normal(total, sigma_T) for football/basketball (sigma: NFL 13.5, NCAAF 16, NBA 12, NCAAB 11, WNBA 11); independent Poisson scores (Skellam margin) for soccer, hockey and baseball.",
    "If fewer than 2 other books price a market, the moneyline is derived from the consensus spread via the normal model, or else the target book is simply de-vigged (low confidence, no value claimed).",
    "Edge = fair prob - implied prob. EV per $1 = fair prob x decimal odds - 1. Full Kelly f* = (b*p - q)/b with b = decimal - 1 (0 if negative).",
    `Stake = bankroll x full Kelly x ${req.kellyMultiplier} (fractional Kelly), capped at ${MAX_STAKE_FRACTION * 100}% of bankroll, rounded to cents.`,
    "Confidence: high = 5+ books including a sharp book, low disagreement, no key-number translation and EV <= 10%; low = fallback pricing, < 3 books, or EV > 10% (usually a stale line); otherwise medium.",
    "Parlays use legs from different games only and assume independence: odds and probabilities multiply. Best-value parlays use only +EV legs; 'safest' parlays maximise hit probability at even money or better and are usually -EV.",
  ];
}

/**
 * Build the bet card. `now` is injectable for testing (defaults to the current time).
 */
export function buildCard(snapshot: OddsSnapshot, req: BetAnalysisRequest, now: Date = new Date()): BetCard {
  const warnings: string[] = [...snapshot.warnings];
  const nowMs = now.getTime();
  const horizonMs = nowMs + req.hoursAhead * 3600_000;
  const fetchedAtMs = Date.parse(snapshot.fetchedAt);

  const games = snapshot.games.filter((g) => {
    if (req.leagues.length > 0 && !req.leagues.includes(g.league)) return false;
    const t = Date.parse(g.commence);
    return Number.isFinite(t) && t > nowMs && t <= horizonMs;
  });

  const booksSeen = [...new Set(games.flatMap((g) => g.markets.map((m) => m.book)))].sort();
  if (games.length > 0 && !booksSeen.includes(req.targetBook)) {
    warnings.push(`Target book "${req.targetBook}" was not found in the odds data; candidates use the best available price at other books.`);
  }
  if (games.length === 0) warnings.push("No games found for the selected leagues within the time window.");

  const all: BetCandidate[] = [];
  for (const g of games) {
    for (const market of req.markets) {
      all.push(...candidatesFor(g, market, req, fetchedAtMs, warnings));
    }
  }

  // Profit-if-it-wins floor (e.g. 10% = skip heavy favorites like -1200 that win only $0.83 per $10).
  const minPay = req.minPayout ?? 0;
  const paysEnough = (dec: number) => dec - 1 >= minPay - 1e-9;
  const valueBets = all
    .filter((c) => c.ev >= req.minEv && c.fairProb >= MIN_VALUE_PROB && paysEnough(c.decimalOdds))
    .sort((a, b) => b.ev - a.ev)
    .slice(0, 50);

  const mostLikely = all
    .filter((c) => c.fairProb <= 0.97 && paysEnough(c.decimalOdds))
    .sort((a, b) => b.fairProb - a.fairProb)
    .slice(0, 15);

  const parlayOpts = {
    maxLegs: req.maxParlayLegs,
    bankroll: req.bankroll,
    kellyMultiplier: req.kellyMultiplier,
    maxStakeFraction: MAX_STAKE_FRACTION,
  };
  const bestValue = bestValueParlays(all, parlayOpts).filter((p) => paysEnough(p.decimalOdds));
  const safest = safestParlays(all, parlayOpts).filter((p) => paysEnough(p.decimalOdds));
  const longshots = all.filter((c) => c.ev >= req.minEv && c.fairProb < MIN_VALUE_PROB).length;
  if (longshots)
    warnings.push(`${longshots} extreme long shot(s) (under ${MIN_VALUE_PROB * 100}% to win) left out of value bets: their "edge" is within the noise of the de-vig.`);
  if (minPay > 0) {
    const cut = all.filter((c) => c.ev >= req.minEv && !paysEnough(c.decimalOdds)).length;
    if (cut) warnings.push(`${cut} +EV bet(s) hidden because they pay less than ${Math.round(minPay * 100)}% profit if they win.`);
  }

  if (all.some((c) => c.ev > SUSPICIOUS_EV)) {
    warnings.push("Some candidates show EV above 10%; these are usually stale lines or data errors and are excluded from parlays.");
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
  };
}

