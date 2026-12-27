// Contracts for the Bet Lab: odds ingestion -> quant engine -> Claude analysts -> bet card.
//
// Data flow:
//   sources/*  produce an OddsSnapshot (every game, every book's markets)
//   engine.ts  turns it into BetCandidates (fair prob, EV, Kelly) + Parlays
//   Claude     analysts annotate top candidates with news/injury verdicts
//   => BetCard (what the UI renders)

export type MarketKey = "h2h" | "spreads" | "totals";

/** Our sport keys map to The Odds API sport keys (e.g. americanfootball_nfl). */
export type LeagueKey =
  | "nfl"
  | "ncaaf"
  | "nba"
  | "ncaab"
  | "wnba"
  | "mlb"
  | "nhl"
  | "epl"
  | "laliga"
  | "bundesliga"
  | "seriea"
  | "ligue1"
  | "mls"
  | "ucl";

export interface BookOutcome {
  /** Team name for h2h/spreads (exactly matches GameOdds.home/away), "Over"/"Under" for totals, "Draw" for 3-way soccer. */
  name: string;
  /** American odds, e.g. -110, +145 */
  price: number;
  /** Spread or total line, e.g. -3.5 (spreads) or 47.5 (totals) */
  point?: number;
}

/** One book's full market (all outcomes) for one game. */
export interface BookMarket {
  book: string; // normalized key: "fanduel", "draftkings", "pinnacle", "espnbet", ...
  bookTitle?: string; // "FanDuel"
  key: MarketKey;
  outcomes: BookOutcome[];
  lastUpdate?: string; // ISO
}

export interface GameOdds {
  id: string;
  league: LeagueKey;
  sport: "football" | "basketball" | "baseball" | "hockey" | "soccer";
  commence: string; // ISO kickoff
  home: string;
  away: string;
  markets: BookMarket[]; // flat list across books and market keys
}

export interface OddsSnapshot {
  fetchedAt: string;
  source: "the-odds-api" | "espn" | "chrome" | "web" | "web-chrome";
  games: GameOdds[];
  /** The Odds API quota info, if applicable */
  quota?: { remaining?: number; used?: number };
  warnings: string[];
}

export interface BetAnalysisRequest {
  leagues: LeagueKey[];
  /**
   * Where prices come from. "auto" (default) = The Odds API if ODDS_API_KEY is set, else ESPN.
   * "web-chrome" = public odds pages for every book, plus one Claude in Chrome comparison-page agent per league that has games (fills missing books/markets only).
   * "chrome" = Claude in Chrome browser agents read FanDuel + an odds-comparison site in your
   * own Chrome (no keys; needs Chrome open with the Claude extension signed in), merged with ESPN.
   */
  oddsSource?: "auto" | "odds-api" | "chrome" | "espn" | "web" | "web-chrome";
  /** Book to bet at (prices are taken from here). Default "fanduel". Kept = targetBooks[0] when targetBooks is sent. */
  targetBook: string;
  /** Books the user can bet at (book keys). Overrides targetBook: each pick uses the best price among these books. */
  targetBooks?: string[];
  /** Hide every bet and parlay with negative (or zero) expected profit. */
  onlyPositiveEv?: boolean;
  bankroll: number; // e.g. 1000
  /** Fractional Kelly multiplier. Default 0.25 (quarter Kelly). */
  kellyMultiplier: number;
  /** Minimum EV (decimal, 0.02 = +2%) for the value list. Default 0.01. */
  minEv: number;
  /** Only show bets whose profit if they win is at least this share of the stake (0.1 = +10%, i.e. odds -1000 or longer). Default 0. */
  /** Minimum hit probability (0..1) for every pick and parlay shown (fair probability). 0 = off. */
  minHitProb?: number;
  minPayout?: number;
  /** Max legs per parlay. Default 3. */
  maxParlayLegs: number;
  /** Only games starting within this many hours. Default 72. */
  hoursAhead: number;
  markets: MarketKey[]; // default all three
  /** Claude analysts (news / injury check on top picks) */
  useClaude: boolean;
  provider?: "api" | "subscription";
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** Token budget: games Claude checks, searches per game, Chrome pages read. Default "medium". */
  budget?: "low" | "medium" | "high";
  /** How many games Claude analysts should check (server default comes from the budget). */
  maxGamesForClaude?: number;
}

export interface BetCandidate {
  id: string; // stable: `${gameId}|${market}|${selection}|${point ?? ""}`
  gameId: string;
  league: LeagueKey;
  game: string; // "Patriots @ Chiefs"
  commence: string;
  market: MarketKey;
  selection: string; // "Kansas City Chiefs", "Over", "Draw"
  point?: number;
  book: string; // where to bet: the book whose price is used (best price among targetBooks; may differ per pick/leg)
  americanOdds: number;
  decimalOdds: number;
  /** Implied by the bet price, vig included */
  impliedProb: number;
  /** Our best estimate of the true probability */
  fairProb: number;
  /** How fairProb was derived, human-readable */
  fairProbMethod: string;
  /** fairProb - impliedProb */
  edge: number;
  /** Expected value per $1 staked: fairProb * decimalOdds - 1 */
  ev: number;
  /** Full-Kelly fraction of bankroll (0 if EV <= 0) */
  kellyFull: number;
  /** Suggested stake in currency = bankroll * kellyFull * kellyMultiplier, capped at 5% bankroll */
  stake: number;
  /** Number of books used for the consensus */
  booksCompared: number;
  /** Best price available anywhere for this selection (line shopping) */
  bestPrice?: { book: string; americanOdds: number };
  confidence: "high" | "medium" | "low";
  notes: string[];
  /** Filled by Claude analysts */
  ai?: { verdict: "confirm" | "caution" | "avoid"; reason: string };
}

export interface Parlay {
  id: string;
  legs: BetCandidate[];
  decimalOdds: number;
  americanOdds: number;
  /** Product of leg fairProbs (legs are from different games, assumed independent) */
  prob: number;
  /** prob * decimalOdds - 1 */
  ev: number;
  kellyFull: number;
  stake: number;
  notes: string[];
  /** Safest-parlay payout band: decimal odds in [min, max) (no max = open-ended). Absent on older saved jobs. */
  band?: { min: number; max?: number; label: string };
}

export interface BetCard {
  generatedAt: string;
  request: BetAnalysisRequest;
  source: OddsSnapshot["source"];
  gamesAnalyzed: number;
  booksSeen: string[];
  /** +EV singles at the target book, best EV first */
  valueBets: BetCandidate[];
  /** Highest fair probability bets (regardless of EV), most likely first */
  mostLikely: BetCandidate[];
  parlays: {
    /** Highest EV parlays built from +EV legs */
    bestValue: Parlay[];
    /** Highest hit-probability parlays with a meaningful payout (>= +100) */
    safest: Parlay[];
  };
  /** Best expected value found among the user's books, even if negative (explains empty lists). Absent on older jobs. */
  bestEvSeen?: { ev: number; selection: string; book: string; americanOdds: number } | null;
  /** Books the run priced picks at (echo of request.targetBooks). Absent on older jobs. */
  targetBooks?: string[];
  /** Every candidate (for the full board / sorting in the UI) */
  allCandidates: BetCandidate[];
  /** Claude strategist write-up (markdown), if Claude ran */
  strategistReport?: string;
  methodology: string[];
  warnings: string[];
}
