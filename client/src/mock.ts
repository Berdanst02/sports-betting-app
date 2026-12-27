// DEV-ONLY mock backend. Activated with ?mock=1 (see api.ts MOCK_MODE).
// Replays a fake swarm run with a fictional team so the UI can be exercised
// without the server. Nothing here ships in normal use (dynamic import, dev-gated).

import type { Health, JobSummary, StreamHandlers, WorkerInfo } from "./api";
import type { BetAnalysisRequest, BetCandidate, BetCard, LeagueKey, MarketKey, Parlay } from "./betTypes";
import type { HarvestRequest, Job, TeamDossier, WorkerEvent, WorkerResult } from "./types";

const WORKERS: WorkerInfo[] = [
  { id: "espn-team", label: "ESPN Team", kind: "collector", description: "Team profile, record and standing from ESPN's public API." },
  { id: "espn-roster", label: "ESPN Roster", kind: "collector", description: "Full active roster with positions and jersey numbers." },
  { id: "espn-schedule", label: "ESPN Schedule", kind: "collector", description: "Recent results and upcoming fixtures." },
  { id: "espn-injuries", label: "ESPN Injuries", kind: "collector", description: "Official injury report entries." },
  { id: "news-rss", label: "News RSS", kind: "collector", description: "Headlines from Google News RSS for the team." },
  { id: "ai-results-schedule", label: "Results & Schedule", kind: "claude-agent", description: "Claude verifies recent results and upcoming fixtures." },
  { id: "ai-roster-injuries", label: "Roster & Injuries", kind: "claude-agent", description: "Claude researches injury status, practice reports and return timelines." },
  { id: "ai-news-sentiment", label: "News & Sentiment", kind: "claude-agent", description: "Claude scans beat coverage for storylines and locker-room news." },
  { id: "ai-betting-market", label: "Betting Market", kind: "claude-agent", description: "Claude gathers current lines, line movement and ATS/OU trends." },
  { id: "ai-stats", label: "Advanced Stats", kind: "claude-agent", description: "Claude pulls advanced team and player metrics." },
  { id: "ai-matchup-scout", label: "Matchup Scout", kind: "claude-agent", description: "Claude summarizes scheme and the next matchup." },
];

const SYNTH = { id: "synthesizer", label: "Synthesizer", kind: "synthesizer" as const, description: "Merges all findings into the team dossier." };

const LOG_LINES: Record<string, string[]> = {
  collector: ["Resolving team id...", "GET site.api.espn.com ... 200", "Parsing payload", "Normalizing fields", "Cross-checking league slug", "Wrote structured data"],
  "claude-agent": [
    "Reviewing collector output (phase 1)",
    "web_search: \"{team} injury report this week\"",
    "Reading 4 results",
    "web_search: \"{team} practice participation\"",
    "Found conflicting reports, verifying",
    "web_fetch: team official site",
    "Drafting report",
    "Extracting structured findings",
  ],
  synthesizer: ["Collecting 10 worker results", "Deduplicating roster + injuries", "Resolving source conflicts", "Writing executive summary", "Validating dossier schema"],
};

export function mockHealth(): Promise<Health> {
  const q = new URLSearchParams(location.search);
  return Promise.resolve({ ok: true, hasApiKey: !q.has("nokey"), subscription: { installed: true, loggedIn: !q.has("nosub") }, hasOddsApiKey: q.has("odds") });
}

export function mockWorkers(): Promise<WorkerInfo[]> {
  return delay(250).then(() => WORKERS);
}

const jobs = new Map<string, Job>();

export async function mockStartHarvest(req: HarvestRequest): Promise<{ jobId: string }> {
  await delay(300);
  const id = `mock-${Math.random().toString(36).slice(2, 8)}`;
  jobs.set(id, { id, req, status: "running", createdAt: new Date().toISOString(), results: [] });
  return { jobId: id };
}

