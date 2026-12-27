import type { BetAnalysisRequest, BetCard } from "./betting/types";
// Shared contracts for the Team Intel harvesting swarm.
// Every collector and Claude agent produces a WorkerResult; the orchestrator
// fans them out in parallel, streams WorkerEvents to the UI, and the
// synthesizer merges everything into a TeamDossier.

export type Sport =
  | "football" // American football (NFL / NCAAF)
  | "basketball" // NBA / WNBA / NCAAB
  | "baseball" // MLB
  | "hockey" // NHL
  | "soccer" // any soccer league
  | "other";

export interface HarvestRequest {
  team: string; // e.g. "Kansas City Chiefs"
  sport: Sport;
  league?: string; // e.g. "nfl", "nba", "eng.1" (ESPN league slug), free text OK
  /** Extra focus/instructions for Claude agents, e.g. "focus on QB injury status" */
  notes?: string;
  /** Which workers to run. Omit = all. Ids from WORKER_IDS. */
  workers?: string[];
  /** "api" = ANTHROPIC_API_KEY (pay per token); "subscription" = Claude Code CLI signed in with Claude.ai */
  provider?: "api" | "subscription";
  /** Token budget for Claude work: low / medium (default) / high. Free collectors always run. */
  budget?: "low" | "medium" | "high";
  model?: string; // default claude-opus-5-5
  effort?: "low" | "medium" | "high" | "xhigh" | "max"; // default "medium"
  /** Max web searches per Claude agent. Default 6. */
  maxSearchesPerAgent?: number;
}

export type WorkerKind = "collector" | "claude-agent" | "synthesizer";

export interface SourceRef {
  title?: string;
  url: string;
  fetchedAt?: string; // ISO
}

/** What every worker returns. `data` is worker-specific free-form JSON. */
export interface WorkerResult {
  workerId: string;
  kind: WorkerKind;
  ok: boolean;
  error?: string;
  startedAt: string;
  finishedAt: string;
  /** Structured payload (roster arrays, articles, games…) */
  data: unknown;
  /** For Claude agents: the narrative research report (markdown) */
  report?: string;
  sources: SourceRef[];
  usage?: { inputTokens: number; outputTokens: number; webSearches: number };
}

/** Context handed to every worker. */
export interface WorkerContext {
  req: HarvestRequest;
  /** Push a human-readable progress line to the UI. */
  log: (msg: string) => void;
  signal: AbortSignal;
  /**
   * Results of collectors that finished before Claude agents started
   * (phase 1). Claude agents receive this so they can skip what's known and
   * verify / fill gaps.
   */
  priorResults?: WorkerResult[];
}

export interface Worker {
  id: string;
  kind: WorkerKind;
  label: string; // shown in UI
  description: string;
  run: (ctx: WorkerContext) => Promise<Omit<WorkerResult, "workerId" | "kind" | "startedAt" | "finishedAt">>;
}

// ---- Streaming events (server -> UI via SSE) ----
export type WorkerStatus = "queued" | "running" | "done" | "error" | "skipped";

export type WorkerEvent =
  | { type: "job"; jobId: string; status: JobStatus; workers: { id: string; label: string; kind: WorkerKind; description: string }[] }
  | { type: "status"; workerId: string; status: WorkerStatus; error?: string }
  | { type: "log"; workerId: string; msg: string; at: string }
  | { type: "result"; workerId: string; result: WorkerResult }
  | { type: "dossier"; dossier: TeamDossier }
  | { type: "betcard"; card: BetCard }
  | { type: "done"; status: JobStatus };

export type JobStatus = "running" | "done" | "error";

export interface Job {
  id: string;
  /** "team" = harvest (default), "bets" = Bet Lab analysis */
  kind?: "team" | "bets";
  betRequest?: BetAnalysisRequest;
  betCard?: BetCard;
  req: HarvestRequest;
  status: JobStatus;
  createdAt: string;
  finishedAt?: string;
  results: WorkerResult[];
  dossier?: TeamDossier;
  error?: string;
  /** The job's step list (as sent in the "job" event), saved so a finished job can be replayed with the right cards. */
  workers?: { id: string; label: string; kind: WorkerKind; description: string }[];
}

// ---- The unified output (produced by the synthesizer) ----
export interface Player {
  name: string;
  position?: string;
  number?: string;
  status?: string; // active / injured / questionable / out / IR …
  notes?: string;
}

export interface Injury {
  player: string;
  position?: string;
  injury?: string;
  status: string; // out / doubtful / questionable / day-to-day / IR
  expectedReturn?: string;
  updated?: string;
  source?: string;
}

export interface Game {
  date: string; // ISO date or as reported
  opponent: string;
  homeAway?: "home" | "away" | "neutral";
  result?: string; // "W 27-20", "L 1-3", or empty for upcoming
  score?: string;
  competition?: string;
}

export interface NewsItem {
  title: string;
  url?: string;
  source?: string;
  published?: string;
  summary?: string;
  sentiment?: "positive" | "negative" | "neutral";
}

export interface BettingLine {
  game: string; // "Chiefs @ Bills, 2026-12-21"
  book?: string;
  spread?: string;
  moneyline?: string;
  total?: string;
  notes?: string;
}

export interface TeamDossier {
  team: string;
  sport: string;
  league?: string;
  generatedAt: string;
  summary: string; // executive summary, markdown
  record?: string; // "11-3", "W-D-L 10-4-2"
  standing?: string; // "1st AFC West"
  coach?: string;
  venue?: string;
  keyStats: { label: string; value: string; context?: string }[];
  roster: Player[];
  injuries: Injury[];
  recentGames: Game[];
  upcomingGames: Game[];
  news: NewsItem[];
  betting: {
    lines: BettingLine[];
    trends: string[]; // ATS, O/U, situational trends
    marketNotes?: string;
  };
  keyInsights: string[]; // bullet insights useful for analysis
  dataGaps: string[]; // what the swarm couldn't confirm
  conflicts: string[]; // where sources disagreed
  sources: SourceRef[];
}
