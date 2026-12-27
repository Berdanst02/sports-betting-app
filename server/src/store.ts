// Job store: in-memory live state + event log (for SSE replay), persisted to
// server/data/<jobId>.json when a job finishes.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Job, WorkerEvent } from "./types";

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data");
fs.mkdirSync(DATA_DIR, { recursive: true });

type Listener = (e: WorkerEvent) => void;

interface LiveJob {
  job: Job;
  events: WorkerEvent[];
  listeners: Set<Listener>;
  abort: AbortController;
}

const live = new Map<string, LiveJob>();

export function createJob(job: Job): LiveJob {
  const lj: LiveJob = { job, events: [], listeners: new Set(), abort: new AbortController() };
  live.set(job.id, lj);
  return lj;
}

/** Finished jobs stay in memory this long (for SSE replay), then are served from disk. */
const LIVE_TTL_MS = 30 * 60_000;

export function emit(jobId: string, e: WorkerEvent) {
  const lj = live.get(jobId);
  if (!lj) return;
  lj.events.push(e);
  for (const l of lj.listeners) {
    try {
      l(e);
    } catch {
      /* a broken subscriber must not break the job */
    }
  }
  // Drop finished jobs from memory after a while (their JSON is on disk) so the live map doesn't grow forever.
  if (e.type === "done") setTimeout(() => live.get(jobId) === lj && live.delete(jobId), LIVE_TTL_MS).unref();
}

/** Subscribe to a job's events; replays history first. Returns unsubscribe or null if unknown. */
export function subscribe(jobId: string, l: Listener): (() => void) | null {
  const lj = live.get(jobId);
  if (!lj) return null;
  for (const e of lj.events) l(e);
  lj.listeners.add(l);
  return () => lj.listeners.delete(l);
}

export function getLive(jobId: string) {
  return live.get(jobId);
}

export function persist(job: Job) {
  try {
    fs.writeFileSync(path.join(DATA_DIR, `${job.id}.json`), JSON.stringify(job, null, 2));
  } catch (e) {
    // Never let a disk error escape into a job's error handler (it would become an unhandled rejection and crash the server).
    console.error(`Could not save job ${job.id}:`, e instanceof Error ? e.message : e);
  }
}

export function loadJob(id: string): Job | undefined {
  const lj = live.get(id);
  if (lj) return lj.job;
  if (!/^[\w-]+$/.test(id)) return undefined;
  const f = path.join(DATA_DIR, `${id}.json`);
  if (!fs.existsSync(f)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as Job;
  } catch {
    return undefined; // corrupt file
  }
}

export function listJobs() {
  const byId = new Map<string, Job>();
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (!f.endsWith(".json")) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), "utf8")) as Job;
      if (typeof j?.id === "string" && j.req && typeof j.createdAt === "string") byId.set(j.id, j); // skip non-job JSON
    } catch {
      /* skip corrupt */
    }
  }
  for (const { job } of live.values()) byId.set(job.id, job);
  return [...byId.values()]
    .map((j) => ({ id: j.id, kind: j.kind ?? "team", team: j.req.team, sport: j.req.sport, status: j.status, createdAt: j.createdAt }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