export async function mockListJobs(): Promise<JobSummary[]> {
  await delay(200);
  ensureSeed();
  return [...jobs.values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((j) => ({ id: j.id, team: j.req.team, sport: j.kind === "bets" ? "" : j.req.sport, status: j.status, createdAt: j.createdAt, kind: j.kind ?? "team" }));
}

export async function mockGetJob(id: string): Promise<Job> {
  await delay(250);
  ensureSeed();
  const j = jobs.get(id);
  if (!j) throw new Error("404 Not Found - job not found");
  return j;
}

function ensureSeed() {
  if (!jobs.has("mock-bets-seed")) {
    const req = defaultBetRequest();
    const created = new Date(Date.now() - 50 * 60_000).toISOString();
    const card = fakeBetCard(req);
    jobs.set("mock-bets-seed", {
      id: "mock-bets-seed",
      kind: "bets",
      betRequest: req,
      betCard: card,
      req: { team: betLabel(req), sport: "other" },
      status: "done",
      createdAt: created,
      finishedAt: created,
      results: betSteps(req, card).map((st) => fakeBetResult(st, card, Date.now() - 50 * 60_000)),
    });
  }
  if (jobs.has("mock-seed")) return;
  const req: HarvestRequest = { team: "Metro City Comets", sport: "football", league: "nfl" };
  const created = new Date(Date.now() - 3 * 3600_000).toISOString();
  const results = WORKERS.map((w, i) => fakeResult(w, req, Date.now() - 3 * 3600_000 + i * 4000, i === 5 ? false : true));
  jobs.set("mock-seed", { id: "mock-seed", req, status: "done", createdAt: created, finishedAt: created, results, dossier: fakeDossier(req) });
}

export function mockSubscribe(jobId: string, h: StreamHandlers): () => void {
  const timers: number[] = [];
  const job = jobs.get(jobId);
  if (job?.kind === "bets") return mockSubscribeBets(job, h);
  const req = job?.req ?? { team: "Metro City Comets", sport: "football" as const };
  const selected = req.workers?.length ? WORKERS.filter((w) => req.workers!.includes(w.id)) : WORKERS;
  const emit = (ev: WorkerEvent, at: number) => {
    timers.push(window.setTimeout(() => h.onEvent(ev), at));
  };

  h.onConnection?.("open");
  emit({ type: "job", jobId, status: "running", workers: [...selected, SYNTH] }, 50);

  const collectors = selected.filter((w) => w.kind === "collector");
  const agents = selected.filter((w) => w.kind === "claude-agent");
  let phase2Start = 400;
  const results: WorkerResult[] = [];

  collectors.forEach((w, i) => {
    const start = 300 + i * 150;
    const dur = 1500 + Math.random() * 2500;
    const fail = false;
    runWorker(w, start, dur, fail);
    phase2Start = Math.max(phase2Start, start + dur + 200);
  });
  let synthStart = phase2Start;
  agents.forEach((w, i) => {
    const start = phase2Start + i * 200;
    const dur = 4000 + Math.random() * 4000;
    runWorker(w, start, dur, false);
    synthStart = Math.max(synthStart, start + dur + 300);
  });

  // synthesizer
  emit({ type: "status", workerId: SYNTH.id, status: "running" }, synthStart);
  LOG_LINES.synthesizer.forEach((m, i) => emit({ type: "log", workerId: SYNTH.id, msg: m, at: "" }, synthStart + 300 + i * 500));
  const dossier = fakeDossier(req);
  const endAt = synthStart + 300 + LOG_LINES.synthesizer.length * 500 + 300;
  emit({ type: "dossier", dossier }, endAt);
  emit({ type: "status", workerId: SYNTH.id, status: "done" }, endAt + 20);
  emit({ type: "done", status: "done" }, endAt + 100);
  timers.push(
    window.setTimeout(() => {
      if (job) Object.assign(job, { status: "done", dossier, results, finishedAt: new Date().toISOString() });
      h.onConnection?.("closed");
    }, endAt + 150),
  );

  function runWorker(w: WorkerInfo, start: number, dur: number, fail: boolean) {
    emit({ type: "status", workerId: w.id, status: "running" }, start);
    const lines = LOG_LINES[w.kind] ?? [];
    const step = dur / (lines.length + 1);
    lines.forEach((m, i) => {
      const msg = m.replace("{team}", req.team);
      timers.push(
        window.setTimeout(() => h.onEvent({ type: "log", workerId: w.id, msg, at: new Date().toISOString() }), start + step * (i + 1)),
      );
    });
    timers.push(
      window.setTimeout(() => {
        const r = fakeResult(w, req, Date.now() - dur, !fail);
        results.push(r);
        if (fail) h.onEvent({ type: "log", workerId: w.id, msg: "HTTP 429 Too Many Requests", at: new Date().toISOString() });
        h.onEvent({ type: "result", workerId: w.id, result: r });
        h.onEvent({ type: "status", workerId: w.id, status: fail ? "error" : "done", error: r.error });
      }, start + dur),
    );
  }

  return () => timers.forEach((t) => clearTimeout(t));
}

function delay(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

function fakeResult(w: WorkerInfo, req: HarvestRequest, startedMs: number, ok: boolean): WorkerResult {
  const isAgent = w.kind === "claude-agent";
  return {
    workerId: w.id,
    kind: w.kind,
    ok,
    error: ok ? undefined : "HTTP 429 Too Many Requests (rate limited by source)",
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(startedMs + (isAgent ? 6200 : 2100)).toISOString(),
    data: ok
      ? isAgent
        ? { findings: [{ claim: `${req.team} QB limited in Wednesday practice`, confidence: "high" }, { claim: "Line moved from -3 to -4.5", confidence: "medium" }] }
        : { team: req.team, items: [{ id: 1, name: "Sample A", value: 42 }, { id: 2, name: "Sample B", nested: { ok: true, list: [1, 2, 3] } }], fetched: 2 }
      : null,
    report: isAgent && ok
      ? `## ${w.label} findings\n\n**${req.team}** enter the week as a *slight favorite*. Key points:\n\n- Starting QB was **limited** Wednesday (ankle), expected to play.\n- WR2 ruled **out**; rookie expected to start.\n- Line opened -3 and moved to -4.5 after sharp action.\n\n### Notes\n1. Weather forecast: 12 mph wind, 34F.\n2. Opponent on short rest.\n\nSee [team site](https://example.com) for the full report. Inline \`code\` sample.`
      : undefined,
    sources: ok
      ? [
          { title: "Official team site", url: "https://example.com/team" },
          { title: "League injury report", url: "https://example.com/injuries", fetchedAt: new Date().toISOString() },
        ]
      : [],
    usage: isAgent ? { inputTokens: 18234, outputTokens: 2310, webSearches: 5 } : undefined,
  };
}

function fakeDossier(req: HarvestRequest): TeamDossier {
  const team = req.team || "Metro City Comets";
  return {
    team,
    sport: req.sport,
    league: req.league || "nfl",
    generatedAt: new Date().toISOString(),
    summary: `**${team}** (11-3) sit atop the division after a five-game win streak, powered by a top-5 scoring offense. The main concern is health at receiver: the WR2 is **out** and the starting QB was limited midweek with an ankle issue but is expected to play.\n\n- Market has moved toward the ${team} (-3 to -4.5).\n- Defense has allowed under 20 points in 6 straight.\n- Short-rest opponent on the road.`,
    record: "11-3",
    standing: "1st, North Division",
    coach: "Dana Whitfield",
    venue: "Harbor Point Stadium",
    keyStats: [
      { label: "Points / game", value: "28.4", context: "4th in league" },
      { label: "Points allowed", value: "18.1", context: "6th" },
      { label: "Turnover diff.", value: "+9" },
      { label: "3rd down %", value: "46.2%", context: "2nd" },
      { label: "ATS", value: "9-5" },
      { label: "O/U", value: "6-8" },
    ],
    roster: [
      { name: "Jordan Hale", position: "QB", number: "7", status: "questionable", notes: "Ankle, limited Wed" },
      { name: "Marcus Bell", position: "RB", number: "22", status: "active" },
      { name: "Tyrell Knox", position: "WR", number: "11", status: "active" },
      { name: "Devin Ortiz", position: "WR", number: "14", status: "out", notes: "Hamstring" },
      { name: "Sam Ricketts", position: "TE", number: "87", status: "active" },
      { name: "Leo Varga", position: "LT", number: "71", status: "active" },
      { name: "Andre Pike", position: "DE", number: "91", status: "IR" },
      { name: "Chris Mabry", position: "LB", number: "54", status: "active" },
      { name: "Isaiah Dunn", position: "CB", number: "24", status: "doubtful", notes: "Concussion protocol" },
      { name: "Noah Fenwick", position: "S", number: "31", status: "active" },
      { name: "Eli Strand", position: "K", number: "3", status: "active" },
    ],
    injuries: [
      { player: "Jordan Hale", position: "QB", injury: "Ankle", status: "Questionable", expectedReturn: "This week", updated: "2026-12-17", source: "Team report" },
      { player: "Devin Ortiz", position: "WR", injury: "Hamstring", status: "Out", expectedReturn: "Week 17", updated: "2026-12-18" },
      { player: "Isaiah Dunn", position: "CB", injury: "Concussion", status: "Doubtful", updated: "2026-12-18" },
      { player: "Andre Pike", position: "DE", injury: "Knee (ACL)", status: "IR", expectedReturn: "Season" },
      { player: "Marcus Bell", position: "RB", injury: "Rest", status: "Day-to-day" },
    ],
    recentGames: [
      { date: "2026-12-14", opponent: "Riverside Hawks", homeAway: "home", result: "W 27-20", competition: "Regular season" },
      { date: "2026-12-07", opponent: "Granite Bay Miners", homeAway: "away", result: "W 31-17" },
      { date: "2026-11-30", opponent: "Lakeshore Pilots", homeAway: "home", result: "W 24-10" },
      { date: "2026-11-23", opponent: "Capital Sentinels", homeAway: "away", result: "W 20-19" },
      { date: "2026-11-16", opponent: "Desert Vipers", homeAway: "neutral", result: "L 13-23" },
    ],
    upcomingGames: [
      { date: "2026-12-21", opponent: "Northgate Wolves", homeAway: "away", competition: "Regular season" },
      { date: "2026-12-28", opponent: "Riverside Hawks", homeAway: "home" },
    ],
    news: [
      { title: `${team} QB limited with ankle, expected to start`, url: "https://example.com/news/1", source: "Local Beat", published: "2026-12-18", summary: "Coach says the QB 'looked sharp' in walkthroughs.", sentiment: "neutral" },
      { title: "Defense extends streak of sub-20 games to six", url: "https://example.com/news/2", source: "League Wire", published: "2026-12-15", sentiment: "positive" },
      { title: "WR Ortiz ruled out, rookie steps in", url: "https://example.com/news/3", source: "Sports Daily", published: "2026-12-18", summary: "Hamstring strain will keep Ortiz out at least one week.", sentiment: "negative" },
      { title: "Front office extends head coach through 2030", source: "Team release", published: "2026-12-12" },
    ],
    betting: {
      lines: [
        { game: `${team} @ Northgate Wolves, 2026-12-21`, book: "Consensus", spread: "-4.5", moneyline: "-205", total: "44.5" },
        { game: `${team} @ Northgate Wolves, 2026-12-21`, book: "Book A", spread: "-4", moneyline: "-198", total: "45", notes: "Opened -3" },
      ],
      trends: ["9-5 ATS this season", "Under is 5-1 in their last 6 road games", "6-1 ATS as road favorite of 3-7 points"],
      marketNotes: "Sharp money pushed the spread through the key number of 3 early in the week; total has dipped 1.5 points on wind forecast.",
    },
    keyInsights: [
      "QB ankle is the swing factor; mobility-dependent red-zone offense could stall if limited.",
      "Opponent on short rest after a Monday night game.",
      "Wind 12-15 mph favors the under and the run game.",
    ],
    dataGaps: ["Could not confirm Friday practice participation", "No reliable player-prop lines found"],
    conflicts: ["ESPN lists Dunn as Questionable; beat reporter says Doubtful (used Doubtful, newer)"],
    sources: [
      { title: "ESPN team page", url: "https://example.com/espn" },
      { title: "Official injury report", url: "https://example.com/injuries" },
      { title: "Local Beat article", url: "https://example.com/news/1" },
      { url: "https://example.com/odds" },
    ],
  };
}

// ======================= Bet Lab mock (?mock=1&lab=1) =======================

function defaultBetRequest(): BetAnalysisRequest {
  return {
    leagues: ["nfl", "nba"],
    targetBook: "fanduel",
    bankroll: 1000,
    kellyMultiplier: 0.25,
    minEv: 0.01,
    maxParlayLegs: 3,
    hoursAhead: 72,
    markets: ["h2h", "spreads", "totals"],
    useClaude: true,
    provider: "subscription",
    model: "claude-opus-5-5",
    effort: "medium",
    budget: "medium",
  };
}

const LEAGUE_NAMES: Record<string, string> = { nfl: "NFL", ncaaf: "NCAAF", nba: "NBA", ncaab: "NCAAB", wnba: "WNBA", mlb: "MLB", nhl: "NHL", epl: "EPL", laliga: "La Liga", bundesliga: "Bundesliga", seriea: "Serie A", ligue1: "Ligue 1", mls: "MLS", ucl: "UCL" };

function betLabel(req: BetAnalysisRequest): string {
  return `Bet Lab: ${req.leagues.map((l) => LEAGUE_NAMES[l] ?? l.toUpperCase()).join(", ")}`;
}

export async function mockStartBets(req: BetAnalysisRequest): Promise<{ jobId: string }> {
  await delay(300);
  const id = `mock-bets-${Math.random().toString(36).slice(2, 8)}`;
  jobs.set(id, { id, kind: "bets", betRequest: req, req: { team: betLabel(req), sport: "other" }, status: "running", createdAt: new Date().toISOString(), results: [] });
  return { jobId: id };
}

interface MockGame {
  league: LeagueKey;
  sport: "football" | "basketball";
  away: string;
  home: string;
  inHours: number;
  ml: [number, number]; // away, home
  spread: number; // home point
  spreadPx: [number, number]; // away, home
  total: number;
  totalPx: [number, number]; // over, under
  /** fair-prob tilt vs. no-vig market for [home ML, home spread, over] */
  tilt: [number, number, number];
}

const MOCK_GAMES: MockGame[] = [
  { league: "nfl", sport: "football", away: "Buffalo Bills", home: "Kansas City Chiefs", inHours: 26, ml: [130, -152], spread: -3, spreadPx: [-108, -112], total: 47.5, totalPx: [-110, -110], tilt: [0.012, -0.004, -0.031] },
  { league: "nfl", sport: "football", away: "Detroit Lions", home: "Green Bay Packers", inHours: 29, ml: [-125, 105], spread: 1.5, spreadPx: [-110, -110], total: 51.5, totalPx: [-105, -115], tilt: [0.034, 0.028, 0.006] },
  { league: "nfl", sport: "football", away: "Dallas Cowboys", home: "Philadelphia Eagles", inHours: 30, ml: [240, -298], spread: -7, spreadPx: [-105, -115], total: 44.5, totalPx: [-112, -108], tilt: [-0.006, -0.021, 0.004] },
  { league: "nfl", sport: "football", away: "San Francisco 49ers", home: "Seattle Seahawks", inHours: 54, ml: [-180, 150], spread: 3.5, spreadPx: [-102, -118], total: 43.5, totalPx: [-110, -110], tilt: [-0.002, 0.003, 0.022] },
  { league: "nba", sport: "basketball", away: "Boston Celtics", home: "Milwaukee Bucks", inHours: 8, ml: [-145, 122], spread: 3, spreadPx: [-110, -110], total: 226.5, totalPx: [-108, -112], tilt: [0.004, 0.026, 0.009] },
  { league: "nba", sport: "basketball", away: "Denver Nuggets", home: "Los Angeles Lakers", inHours: 11, ml: [-118, -102], spread: 1, spreadPx: [-110, -110], total: 231.5, totalPx: [-110, -110], tilt: [0.018, 0.015, -0.027] },
  { league: "nba", sport: "basketball", away: "New York Knicks", home: "Oklahoma City Thunder", inHours: 33, ml: [320, -410], spread: -9.5, spreadPx: [-108, -112], total: 220.5, totalPx: [-115, -105], tilt: [0.011, -0.003, 0.001] },
  { league: "nba", sport: "basketball", away: "Phoenix Suns", home: "Golden State Warriors", inHours: 35, ml: [110, -130], spread: -2, spreadPx: [-112, -108], total: 229, totalPx: [-110, -110], tilt: [-0.025, -0.019, 0.017] },
];

function dec(a: number) {
  return a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a);
}
function amer(d: number) {
  return d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1));
}
function r4(x: number) {
  return Math.round(x * 10000) / 10000;
}

