// The swarm orchestrator.
//
//   Phase 1  web collectors (ESPN, TheSportsDB, Wikipedia, News RSS, Reddit, odds)
//            all fire in parallel — fast, free, structured.
//   Phase 2  Claude research agents (web_search + web_fetch) fire in parallel,
//            each a specialist, each handed the phase-1 digest so it verifies
//            and fills gaps instead of re-discovering known facts.
//   Phase 3  the synthesizer merges everything into one TeamDossier.
import { randomUUID } from "node:crypto";
import pLimit from "p-limit";
import { collectors } from "./collectors/index";
import { claudeAgents } from "./agents/index";
import { synthesize, synthesizerWorkerMeta } from "./agents/synthesizer";
import { createJob, emit, persist } from "./store";
import { subscriptionStatus } from "./agents/claudeCode";
import { budgetPlan } from "./budget";
import type { HarvestRequest, Job, TeamDossier, Worker, WorkerContext, WorkerResult } from "./types";

const CLAUDE_CONCURRENCY = Number(process.env.CLAUDE_CONCURRENCY ?? 6);
// Subscription mode runs fewer agents at once to stay inside plan usage limits.
const SUBSCRIPTION_CONCURRENCY = Number(process.env.SUBSCRIPTION_CONCURRENCY ?? 2);

export const allWorkers: Worker[] = [...collectors, ...claudeAgents];

export const hasApiKey = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

/** Can Claude workers run for this request? Returns a reason when not. */
function claudeAvailability(req: HarvestRequest): { ok: boolean; reason?: string } {
  if (req.provider === "subscription") {
    const st = subscriptionStatus();
    return st.loggedIn ? { ok: true } : { ok: false, reason: st.error ?? "Claude subscription not available" };
  }
  return hasApiKey() ? { ok: true } : { ok: false, reason: "No ANTHROPIC_API_KEY set" };
}

export function startHarvest(req: HarvestRequest): string {
  const id = `${new Date().toISOString().slice(0, 10)}-${slug(req.team)}-${randomUUID().slice(0, 6)}`;
  const job: Job = { id, req, status: "running", createdAt: new Date().toISOString(), results: [] };
  const lj = createJob(job);
  void run(job, lj.abort.signal).catch((e) => {
    job.status = "error";
    job.error = e instanceof Error ? e.message : String(e);
    emit(id, { type: "status", workerId: synthesizerWorkerMeta.id, status: "error", error: job.error });
    finish(job);
  });
  return id;
}

async function run(job: Job, signal: AbortSignal) {
  const { req } = job;
  const plan = budgetPlan(req.budget);
  // Searches per researcher come from the budget unless set explicitly.
  req.maxSearchesPerAgent ??= plan.searches;
  const selected = (w: Worker) => !req.workers?.length || req.workers.includes(w.id);
  // With no explicit worker list, the budget decides which Claude researchers run.
  const selectedAgent = (w: Worker) => (req.workers?.length ? req.workers.includes(w.id) : plan.teamAgents.includes(w.id));
  const avail = claudeAvailability(req);
  const keyOk = avail.ok;

  const phase1 = collectors.filter(selected);
  const phase2 = keyOk ? claudeAgents.filter(selectedAgent) : [];
  const skipped = keyOk ? [] : claudeAgents.filter(selectedAgent);

  emit(job.id, {
    type: "job",
    jobId: job.id,
    status: "running",
    workers: [...phase1, ...phase2, ...skipped, synthesizerWorkerMeta].map((w) => ({
      id: w.id,
      label: w.label,
      kind: w.kind,
      description: w.description,
    })),
  });
  for (const w of [...phase1, ...phase2]) emit(job.id, { type: "status", workerId: w.id, status: "queued" });
  for (const w of skipped) {
    emit(job.id, { type: "status", workerId: w.id, status: "skipped", error: avail.reason });
  }

  // Phase 1 — collectors, all at once.
  const collected = await Promise.all(phase1.map((w) => runWorker(job, w, { req, signal })));

  // Phase 2 — Claude specialists, in parallel (bounded), seeded with phase-1 data.
  const limit = pLimit(req.provider === "subscription" ? SUBSCRIPTION_CONCURRENCY : CLAUDE_CONCURRENCY);
  const priorResults = collected.filter((r) => r.ok);
  // If Claude usage runs out, stop starting researchers and finish with what we have.
  let limitMsg: string | null = null;
  await Promise.all(
    phase2.map((w) =>
      limit(async () => {
        if (limitMsg) {
          const why = "Skipped: Claude usage limit reached — using data already collected";
          emit(job.id, { type: "log", workerId: w.id, msg: `⏭️ ${why}`, at: new Date().toISOString() });
          emit(job.id, { type: "status", workerId: w.id, status: "skipped", error: why });
          return;
        }
        const r = await runWorker(job, w, { req, signal, priorResults });
        if (!r.ok && !limitMsg && /usage limit|rate.?limit/i.test(r.error ?? "")) {
          limitMsg = r.error ?? "Claude usage limit reached";
          emit(job.id, {
            type: "log",
            workerId: w.id,
            msg: "🛑 Usage limit reached — no more Claude work will start; finishing with the data already collected.",
            at: new Date().toISOString(),
          });
        }
      }),
    ),
  );

  // Phase 3 — synthesis (skipped if usage ran out).
  const synthId = synthesizerWorkerMeta.id;
  const usable = job.results.filter((r) => r.ok);
  if (keyOk && usable.length && !limitMsg) {
    emit(job.id, { type: "status", workerId: synthId, status: "running" });
    const log = (msg: string) => emit(job.id, { type: "log", workerId: synthId, msg, at: new Date().toISOString() });
    try {
      job.dossier = await synthesize(req, usable, log);
      emit(job.id, { type: "status", workerId: synthId, status: "done" });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`Synthesis failed: ${msg} — falling back to collector-only dossier`);
      emit(job.id, { type: "status", workerId: synthId, status: "error", error: msg });
      job.dossier = basicDossier(req, usable);
    }
  } else {
    emit(job.id, {
      type: "status",
      workerId: synthId,
      status: "skipped",
      error: limitMsg
        ? "Claude usage limit reached — built a dossier from data already collected"
        : keyOk
          ? "No successful worker results"
          : `${avail.reason} — built a collector-only dossier`,
    });
    job.dossier = basicDossier(req, usable);
  }
  if (limitMsg) {
    job.dossier.dataGaps.unshift(
      `⚠️ ${limitMsg} Built from partial data: free collectors plus the Claude researchers that finished before the limit (synthesis skipped).`,
    );
    // Keep finished researchers' reports so their work isn't lost.
    const notes = usable.filter((r) => r.kind === "claude-agent" && r.report).map((r) => `### ${r.workerId}\n${r.report}`);
    if (notes.length) job.dossier.summary += `\n\n---\n**Researcher notes (unsynthesized):**\n\n${notes.join("\n\n")}`;
  }
  emit(job.id, { type: "dossier", dossier: job.dossier });
  job.status = "done";
  finish(job);
}

