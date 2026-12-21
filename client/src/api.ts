import type { BetAnalysisRequest } from "./betTypes";
import type { HarvestRequest, Job, JobStatus, Sport, WorkerEvent, WorkerKind } from "./types";

export interface WorkerInfo {
  id: string;
  label: string;
  kind: WorkerKind;
  description: string;
}

export interface Health {
  ok: boolean;
  hasApiKey: boolean;
  /** Claude Code CLI signed in with a Claude.ai subscription */
  subscription?: { installed: boolean; loggedIn: boolean; authMethod?: string; error?: string };
  /** The Odds API key configured (multi-book prices). False = ESPN odds fallback. */
  hasOddsApiKey?: boolean;
}

export interface JobSummary {
  id: string;
  team: string;
  sport: Sport | string;
  status: JobStatus;
  createdAt: string;
  /** "bets" = Bet Lab run (server may omit; fall back to the "Bet Lab" label prefix). */
  kind?: "team" | "bets";
}

export function isBetSummary(j: JobSummary): boolean {
  return j.kind === "bets" || /^bet lab\b/i.test(j.team ?? "");
}

/** Dev-only mock mode: append ?mock=1 to the URL. */
export const MOCK_MODE: boolean =
  import.meta.env.DEV && typeof window !== "undefined" && new URLSearchParams(window.location.search).has("mock");

async function mockModule() {
  return import("./mock");
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.text();
      try {
        const parsed = JSON.parse(body) as { error?: string; message?: string };
        detail = parsed.error ?? parsed.message ?? body;
      } catch {
        detail = body;
      }
    } catch {
      /* ignore */
    }
    throw new Error(`${res.status} ${res.statusText}${detail ? ` - ${detail.slice(0, 300)}` : ""}`);
  }
  return (await res.json()) as T;
}

export async function getHealth(): Promise<Health> {
  if (MOCK_MODE) return (await mockModule()).mockHealth();
  return json<Health>(await fetch("/api/health"));
}

export async function getWorkers(): Promise<WorkerInfo[]> {
  if (MOCK_MODE) return (await mockModule()).mockWorkers();
  const data = await json<WorkerInfo[]>(await fetch("/api/workers"));
  return Array.isArray(data) ? data : [];
}

export async function startHarvest(req: HarvestRequest): Promise<{ jobId: string }> {
  if (MOCK_MODE) return (await mockModule()).mockStartHarvest(req);
  return json<{ jobId: string }>(
    await fetch("/api/harvest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    }),
  );
}

export async function startBets(req: BetAnalysisRequest): Promise<{ jobId: string }> {
  if (MOCK_MODE) return (await mockModule()).mockStartBets(req);
  return json<{ jobId: string }>(
    await fetch("/api/bets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    }),
  );
}

export async function listJobs(): Promise<JobSummary[]> {
  if (MOCK_MODE) return (await mockModule()).mockListJobs();
  const data = await json<JobSummary[]>(await fetch("/api/jobs"));
  return Array.isArray(data) ? data : [];
}

export async function getJob(id: string): Promise<Job> {
  if (MOCK_MODE) return (await mockModule()).mockGetJob(id);
  return json<Job>(await fetch(`/api/jobs/${encodeURIComponent(id)}`));
}

export interface StreamHandlers {
  onEvent: (ev: WorkerEvent) => void;
  /** Connection state changes ("open" | "reconnecting" | "closed"). */
  onConnection?: (state: "open" | "reconnecting" | "closed") => void;
}

/**
 * Subscribe to a job's SSE stream. Returns an unsubscribe function.
 * The EventSource auto-reconnects; the server replays prior events on reconnect
 * (starting with a fresh `job` event), so consumers should reset on `job`.
 */
export function subscribeJobEvents(jobId: string, h: StreamHandlers): () => void {
  if (MOCK_MODE) {
    let cancel: (() => void) | null = null;
    let cancelled = false;
    void mockModule().then((m) => {
      if (!cancelled) cancel = m.mockSubscribe(jobId, h);
    });
    return () => {
      cancelled = true;
      cancel?.();
    };
  }

  const es = new EventSource(`/api/harvest/${encodeURIComponent(jobId)}/events`);
  let closed = false;
  es.onopen = () => h.onConnection?.("open");
  es.onmessage = (msg) => {
    let ev: WorkerEvent;
    try {
      ev = JSON.parse(msg.data) as WorkerEvent;
    } catch {
      return;
    }
    h.onEvent(ev);
    if (ev.type === "done") {
      closed = true;
      es.close();
      h.onConnection?.("closed");
    }
  };
  es.onerror = () => {
    if (closed) return;
    if (es.readyState === EventSource.CLOSED) {
      closed = true;
      h.onConnection?.("closed");
    } else {
      h.onConnection?.("reconnecting");
    }
  };
  return () => {
    closed = true;
    es.close();
  };
}
