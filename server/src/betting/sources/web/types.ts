// Contract every extra public odds site implements (see web/*.ts). fetchWebOdds() in ../webOdds.ts
// runs VegasInsider + Action Network first, then each site in EXTRA_SITES, merging books it doesn't have yet.
//
// Rules for every site module:
//  - Plain GET of PUBLIC web pages a normal visitor sees (parse HTML or JSON embedded in that HTML).
//    No private/undocumented sportsbook APIs, no keys, no geo/bot-protection workarounds.
//  - Use getPage() from ../webOdds.js (one request at a time; callers add pauses between pages).
//  - Book keys go through webBookKey(); drop books in SKIP_BOOKS (exchanges / prediction markets / "consensus").
//  - Outcome names for h2h/spreads must equal the GameOdds home/away strings exactly; totals use "Over"/"Under";
//    soccer h2h needs home, away AND "Draw" or it is dropped. Spreads: home.point === -away.point.
//  - Skip live/in-progress games and alternate lines. Prices are American odds (numbers).
import type { GameOdds, LeagueKey, MarketKey } from "../../types.js";

export interface SiteCtx {
  signal: AbortSignal;
  log: (msg: string) => void;
  /** Pause politely between page requests (call before every request after the first). */
  polite: () => Promise<void>;
  now: number;
  hoursAhead: number;
}

export interface WebOddsSite {
  /** Display name, e.g. "SportsbookReview". */
  name: string;
  /** Leagues this site can serve. */
  leagues: LeagueKey[];
  /**
   * Fetch upcoming games (pre-game only) for one league. Throw on hard failure (HTTP error, page layout
   * changed); return [] when the page simply has no games.
   */
  fetchLeague(league: LeagueKey, wanted: MarketKey[], ctx: SiteCtx): Promise<GameOdds[]>;
  /** Only add prices to games other sources already list (never create games). For reference-only venues. */
  enrichOnly?: boolean;
}
