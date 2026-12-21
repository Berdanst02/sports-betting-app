# Exchanges / duplicate books: measurement (2026-12-21, `exchanges.check.ts`)

Run: `npx tsx src/betting/sources/web/exchanges.check.ts nfl,nba,nhl,ncaab` (39 requests, 1.6 s apart, 60-min disk cache).
151 games in a 30 h window (1 NFL, 10 NBA, ~15 NHL, ~125 NCAAB).

## Venues found (only these two appear on the pages)
| venue@page | games | h2h/spr/tot | margin median (max) | stale ±100 | MAD vs book consensus | >5 pp |
|---|---|---|---|---|---|---|
| kalshi@VegasInsider | 51 | 45/51/51 | 0.98% (2.07%) | 0 | 0.83 pp | 0 |
| kalshi@ActionNetwork | 51 | 45/51/51 | 0.98% (2.07%) | 0 | 0.89 pp | 0 |
| kalshi@ScoresAndOdds | 132 | 125/72/65 | 1.01% (**61%**) | 0 | 0.93 pp | 0 |
| polymarket@ActionNetwork | 52 | 50/51/51 | **0.00% always** | 9 (totals -100/-100) | 0.82 pp (h2h 1.12) | 0 |
| sportsbooks, leave-one-out | | | 4.74% | | 0.53 pp | 1 |

No Novig, ProphetX, Sporttrade or BetOpenly on any page. Covers and SBR show no exchanges. SportsLine and Pickswise show none either.
Kalshi@SAO: 13 broken NCAAB spread/total pairs (margin 10–61%, e.g. o151.5 -355 / u151.5 -456).
Polymarket@AN: the second side is just the first side's complement (mid price, no spread).

## Duplicates
- 168 of 262 sportsbook markets (64%) have ≥3 books posting exactly the same prices.
- The clone family is **bet99 + betinia + tooniebet**: 46 identical full markets out of about 61–66 each.
- The other identical clusters are coincidences at standard prices (for example betmgm+fanatics+SI).
- Counting identical copies once moves the consensus by 0.10 pp on average (max 0.39 pp, 0 of 239 >1 pp). That is small.

## Recommendation
- Un-skip `kalshi` with weight 1 and `polymarket` with weight 0.5. Keep `polymarketus`, `novig`, `prophetx` skipped: they were not seen, so they are untested.
- Drop an exchange market if its margin is < -0.5% or > 4%, or if both sides are |100|.
- For dedupe, VegasInsider must win, so keep the current mergeGames order.
- Give each of bet99/betinia/tooniebet weight 1/3 (one book family). Don't collapse identical prices in general.
