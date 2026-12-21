import { useCallback, useEffect, useReducer, useRef } from "react";
import { subscribeJobEvents, type WorkerInfo } from "../api";
import type { BetCard } from "../betTypes";
import type { Job, JobStatus, TeamDossier, WorkerEvent, WorkerKind, WorkerResult, WorkerStatus } from "../types";

export const SYNTH_ID = "synthesizer";
const MAX_LOGS = 50;

export interface LogLine {
  msg: string;
  at: string;
}

export interface WorkerState {
  id: string;
  label: string;
  kind: WorkerKind;
  description: string;
  status: WorkerStatus;
  logs: LogLine[];
  startedAt?: number; // epoch ms
  finishedAt?: number;
  result?: WorkerResult;
  error?: string;
}

export type ConnectionState = "idle" | "connecting" | "open" | "reconnecting" | "closed";

export type JobMode = "team" | "bets";

export interface SwarmState {
  jobId: string | null;
  /** "team" = Team Intel harvest, "bets" = Bet Lab run */
  mode: JobMode;
  status: JobStatus | "idle";
  workers: WorkerState[];
  dossier?: TeamDossier;
  betCard?: BetCard;
  connection: ConnectionState;
  error?: string;
  /** true when the state was loaded from a finished job (no stream). */
  fromHistory: boolean;
}

const initial: SwarmState = { jobId: null, mode: "team", status: "idle", workers: [], connection: "idle", fromHistory: false };

type Action =
  | { type: "reset" }
  | { type: "attach"; jobId: string; mode: JobMode }
  | { type: "event"; ev: WorkerEvent }
  | { type: "connection"; state: ConnectionState }
  | { type: "loadJob"; job: Job; catalog: WorkerInfo[] }
  | { type: "error"; error: string };

function guessKind(id: string): WorkerKind {
  if (/synth|strategist/i.test(id)) return "synthesizer";
  if (/agent|claude|^ai-/i.test(id)) return "claude-agent";
  return "collector";
}

/** Friendly labels for Bet Lab step ids (used when the server didn't send one). */
const BET_LABELS: Record<string, string> = { odds: "Odds ingest", engine: "Quant engine", strategist: "Strategist" };

