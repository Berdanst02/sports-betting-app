// The Claude research specialists. Each runs in parallel after the collectors
// (phase 1) and receives their results via ctx.priorResults.

import type { Worker } from "../types.js";
import { makeResearchAgent } from "./researchAgent.js";

export { makeResearchAgent } from "./researchAgent.js";
export type { ResearchAgentSpec } from "./researchAgent.js";
export { synthesize, synthesizerWorkerMeta } from "./synthesizer.js";

export const claudeAgents: Worker[] = [
  makeResearchAgent({
    id: "ai-roster-injuries",
    label: "AI · Roster & Injuries",
    description: "Current roster / depth-chart starters, official injury report with statuses, recent transactions and suspensions.",
    focus: `Build the team's current personnel picture:
- Current projected starters / depth chart by position (or starting lineup / rotation / line combinations as appropriate for the sport), plus the head coach.
- The latest official injury report: every listed player with position, injury, official status (out / doubtful / questionable / probable / day-to-day / IR / IL / LTIR etc.), the date of the report, and expected return if reported.
- Transactions in roughly the last 30 days: signings, releases, trades, call-ups, waiver claims, IR moves, suspensions.
Prefer the league's official injury report and the team's official transactions page; corroborate with ESPN / Rotowire / beat reporters.`,
    outputHints: `{
  "coach": "string",
  "asOf": "YYYY-MM-DD",
  "starters": [{ "name": "string", "position": "string", "number": "string", "status": "active|questionable|out|...", "notes": "string" }],
  "injuries": [{ "player": "string", "position": "string", "injury": "string", "status": "string", "expectedReturn": "string", "updated": "YYYY-MM-DD", "source": "string" }],
  "transactions": [{ "date": "YYYY-MM-DD", "player": "string", "type": "signed|released|traded|IR|suspended|recalled|...", "details": "string" }],
  "suspensions": [{ "player": "string", "length": "string", "reason": "string" }]
}`,
  }),

  makeResearchAgent({
    id: "ai-results-schedule",
    label: "AI · Results & Schedule",
    description: "Season record, standings position, last ~10 results with scores, next ~5 games with venue, rest/travel notes.",
    focus: `Establish where the team stands right now:
- Current season record (in the sport's normal format) and standings position (division/conference/table position, games back or points), plus home and away records if available.
- The last ~10 completed games: date, opponent, home/away, result and final score, competition.
- The next ~5 scheduled games: date (and local start time if available), opponent, home/away, venue, competition.
- Rest and travel notes for the next game: days of rest, back-to-backs, long road trips, time-zone changes, short weeks.`,
    outputHints: `{
  "season": "string",
  "record": "string",
  "homeRecord": "string",
  "awayRecord": "string",
  "standing": "string",
  "streak": "string",
  "recentGames": [{ "date": "YYYY-MM-DD", "opponent": "string", "homeAway": "home|away|neutral", "result": "W|L|D|OTL", "score": "27-20", "competition": "string" }],
  "upcomingGames": [{ "date": "YYYY-MM-DD", "time": "string", "opponent": "string", "homeAway": "home|away|neutral", "venue": "string", "competition": "string" }],
  "restTravelNotes": ["string"]
}`,
  }),

  makeResearchAgent({
    id: "ai-stats",
    label: "AI · Team Stats",
    description: "Offensive/defensive team stats with league ranks, sport-appropriate advanced metrics, player stat leaders, home/away splits, recent form.",
    focus: `Profile the team statistically for the current season:
- Core offensive and defensive team stats with league rank for each (e.g. points/goals/runs for and against per game, yardage, shooting, possession, etc. as appropriate).
- Advanced metrics appropriate to the sport (e.g. NFL: EPA/play, success rate, DVOA if public; NBA: offensive/defensive/net rating, pace, eFG%; MLB: wRC+, team ERA/FIP, run differential; NHL: xGF%, Corsi, PP%/PK%, GSAx; soccer: xG/xGA, PPDA).
- Top individual stat leaders in the main categories.
- Home vs away splits and recent form (last 5 / last 10) versus season averages.
Prefer league stats sites, ESPN, and the Sports-Reference family / FBref / Natural Stat Trick / NBA.com stats. Always give an "as of" date.`,
    outputHints: `{
  "asOf": "YYYY-MM-DD",
  "offense": [{ "label": "string", "value": "string", "rank": "string" }],
  "defense": [{ "label": "string", "value": "string", "rank": "string" }],
  "advanced": [{ "label": "string", "value": "string", "rank": "string", "context": "string" }],
  "leaders": [{ "category": "string", "player": "string", "value": "string" }],
  "splits": { "home": "string", "away": "string" },
  "recentForm": "string"
}`,
  }),

  makeResearchAgent({
    id: "ai-news-sentiment",
    label: "AI · News & Sentiment",
    description: "Significant news from the last ~7 days (coaching, front office, locker room) with per-item sentiment and the overall narrative.",
    focus: `Summarise the significant news about the team from roughly the last 7 days:
- Game-related storylines, player news, coaching and front-office developments, contract situations, locker-room / chemistry reports, off-field issues.
- For each item: headline, outlet, publish date, URL, a one- or two-sentence summary, and sentiment for the team (positive / negative / neutral).
- Finally, the overall media narrative around the team right now and whether sentiment is trending up or down.
Skip rumours from low-credibility sources unless widely reported, and label them as rumours.`,
    outputHints: `{
  "news": [{ "title": "string", "url": "string", "source": "string", "published": "YYYY-MM-DD", "summary": "string", "sentiment": "positive|negative|neutral" }],
  "coachingFrontOffice": ["string"],
  "lockerRoom": ["string"],
  "overallSentiment": "positive|negative|neutral|mixed",
  "narrative": "string"
}`,
  }),

  makeResearchAgent({
    id: "ai-betting-market",
    label: "AI · Betting Market",
    description: "Lines for the next game(s) across books with movement, ATS / O-U records and trends, public betting splits, notable market notes (informational).",
    focus: `Research the betting market around the team, for informational analysis only (do not give betting advice or picks):
- Current lines for the next game (and the one after if posted): point spread / puck line / run line, moneyline, and total, across several sportsbooks where available, with the opening line and line movement.
- The team's season ATS record and over/under record, plus notable splits/trends (home/away ATS, as favourite/underdog, after a loss, etc.).
- Public betting percentages (bets % and money %) if published (e.g. Action Network, Covers, VegasInsider).
- Notable market notes: reverse line movement, steam moves, injury-driven moves, futures odds changes.
Always include the timestamp/date the lines were observed and the source.`,
    outputHints: `{
  "asOf": "YYYY-MM-DD",
  "lines": [{ "game": "Team A @ Team B, YYYY-MM-DD", "book": "string", "spread": "string", "moneyline": "string", "total": "string", "open": "string", "notes": "string" }],
  "lineMovement": ["string"],
  "atsRecord": "string",
  "ouRecord": "string",
  "trends": ["string"],
  "publicBetting": [{ "game": "string", "market": "spread|moneyline|total", "betsPct": "string", "moneyPct": "string", "source": "string" }],
  "marketNotes": "string"
}`,
  }),

  makeResearchAgent({
    id: "ai-matchup-scout",
    label: "AI · Matchup Scout",
    description: "Scouts the next opponent: their form, injuries, key matchups and head-to-head history.",
    focus: `Identify the team's NEXT scheduled opponent (confirm the date and venue), then scout that opponent:
- The opponent's record, standing, and recent form (last ~5 results).
- The opponent's current injury report and key absences.
- Key matchups and stylistic edges (e.g. units vs units, star vs defender, pace/style clashes) and what statistics say about them.
- Head-to-head history: recent meetings with dates and scores, and the all-time / recent series record.`,
    outputHints: `{
  "nextGame": { "date": "YYYY-MM-DD", "opponent": "string", "homeAway": "home|away|neutral", "venue": "string", "competition": "string" },
  "opponentRecord": "string",
  "opponentStanding": "string",
  "opponentForm": [{ "date": "YYYY-MM-DD", "opponent": "string", "result": "string", "score": "string" }],
  "opponentInjuries": [{ "player": "string", "position": "string", "status": "string", "injury": "string" }],
  "keyMatchups": ["string"],
  "headToHead": { "seriesRecord": "string", "recentMeetings": [{ "date": "YYYY-MM-DD", "winner": "string", "score": "string", "venue": "string" }] },
  "scoutingNotes": "string"
}`,
  }),
];