function lastName(team: string) {
  return team.split(" ").slice(-1)[0];
}

function buildCandidates(req: BetAnalysisRequest, multiBook: boolean): BetCandidate[] {
  const out: BetCandidate[] = [];
  const now = Date.now();
  const games = MOCK_GAMES.filter((g) => req.leagues.includes(g.league) && g.inHours <= req.hoursAhead);
  games.forEach((g, gi) => {
    const gameId = `${g.league}-${gi}-${lastName(g.away)}-${lastName(g.home)}`.toLowerCase();
    const game = `${g.away} @ ${g.home}`;
    const commence = new Date(now + g.inHours * 3600_000).toISOString();
    const pairs: { market: MarketKey; sides: { sel: string; px: number; point?: number }[]; tilt: number }[] = [
      { market: "h2h", sides: [{ sel: g.away, px: g.ml[0] }, { sel: g.home, px: g.ml[1] }], tilt: g.tilt[0] },
      { market: "spreads", sides: [{ sel: g.away, px: g.spreadPx[0], point: -g.spread }, { sel: g.home, px: g.spreadPx[1], point: g.spread }], tilt: g.tilt[1] },
      { market: "totals", sides: [{ sel: "Over", px: g.totalPx[0], point: g.total }, { sel: "Under", px: g.totalPx[1], point: g.total }], tilt: g.tilt[2] },
    ];
    for (const pr of pairs) {
      if (!req.markets.includes(pr.market)) continue;
      const i0 = 1 / dec(pr.sides[0].px);
      const i1 = 1 / dec(pr.sides[1].px);
      // index 1 is home / Over-adjacent; tilt applies to home for h2h/spreads and to Over (index 0) for totals
      const nv1 = i1 / (i0 + i1);
      const fair1 = pr.market === "totals" ? 1 - (i0 / (i0 + i1) + pr.tilt) : nv1 + pr.tilt;
      const fairs = [1 - fair1, fair1];
      pr.sides.forEach((sd, si) => {
        const d = dec(sd.px);
        const implied = 1 / d;
        const fair = fairs[si];
        const ev = fair * d - 1;
        const kellyFull = ev > 0 ? ev / (d - 1) : 0;
        const stake = ev > 0 ? Math.min(req.bankroll * kellyFull * req.kellyMultiplier, req.bankroll * 0.05) : 0;
        const books = multiBook ? 5 + ((gi + si) % 4) : 1;
        const notes: string[] = [];
        const better = multiBook && ev > 0 && (gi + si) % 3 === 0;
        if (better) notes.push(`DraftKings has ${amer(d + 0.04) > 0 ? "+" : ""}${amer(d + 0.04)} — shop the line if you have an account there.`);
        if (pr.market === "spreads" && Math.abs(sd.point ?? 0) === 3) notes.push("Key number 3: half-point moves matter a lot here.");
        if (pr.market === "totals" && g.sport === "football" && sd.sel === "Under" && gi === 0) notes.push("Wind 15+ mph in the forecast.");
        if (g.inHours < 12) notes.push("Tips off soon — lineups/injury news may still move this.");
        out.push({
          id: `${gameId}|${pr.market}|${sd.sel}|${sd.point ?? ""}`,
          gameId,
          league: g.league,
          game,
          commence,
          market: pr.market,
          selection: sd.sel,
          point: sd.point,
          book: req.targetBook,
          americanOdds: sd.px,
          decimalOdds: r4(d),
          impliedProb: r4(implied),
          fairProb: r4(fair),
          fairProbMethod: multiBook ? `No-vig consensus of ${books} books (Pinnacle weighted 2x)` : "ESPN single-book no-vig + rating adjustment (model-based)",
          edge: r4(fair - implied),
          ev: r4(ev),
          kellyFull: r4(kellyFull),
          stake: Math.round(stake * 100) / 100,
          booksCompared: books,
          bestPrice: multiBook ? { book: better ? "draftkings" : req.targetBook, americanOdds: better ? amer(d + 0.04) : sd.px } : undefined,
          confidence: ev >= 0.04 && books >= 5 ? "high" : ev >= 0.02 ? "medium" : "low",
          notes,
        });
      });
    }
  });
  return out;
}

