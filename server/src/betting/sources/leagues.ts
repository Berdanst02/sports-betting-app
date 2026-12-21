// League registry shared by the odds sources: our LeagueKey -> The Odds API
// sport key, ESPN sport/league slugs, and the coarse sport family.

import type { GameOdds, LeagueKey, MarketKey } from "../types.js";

export interface LeagueInfo {
  oddsApiKey: string;
  espnSport: string;
  espnLeague: string;
  sport: GameOdds["sport"];
}

export const LEAGUES: Record<LeagueKey, LeagueInfo> = {
  nfl: { oddsApiKey: "americanfootball_nfl", espnSport: "football", espnLeague: "nfl", sport: "football" },
  ncaaf: { oddsApiKey: "americanfootball_ncaaf", espnSport: "football", espnLeague: "college-football", sport: "football" },
  nba: { oddsApiKey: "basketball_nba", espnSport: "basketball", espnLeague: "nba", sport: "basketball" },
  ncaab: { oddsApiKey: "basketball_ncaab", espnSport: "basketball", espnLeague: "mens-college-basketball", sport: "basketball" },
  wnba: { oddsApiKey: "basketball_wnba", espnSport: "basketball", espnLeague: "wnba", sport: "basketball" },
  mlb: { oddsApiKey: "baseball_mlb", espnSport: "baseball", espnLeague: "mlb", sport: "baseball" },
  nhl: { oddsApiKey: "icehockey_nhl", espnSport: "hockey", espnLeague: "nhl", sport: "hockey" },
  epl: { oddsApiKey: "soccer_epl", espnSport: "soccer", espnLeague: "eng.1", sport: "soccer" },
  laliga: { oddsApiKey: "soccer_spain_la_liga", espnSport: "soccer", espnLeague: "esp.1", sport: "soccer" },
  bundesliga: { oddsApiKey: "soccer_germany_bundesliga", espnSport: "soccer", espnLeague: "ger.1", sport: "soccer" },
  seriea: { oddsApiKey: "soccer_italy_serie_a", espnSport: "soccer", espnLeague: "ita.1", sport: "soccer" },
  ligue1: { oddsApiKey: "soccer_france_ligue_one", espnSport: "soccer", espnLeague: "fra.1", sport: "soccer" },
  mls: { oddsApiKey: "soccer_usa_mls", espnSport: "soccer", espnLeague: "usa.1", sport: "soccer" },
  ucl: { oddsApiKey: "soccer_uefa_champs_league", espnSport: "soccer", espnLeague: "uefa.champions", sport: "soccer" },
};

export const ALL_MARKETS: MarketKey[] = ["h2h", "spreads", "totals"];

export const isLeagueKey = (s: string): s is LeagueKey => Object.prototype.hasOwnProperty.call(LEAGUES, s);

/** Keep only valid, de-duplicated markets; default to all three. */
export function marketsOf(markets: MarketKey[] | undefined): MarketKey[] {
  const m = (markets ?? []).filter((k) => ALL_MARKETS.includes(k));
  return m.length ? [...new Set(m)] : ALL_MARKETS;
}

/** True if the event starts after `now` and within `hoursAhead` hours. */
export function inWindow(commence: string, now: number, hoursAhead: number): boolean {
  const t = Date.parse(commence);
  if (!Number.isFinite(t)) return false;
  const h = Number.isFinite(hoursAhead) && hoursAhead > 0 ? hoursAhead : 72;
  return t > now && t <= now + h * 3600_000;
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