async function runWorker(job: Job, w: Worker, base: Omit<WorkerContext, "log">): Promise<WorkerResult> {
  const startedAt = new Date().toISOString();
  emit(job.id, { type: "status", workerId: w.id, status: "running" });
  const log = (msg: string) => emit(job.id, { type: "log", workerId: w.id, msg, at: new Date().toISOString() });
  let result: WorkerResult;
  try {
    const out = await w.run({ ...base, log });
    result = { workerId: w.id, kind: w.kind, startedAt, finishedAt: new Date().toISOString(), ...out };
  } catch (e) {
    result = {
      workerId: w.id,
      kind: w.kind,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      startedAt,
      finishedAt: new Date().toISOString(),
      data: null,
      sources: [],
    };
  }
  job.results.push(result);
  emit(job.id, { type: "result", workerId: w.id, result });
  emit(job.id, { type: "status", workerId: w.id, status: result.ok ? "done" : "error", error: result.error });
  return result;
}

function finish(job: Job) {
  job.finishedAt = new Date().toISOString();
  persist(job);
  emit(job.id, { type: "done", status: job.status });
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "team";

/** Dossier assembled straight from collector data, used when Claude isn't available. */
function basicDossier(req: HarvestRequest, results: WorkerResult[]): TeamDossier {
  const get = (id: string) => results.find((r) => r.workerId === id)?.data as any;
  const espn = get("espn") ?? {};
  const news = get("googlenews");
  const odds = get("odds");
  const wiki = get("wikipedia");
  const arr = (x: unknown) => (Array.isArray(x) ? x : []);
  const newsItems = arr(news?.items ?? news).map((n: any) => ({
    title: n.title,
    url: n.url,
    source: n.source,
    published: n.published,
  }));
  return {
    team: espn.displayName ?? req.team,
    sport: req.sport,
    league: req.league,
    generatedAt: new Date().toISOString(),
    summary:
      wiki?.summary?.extract ??
      wiki?.extract ??
      `Collector-only dossier for ${req.team}. Connect Claude (subscription or API key) to enable research agents and synthesis.`,
    record: espn.record,
    standing: espn.standing,
    coach: espn.coach,
    venue: typeof espn.venue === "string" ? espn.venue : espn.venue?.name,
    keyStats: [],
    roster: arr(espn.roster),
    injuries: arr(espn.injuries),
    recentGames: arr(espn.recentGames),
    upcomingGames: arr(espn.upcomingGames),
    news: [...arr(espn.news), ...newsItems].slice(0, 40),
    betting: { lines: arr(odds?.lines), trends: [], marketNotes: odds?.notes },
    keyInsights: [],
    dataGaps: ["Claude synthesis did not run — fields are raw collector output."],
    conflicts: [],
    sources: dedupeSources(results.flatMap((r) => r.sources)),
  };
}

function dedupeSources(s: { url: string; title?: string }[]) {
  const seen = new Map<string, { url: string; title?: string }>();
  for (const x of s) if (x?.url && !seen.has(x.url)) seen.set(x.url, x);
  return [...seen.values()];
}