const AI_REASONS: Record<"confirm" | "caution" | "avoid", string[]> = {
  confirm: [
    "Injury report is clean for both sides and the line hasn't moved against this side since open. No news explains the gap — edge looks real.",
    "Starting lineup confirmed; sharp-book consensus agrees with our fair price. Market at the target book is simply slow.",
  ],
  caution: [
    "Star guard listed questionable (ankle) — the edge may just be the market pricing in his absence. Re-check 60 min before tip.",
    "Line has moved 1.5 points toward this side in the last 3 hours; most of the value may already be gone at other books.",
  ],
  avoid: ["Starting QB ruled OUT this afternoon; the target book hasn't adjusted but our consensus inputs pre-date the news. Edge is stale, not real."],
};

function annotate(cands: BetCandidate[], req: BetAnalysisRequest) {
  if (!req.useClaude) return;
  const gameIds = [...new Set(cands.filter((c) => c.ev > 0).map((c) => c.gameId))].slice(0, { low: 2, medium: 4, high: 6 }[req.budget ?? "medium"]);
  let i = 0;
  for (const c of cands) {
    if (c.ev <= 0 || !gameIds.includes(c.gameId)) continue;
    const verdict = i % 5 === 3 ? "avoid" : i % 3 === 1 ? "caution" : "confirm";
    const list = AI_REASONS[verdict];
    c.ai = { verdict, reason: list[i % list.length] };
    i++;
  }
}

