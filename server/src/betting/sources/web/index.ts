// Extra public odds sites, run after VegasInsider + Action Network. Each one only ADDS
// (book x market) pairs a game doesn't have yet, so more sites = more books in the consensus.
// Rejected after testing: FOX Sports (one unnamed vendor line, often off-market; fox.ts kept for reference),
// Yahoo (one Action Network line per game), OddsJam/Oddschecker (403).
import { BOOK_TITLES } from "../webOdds.js";
import { coversSite } from "./covers.js";
import { pickswiseSite } from "./pickswise.js";
import { kalshiSite, polymarketSite } from "./predmarkets.js";
import { rotowireSite } from "./rotowire.js";
import { sbrSite } from "./sbr.js";
import { scoresAndOddsSite } from "./scoresandodds.js";
import { sportslineSite } from "./sportsline.js";
import type { WebOddsSite } from "./types.js";

/** US books whose prices differ by jurisdiction. */
const US_BOOKS = new Set([
  "fanduel", "draftkings", "betmgm", "caesars", "bet365", "betrivers", "fanatics", "hardrockbet", "espnbet",
  "thescore", "ballybet", "betway", "pointsbet", "unibet",
]);

/**
 * Some sites pick books from the visitor's location (from Canada: Ontario books). Keep those as
 * separate books ("draftkings-on", "DraftKings (ON)") so they never overwrite or blend with US prices,
 * while Ontario-only books (Sports Interaction, BET99, Betano...) are added as they are.
 */
function regional(site: WebOddsSite, suffix: string, label: string): WebOddsSite {
  return {
    ...site,
    async fetchLeague(league, wanted, ctx) {
      const games = await site.fetchLeague(league, wanted, ctx);
      for (const g of games)
        for (const m of g.markets)
          if (US_BOOKS.has(m.book)) {
            m.bookTitle = `${(m.bookTitle ?? BOOK_TITLES[m.book] ?? m.book).replace(/\s*\([^)]*\)$/, "")} (${label})`;
            m.book = `${m.book}-${suffix}`;
          }
      return games;
    },
  };
}

// Order matters: earlier sites win when two list the same book.
//  ScoresAndOdds: US books (FanDuel, DraftKings, BetMGM, Caesars, bet365, Hard Rock, Fanatics); fills gaps VegasInsider misses.
//  Covers + SportsbookReview: location-based; from Canada they show Ontario books (Sports Interaction, BET99, Betano,
//  TonyBet, Tooniebet, Betinia, Betway, theScore...). US-brand Ontario prices are kept as separate "-on" books.
export const EXTRA_SITES: WebOddsSite[] = [
  scoresAndOddsSite,
  rotowireSite, // US books + Circa (sharp, 2x weight); data from the page's own public table loader
  sportslineSite, // US (NJ) books, first 20 games per league
  pickswiseSite, // US books + BetVictor; backup when others miss a game
  regional(coversSite, "on", "ON"),
  regional(sbrSite, "on", "ON"),
  // Prediction markets via their official public market-data APIs: reference prices for the consensus only
  // (never offered as the price to bet), added only to games the sportsbooks already list.
  { ...kalshiSite, enrichOnly: true },
  { ...polymarketSite, enrichOnly: true },
];

export type { WebOddsSite, SiteCtx } from "./types.js";
