# Team Intel Swarm

Collects data on a sports team from across the web, with a swarm of scrapers and Claude research agents running in parallel.

## Quick start (Windows)

1. Double-click `start.bat`. On the first run it creates `server/.env` and opens it in Notepad.
2. Paste your key into `server/.env` (`ANTHROPIC_API_KEY=sk-ant-...`), save, and run `start.bat` again.
3. The app opens at http://localhost:5173.

Or from a terminal: `npm run setup`, then `npm run dev`.

Without a key, the web collectors still run and the app builds a basic dossier from them.

### Using your Claude subscription instead of an API key

In the form, pick **"My Claude subscription"**. The Claude researchers then run through Claude Code (`claude -p`), signed in with your Claude.ai account, so you don't need API credits.

- One-time setup: `npm i -g @anthropic-ai/claude-code`, then `claude auth login`.
- Each run counts toward your plan's usage limit. This mode runs 2 researchers at a time (`SUBSCRIPTION_CONCURRENCY` in `server/.env` changes that).
- The app strips your API key from Claude Code's environment, so subscription mode never charges API credits.

## How the swarm works

| Phase | Workers | How |
|---|---|---|
| 1. Collect | ESPN API, TheSportsDB, Wikipedia, Google News RSS, Reddit, ESPN odds | All run at once. Free, fast, structured. |
| 2. Research | 6 Claude specialists: roster & injuries, results & schedule, stats, news & sentiment, betting market, next-opponent scout | Run in parallel using Claude's `web_search` and `web_fetch` tools. Each one gets the phase-1 data, so it checks it and fills gaps instead of starting from scratch. |
| 3. Synthesize | Claude (structured output) | Merges everything into one validated `TeamDossier`, listing conflicts and data gaps. |

Progress streams live to the UI over Server-Sent Events. Finished jobs are saved in `server/data/*.json` and appear under History.

## Layout

- `server/`: Express + TypeScript
  - `src/collectors/`: the scrapers. Test them with `npx tsx src/collectors/test.ts "Team" sport`.
  - `src/agents/`: the Claude agents and synthesizer. Test them with `npx tsx src/agents/test.ts "Team" sport`.
  - `src/orchestrator.ts`: runs the three phases.
- `client/`: the React (Vite) dashboard. Add `?mock=1` to the URL to see a demo run.

## Settings

- Model, effort and searches per agent are set in the UI. The defaults are `claude-opus-5-5`, effort `medium` and 6 searches.
- `CLAUDE_CONCURRENCY` in `server/.env` sets how many agents run at once (default 6).
- A full run uses roughly 6 agents × up to 6 searches each, plus 1 synthesis call. Choose Sonnet or Haiku, or lower effort, to cut the cost.

## Known limits

- Reddit blocks requests from scrapers that aren't logged in, so that worker usually reports an error.
- TheSportsDB's free key gets rate-limited if you run many harvests back to back.
- ESPN has no injury data for soccer.

## Bet Lab

Open the **Bet Lab** tab, pick leagues, a bankroll and a Kelly fraction, then click **Run Bet Lab**.

1. **Odds feed.** With `ODDS_API_KEY` set in `server/.env` (free at the-odds-api.com), it pulls FanDuel's prices plus about 40 other books, including Pinnacle. Without a key, it falls back to ESPN, which only shows DraftKings and so can't prove any edge.
2. **Quant engine** (`server/src/betting/math/`, 12 unit tests):
   - Removes each book's built-in margin (power method; Shin for 3-way soccer).
   - Averages the books into a "fair" probability, weighting sharp books more heavily (Pinnacle counts 3×).
   - Translates lines between books using a normal model of game margins (football, basketball) or a Poisson model (soccer, hockey, baseball).
   - Computes EV against FanDuel's price and sizes stakes with fractional Kelly, capped at 5% of bankroll.
   - Builds parlays only from legs in different games.
3. **Claude game analysts** run in parallel, one per top game. They search injuries, lineups and news, and mark each pick confirm, caution or avoid.
4. **Strategist.** Claude writes the final card. It quotes the engine's numbers and never changes them.

Odds API cost: about 9 credits per league per run with all 3 markets. The free tier gives 500 a month.

For information only. No method guarantees profit. Bet responsibly (1-800-GAMBLER).

### Bet Lab without API keys: Chrome browser agents

Set **Odds source → Chrome browser agents** (ESPN supplies the game list) or **Public pages + Claude Chrome agents** (the free odds pages supply it). The free feed runs first. Then one Claude in Chrome agent per league that has games in the window reads a multi-book **odds comparison** page (VegasInsider, Action Network or Oddschecker; FanDuel is one of its columns) in your own Chrome. Leagues with no games, such as off-season leagues, get no agent and cost 0 tokens.

- **Chrome browser agents:** browser reads are merged onto ESPN's game list and may add games ESPN didn't list.
- **Public pages + Chrome agents:** the pages' game list is final. Browser reads only add books and markets the pages missed on games already listed; games the pages didn't list are ignored.

No agent opens a sportsbook site such as FanDuel directly. The Claude in Chrome extension blocks sportsbook sites ("Claude cannot access this site") and asks not to work around it. If the extension blocks any site during a run, later agents in that run skip that site. The agents run through Claude Code on your Claude subscription.

Requirements:
- Chrome open, with the Claude extension installed and signed in to the same Claude account as Claude Code.
- `CHROME_CONCURRENCY` (default 3) sets how many tabs run at once.

The agents are hard-blocked from clicking, typing, running JavaScript or uploading files. They can only open tabs, navigate and read pages. Automated reading may be against a site's terms; use at your own discretion.

## Free odds, budgets, and site lists

- **Odds source "Public odds pages (free)"** (the default) reads 8 public odds sites with plain web requests: VegasInsider, Action Network, ScoresAndOdds, RotoWire (adds Circa, a sharp Vegas book), SportsLine, Pickswise (US books) plus Covers and SportsbookReview (location-based: from Canada they show Ontario books such as Sports Interaction, BET99, Betano, TonyBet). Kalshi and Polymarket prices (official public market-data APIs) are added as low-margin reference prices: they shape the consensus but are never offered as the price to bet. About 25 books, no keys, no Claude tokens. Copy-cat books (BET99/Betinia/Tooniebet) count as one; extreme long shots (<3% to win) are never listed as value bets. US-brand Ontario prices are kept as separate books (e.g. "DraftKings (ON)"). Games are merged only when both teams match, and any moneyline more than 15 points away from every other book is dropped as a data error. Test all sources live: `npx tsx src/betting/sources/web/all.check.ts nfl,nba,nhl,ncaab`.
- **Budget (Low / Medium / High)** limits only the parts that spend Claude tokens: how many researchers run, how many searches each gets, and how many games the analysts check. Chrome agents don't change with budget: there is one per league with games. The free collectors always run. Once the analysts finish, parlays are rebuilt without any leg they flagged "avoid".
- **Site lists** (`server/src/agents/sites/lists.ts`, from `probe.ts`): 42 sites returned readable content when fetched by a bot; 25 blocked bots or only show content after JavaScript runs. Claude is steered to the first group and hard-blocked from fetching the second.
- **Removed:** Reddit and TheSportsDB, which failed in real runs.
- **Chrome mode pre-check:** it first checks whether the Claude extension is installed (no tokens). Then one test agent runs before the rest, so if Chrome isn't connected, the run stops early and wastes almost nothing.