function combos<T>(items: T[], k: number): T[][] {
  const res: T[][] = [];
  const rec = (start: number, acc: T[]) => {
    if (acc.length === k) return void res.push(acc);
    for (let i = start; i < items.length; i++) rec(i + 1, [...acc, items[i]]);
  };
  rec(0, []);
  return res;
}

function makeParlay(legs: BetCandidate[], req: BetAnalysisRequest, tag: string): Parlay | null {
  if (new Set(legs.map((l) => l.gameId)).size !== legs.length) return null;
  const d = legs.reduce((a, l) => a * l.decimalOdds, 1);
  const prob = legs.reduce((a, l) => a * l.fairProb, 1);
  const ev = prob * d - 1;
  const kellyFull = ev > 0 ? ev / (d - 1) : 0;
  const stake = ev > 0 ? Math.min(req.bankroll * kellyFull * req.kellyMultiplier * 0.5, req.bankroll * 0.02) : 0;
  const notes = [`Legs from ${legs.length} different games, treated as independent.`];
  if (ev <= 0) notes.push("Negative EV: the payout doesn't cover the risk. Fun-money only.");
  if (legs.some((l) => l.ai?.verdict === "caution")) notes.push("Includes a leg Claude flagged with caution.");
  return {
    id: `${tag}-${legs.map((l) => l.id).join("+")}`,
    legs,
    decimalOdds: r4(d),
    americanOdds: amer(d),
    prob: r4(prob),
    ev: r4(ev),
    kellyFull: r4(kellyFull),
    stake: Math.round(stake * 100) / 100,
    notes,
  };
}