function prettyLabel(id: string): string {
  if (BET_LABELS[id]) return BET_LABELS[id];
  const ai = /^ai-game-(\d+)$/i.exec(id);
  if (ai) return `Claude analyst · game ${ai[1]}`;
  return id.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function makeWorker(id: string, info?: Partial<WorkerInfo>): WorkerState {
  return {
    id,
    label: info?.label || prettyLabel(id),
    kind: info?.kind || guessKind(id),
    description: info?.description || "",
    status: "queued",
    logs: [],
  };
}

function ensureSynth(workers: WorkerState[]): WorkerState[] {
  if (workers.some((w) => w.kind === "synthesizer" || w.id === SYNTH_ID)) return workers;
  return [
    ...workers,
    makeWorker(SYNTH_ID, {
      label: "Synthesizer",
      kind: "synthesizer",
      description: "Merges every worker's findings into the unified team dossier.",
    }),
  ];
}

/** Synthesizer always sorts last. */
function order(workers: WorkerState[]): WorkerState[] {
  const synth = workers.filter((w) => w.kind === "synthesizer");
  const rest = workers.filter((w) => w.kind !== "synthesizer");
  return [...rest, ...synth];
}

function updateWorker(state: SwarmState, id: string, fn: (w: WorkerState) => WorkerState): SwarmState {
  let found = false;
  const workers = state.workers.map((w) => {
    if (w.id !== id) return w;
    found = true;
    return fn(w);
  });
  if (!found) workers.push(fn(makeWorker(id)));
  return { ...state, workers: order(workers) };
}

function synthId(state: SwarmState): string {
  return state.workers.find((w) => w.kind === "synthesizer")?.id ?? SYNTH_ID;
}

function parseTime(iso?: string): number | undefined {
  if (!iso) return undefined;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? undefined : t;
}

function applyEvent(state: SwarmState, ev: WorkerEvent): SwarmState {
  switch (ev.type) {
    case "job": {
      // A job event (re)starts the replay: rebuild worker list from scratch.
      const listed = (Array.isArray(ev.workers) ? ev.workers : []).map((w) => makeWorker(w.id, w));
      // Bet Lab runs list their own steps (the strategist is optional); only team harvests get a synthesizer placeholder.
      const workers = state.mode === "bets" ? listed : ensureSynth(listed);
      return { ...state, jobId: ev.jobId || state.jobId, status: ev.status ?? "running", workers: order(workers), dossier: undefined, betCard: undefined, error: undefined };
    }
    case "status": {
      const now = Date.now();
      return updateWorker(state, ev.workerId, (w) => {
        const next: WorkerState = { ...w, status: ev.status };
        if (ev.status === "running" && !w.startedAt) next.startedAt = now;
        if (ev.status === "done" || ev.status === "error" || ev.status === "skipped") {
          next.finishedAt = w.finishedAt ?? now;
          if (!next.startedAt && ev.status !== "skipped") next.startedAt = now;
        }
        if (ev.error) next.error = ev.error;
        return next;
      });
    }
    case "log": {
      return updateWorker(state, ev.workerId, (w) => {
        const logs = [...w.logs, { msg: String(ev.msg ?? ""), at: ev.at }];
        return {
          ...w,
          logs: logs.length > MAX_LOGS ? logs.slice(logs.length - MAX_LOGS) : logs,
          // A log implies the worker started even if a status event was missed.
          status: w.status === "queued" ? "running" : w.status,
          startedAt: w.startedAt ?? Date.now(),
        };
      });
    }
    case "result": {
      const r = ev.result;
      return updateWorker(state, ev.workerId, (w) => ({
        ...w,
        result: r,
        kind: w.kind || r?.kind,
        status: r?.ok === false ? "error" : w.status === "running" || w.status === "queued" ? "done" : w.status,
        error: r?.error ?? w.error,
        startedAt: parseTime(r?.startedAt) ?? w.startedAt,
        finishedAt: parseTime(r?.finishedAt) ?? w.finishedAt ?? Date.now(),
      }));
    }
    case "dossier": {
      const id = synthId(state);
      const s = updateWorker(state, id, (w) =>
        w.status !== "queued" && w.status !== "running" ? w : { ...w, status: "done", finishedAt: w.finishedAt ?? Date.now(), startedAt: w.startedAt ?? Date.now() },
      );
      return { ...s, dossier: ev.dossier };
    }
    case "betcard":
      return { ...state, betCard: ev.card };
    case "done": {
      const now = Date.now();
      const workers = state.workers.map((w) => {
        if (w.status === "queued") return { ...w, status: "skipped" as WorkerStatus };
        if (w.status === "running") return { ...w, status: (ev.status === "error" ? "error" : "done") as WorkerStatus, finishedAt: now };
        return w;
      });
      return { ...state, workers, status: ev.status ?? "done" };
    }
    default:
      return state;
  }
}

function reducer(state: SwarmState, action: Action): SwarmState {
  switch (action.type) {
    case "reset":
      return initial;
    case "attach":
      return { ...initial, jobId: action.jobId, mode: action.mode, status: "running", connection: "connecting" };
    case "event":
      return applyEvent(state, action.ev);
    case "connection":
      return { ...state, connection: action.state };
    case "error":
      return { ...state, error: action.error };
    case "loadJob": {
      const { job, catalog } = action;
      const mode: JobMode = job.kind === "bets" ? "bets" : "team";
      const byId = new Map(catalog.map((c) => [c.id, c]));
      const results = Array.isArray(job.results) ? job.results : [];
      const requested = mode === "team" && Array.isArray(job.req?.workers) && job.req.workers.length ? job.req.workers : null;
      const ids = new Set<string>([...(requested ?? []), ...results.map((r) => r.workerId)]);
      let workers: WorkerState[] = [...ids].map((id) => {
        const r = results.find((x) => x.workerId === id);
        const w = makeWorker(id, byId.get(id) ?? (r ? { kind: r.kind } : undefined));
        if (!r) return { ...w, status: job.status === "running" ? "queued" : "skipped" };
        return {
          ...w,
          kind: r.kind || w.kind,
          status: r.ok ? "done" : "error",
          result: r,
          error: r.error,
          startedAt: parseTime(r.startedAt),
          finishedAt: parseTime(r.finishedAt),
        };
      });
      if (mode === "team") workers = ensureSynth(workers);
      if (job.dossier) {
        workers = workers.map((w) => (w.kind === "synthesizer" && (w.status === "queued" || w.status === "skipped") && job.status === "done" && !w.result ? { ...w, status: "done" } : w));
      }
      return {
        jobId: job.id,
        mode,
        status: job.status,
        workers: order(workers),
        dossier: job.dossier,
        betCard: job.betCard,
        connection: "closed",
        error: job.error,
        fromHistory: true,
      };
    }
  }
}

export function useHarvestStream() {
  const [state, dispatch] = useReducer(reducer, initial);
  const unsubRef = useRef<(() => void) | null>(null);

  const detach = useCallback(() => {
    unsubRef.current?.();
    unsubRef.current = null;
  }, []);

  const attach = useCallback(
    (jobId: string, mode: JobMode = "team") => {
      detach();
      dispatch({ type: "attach", jobId, mode });
      unsubRef.current = subscribeJobEvents(jobId, {
        onEvent: (ev) => dispatch({ type: "event", ev }),
        onConnection: (s) => dispatch({ type: "connection", state: s }),
      });
    },
    [detach],
  );

  const loadJob = useCallback(
    (job: Job, catalog: WorkerInfo[]) => {
      detach();
      dispatch({ type: "loadJob", job, catalog });
    },
    [detach],
  );

  const reset = useCallback(() => {
    detach();
    dispatch({ type: "reset" });
  }, [detach]);

  const setError = useCallback((error: string) => dispatch({ type: "error", error }), []);

  useEffect(() => detach, [detach]);

  return { state, attach, loadJob, reset, setError };
}