function fakeBetCard(req: BetAnalysisRequest): BetCard {
  const multiBook = new URLSearchParams(location.search).has("odds");
  const all = buildCandidates(req, multiBook);
  annotate(all, req);
  const valueBets = all.filter((c) => c.ev >= req.minEv && c.ai?.verdict !== "avoid").sort((a, b) => b.ev - a.ev);
  const posOnly = req.onlyPositiveEv === true;
  const mostLikely = [...all].filter((c) => !posOnly || c.ev > 0).sort((a, b) => b.fairProb - a.fairProb).slice(0, 10);
  const top = [...all].sort((a, b) => b.ev - a.ev)[0];
  const bestEvSeen = top ? { ev: top.ev, selection: top.selection, book: top.book, americanOdds: top.americanOdds } : null;

  const maxK = Math.max(2, Math.min(5, req.maxParlayLegs));
  const vPool = valueBets.slice(0, 7);
  const bestValue: Parlay[] = [];
  for (let k = 2; k <= maxK; k++) for (const c of combos(vPool, k)) {
    const p = makeParlay(c, req, "bv");
    if (p && p.ev > 0) bestValue.push(p);
  }
  bestValue.sort((a, b) => b.ev - a.ev);

  const sPool = all.filter((c) => c.fairProb >= 0.55 && c.ai?.verdict !== "avoid").sort((a, b) => b.fairProb - a.fairProb).slice(0, 8);
  const safest: Parlay[] = [];
  for (let k = 2; k <= maxK; k++) for (const c of combos(sPool, k)) {
    const p = makeParlay(c, req, "sf");
    if (p && p.americanOdds >= 100 && (!posOnly || p.ev > 0)) safest.push(p);
  }
  safest.sort((a, b) => b.prob - a.prob);

  const gamesAnalyzed = new Set(all.map((c) => c.gameId)).size;
  const warnings: string[] = [];
  if (!multiBook) warnings.push("ESPN odds only: one sportsbook, so fair probabilities are model-based rather than a true multi-book consensus. Treat edges as rough.");
  warnings.push("Lines move fast; re-check the price at the book before placing. Edges under 2% often vanish with a half-point move.");
  if (req.kellyMultiplier >= 1) warnings.push("Full Kelly selected: expect large bankroll swings even if the edges are real.");
  if (all.some((c) => c.ai?.verdict === "avoid")) warnings.push("1+ candidate was removed from value bets because a Claude analyst found news the odds inputs pre-date.");

  return {
    generatedAt: new Date().toISOString(),
    request: req,
    targetBooks: req.targetBooks?.length ? req.targetBooks : [req.targetBook],
    bestEvSeen,
    source: multiBook ? "the-odds-api" : "espn",
    gamesAnalyzed,
    booksSeen: multiBook ? ["fanduel", "draftkings", "betmgm", "caesars", "espnbet", "pinnacle", "betrivers"] : ["espnbet"],
    valueBets,
    mostLikely,
    parlays: { bestValue: bestValue.slice(0, 3), safest: safest.slice(0, 3) },
    allCandidates: all,
    strategistReport: req.useClaude ? strategistReport(valueBets, req) : undefined,
    methodology: [
      multiBook
        ? "Fair probability = no-vig consensus across all books returned by The Odds API, with Pinnacle (sharpest book) weighted 2x."
        : "Fair probability = ESPN's single-book line with the vig removed, nudged by a simple rating model. Less reliable than a multi-book consensus.",
      `Prices are taken from ${req.targetBook}; implied probability includes the book's vig.`,
      "EV per $1 = fair probability × decimal odds − 1. Edge = fair − implied.",
      `Stake = bankroll × full-Kelly fraction × ${req.kellyMultiplier}, capped at 5% of bankroll per bet.`,
      "Parlays combine legs from different games only and assume independence (no same-game correlation).",
      req.useClaude ? "Claude analysts web-searched injuries, lineup news and line movement for the top games and attached a verdict to each +EV pick." : "Claude analysts were off for this run.",
    ],
    warnings,
  };
}

function strategistReport(value: BetCandidate[], req: BetAnalysisRequest): string {
  const top = value.slice(0, 3);
  const lines = top.map((c, i) => `${i + 1}. **${c.selection}${c.point !== undefined ? ` ${c.point > 0 && c.market !== "totals" ? "+" : ""}${c.point}` : ""}** (${c.game}) at ${c.americanOdds > 0 ? "+" : ""}${c.americanOdds} — EV ${(c.ev * 100).toFixed(1)}%, stake $${c.stake.toFixed(2)}. ${c.ai ? `_Analyst: ${c.ai.verdict}._` : ""}`);
  const total = value.reduce((s, c) => s + c.stake, 0);
  return `## Slate summary\n\nThe board is **mostly efficient** — ${value.length} of the priced markets clear a ${(req.minEv * 100).toFixed(1)}% EV bar at ${req.targetBook}. That's typical; most of the edge is small and concentrated in a few slow lines.\n\n### Best spots\n\n${lines.join("\n") || "_Nothing cleared the bar._"}\n\n### Bankroll plan\n\n- Total suggested exposure: **$${total.toFixed(2)}** (${((total / req.bankroll) * 100).toFixed(1)}% of bankroll) across singles.\n- Treat parlays as optional: at most one small best-value parlay, never the safest list as a "lock".\n- Re-check anything flagged *caution* within an hour of start.\n\n> Variance dominates over a single slate. The goal is to bet good prices consistently, not to win tonight.`;
}

interface BetStep {
  id: string;
  label: string;
  kind: "collector" | "claude-agent" | "synthesizer";
  description: string;
}

function betSteps(req: BetAnalysisRequest, card: BetCard): BetStep[] {
  const steps: BetStep[] = [
    { id: "odds", label: "Odds ingest", kind: "collector", description: card.source === "the-odds-api" ? "Pulls every book's lines from The Odds API." : "Pulls ESPN scoreboard odds (single book)." },
    { id: "engine", label: "Quant engine", kind: "collector", description: "No-vig fair prices, EV, Kelly stakes and parlay search." },
  ];
  if (req.useClaude) {
    const games = [...new Set(card.allCandidates.filter((c) => c.ai).map((c) => c.game))];
    games.forEach((g, i) => steps.push({ id: `ai-game-${i + 1}`, label: `Claude analyst · ${g}`, kind: "claude-agent", description: `Injury, lineup and line-movement check for ${g}.` }));
    steps.push({ id: "strategist", label: "Strategist", kind: "synthesizer", description: "Writes the bankroll plan and slate summary." });
  }
  return steps;
}

const BET_LOGS: Record<string, string[]> = {
  odds: ["Resolving leagues → sport keys", "GET odds (h2h, spreads, totals)", "Normalizing book keys", "Matching team names across books", "Snapshot ready"],
  engine: ["Removing vig per book", "Building consensus fair prices", "Scoring EV + edge for every outcome", "Kelly sizing (capped 5%)", "Searching parlay combinations", "Ranking value / most likely / safest"],
  "claude-agent": ["Reading quant candidates for this game", "web_search: injury report", "web_search: line movement today", "Cross-checking starting lineups", "Writing verdicts"],
  synthesizer: ["Collecting analyst verdicts", "Dropping 'avoid' picks from value list", "Drafting bankroll plan", "Writing slate summary"],
};

function fakeBetResult(st: BetStep, card: BetCard, startedMs: number): WorkerResult {
  const agent = st.kind === "claude-agent";
  const game = st.label.replace("Claude analyst · ", "");
  const verdicts = card.allCandidates.filter((c) => c.game === game && c.ai).map((c) => ({ selection: c.selection, point: c.point, market: c.market, ...c.ai }));
  return {
    workerId: st.id,
    kind: st.kind,
    ok: true,
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(startedMs + (agent ? 9000 : 1500)).toISOString(),
    data:
      st.id === "odds"
        ? { source: card.source, games: card.gamesAnalyzed, books: card.booksSeen }
        : st.id === "engine"
          ? { candidates: card.allCandidates.length, valueBets: card.valueBets.length, parlays: card.parlays.bestValue.length + card.parlays.safest.length }
          : agent
            ? { game, verdicts }
            : { valueBets: card.valueBets.length },
    report: agent ? `## ${game}\n\n${verdicts.map((v) => `- **${v.selection}${v.point !== undefined ? ` ${v.point}` : ""}** (${v.market}): _${v.verdict}_ — ${v.reason}`).join("\n")}` : st.kind === "synthesizer" ? card.strategistReport : undefined,
    sources: agent ? [{ title: "League injury report", url: "https://example.com/injuries" }, { title: "Line movement tracker", url: "https://example.com/lines" }] : [],
    usage: agent || st.kind === "synthesizer" ? { inputTokens: 12400, outputTokens: 1650, webSearches: agent ? 4 : 0 } : undefined,
  };
}

function mockSubscribeBets(job: Job, h: StreamHandlers): () => void {
  const timers: number[] = [];
  const req = job.betRequest ?? defaultBetRequest();
  const card = job.betCard ?? fakeBetCard(req);
  const steps = betSteps(req, card);
  const results: WorkerResult[] = [];
  const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
  const ev = (e: WorkerEvent, ms: number) => at(ms, () => h.onEvent(e));

  h.onConnection?.("open");
  ev({ type: "job", jobId: job.id, status: "running", workers: steps }, 50);

  const run = (st: BetStep, start: number, dur: number) => {
    ev({ type: "status", workerId: st.id, status: "running" }, start);
    const lines = BET_LOGS[st.id] ?? BET_LOGS[st.kind] ?? [];
    lines.forEach((m, i) => ev({ type: "log", workerId: st.id, msg: m, at: new Date().toISOString() }, start + (dur / (lines.length + 1)) * (i + 1)));
    at(start + dur, () => {
      const r = fakeBetResult(st, card, Date.now() - dur);
      results.push(r);
      h.onEvent({ type: "result", workerId: st.id, result: r });
      h.onEvent({ type: "status", workerId: st.id, status: "done" });
    });
    return start + dur;
  };

  let t = run(steps[0], 300, 1800);
  t = run(steps[1], t + 150, 1400);
  const agents = steps.filter((s) => s.kind === "claude-agent");
  let agentEnd = t;
  agents.forEach((s, i) => (agentEnd = Math.max(agentEnd, run(s, t + 200 + i * 350, 3500 + (i % 3) * 900))));
  const strat = steps.find((s) => s.kind === "synthesizer");
  const end = strat ? run(strat, agentEnd + 250, 2200) : agentEnd;

  ev({ type: "betcard", card }, end + 100);
  ev({ type: "done", status: "done" }, end + 200);
  at(end + 250, () => {
    Object.assign(job, { status: "done", betCard: card, results, finishedAt: new Date().toISOString() });
    h.onConnection?.("closed");
  });
  return () => timers.forEach((x) => clearTimeout(x));
}
