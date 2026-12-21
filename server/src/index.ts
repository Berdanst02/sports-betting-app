import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { allWorkers, hasApiKey, startHarvest } from "./orchestrator";
import { synthesizerWorkerMeta } from "./agents/synthesizer";
import { subscriptionStatus } from "./agents/claudeCode";
import { startBetAnalysis } from "./betting/orchestrator";
import { listJobs, loadJob, subscribe } from "./store";

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const HarvestSchema = z.object({
  team: z.string().trim().min(2).max(100),
  sport: z.enum(["football", "basketball", "baseball", "hockey", "soccer", "other"]),
  league: z.string().trim().max(40).optional(),
  notes: z.string().max(2000).optional(),
  workers: z.array(z.string()).optional(),
  provider: z.enum(["api", "subscription"]).optional(),
  budget: z.enum(["low", "medium", "high"]).optional(),
  model: z.string().max(60).optional(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  maxSearchesPerAgent: z.number().int().min(1).max(30).optional(),
});

app.get("/api/health", (_req, res) => res.json({ ok: true, hasApiKey: hasApiKey(), subscription: subscriptionStatus(), hasOddsApiKey: Boolean(process.env.ODDS_API_KEY) }));

app.get("/api/workers", (_req, res) =>
  res.json([...allWorkers, synthesizerWorkerMeta].map(({ id, label, kind, description }) => ({ id, label, kind, description }))),
);

app.post("/api/harvest", (req, res) => {
  const parsed = HarvestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join("; ") });
  const body = { ...parsed.data, league: parsed.data.league || undefined };
  res.json({ jobId: startHarvest(body) });
});

const LEAGUES = ["nfl", "ncaaf", "nba", "ncaab", "wnba", "mlb", "nhl", "epl", "laliga", "bundesliga", "seriea", "ligue1", "mls", "ucl"] as const;
const BetSchema = z.object({
  leagues: z.array(z.enum(LEAGUES)).min(1).max(14),
  targetBook: z.string().trim().min(2).max(40).default("fanduel"),
  bankroll: z.number().positive().max(1e9).default(1000),
  kellyMultiplier: z.number().min(0.01).max(1).default(0.25),
  minEv: z.number().min(-1).max(1).default(0.01),
  minPayout: z.number().min(0).max(100).default(0),
  maxParlayLegs: z.number().int().min(2).max(6).default(3),
  hoursAhead: z.number().int().min(1).max(24 * 14).default(72),
  markets: z.array(z.enum(["h2h", "spreads", "totals"])).min(1).default(["h2h", "spreads", "totals"]),
  oddsSource: z.enum(["auto", "odds-api", "chrome", "espn", "web"]).optional(),
  budget: z.enum(["low", "medium", "high"]).optional(),
  useClaude: z.boolean().default(true),
  provider: z.enum(["api", "subscription"]).optional(),
  model: z.string().max(60).optional(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  maxGamesForClaude: z.number().int().min(0).max(20).optional(),
});

app.post("/api/bets", (req, res) => {
  const parsed = BetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  res.json({ jobId: startBetAnalysis(parsed.data) });
});

// Server-Sent Events: replays history then streams live.
app.get("/api/harvest/:id/events", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const unsub = subscribe(req.params.id, (e) => {
    send(e);
    if (e.type === "done") setTimeout(() => res.end(), 50);
  });
  if (!unsub) {
    // Not live (e.g. server restarted) — replay from disk if finished.
    const job = loadJob(req.params.id);
    if (!job) {
      res.status(404);
      return res.end();
    }
    const meta = new Map(allWorkers.map((w) => [w.id, w]));
    send({
      type: "job",
      jobId: job.id,
      status: job.status,
      workers: [...job.results.map((r) => meta.get(r.workerId) ?? { id: r.workerId, label: r.workerId, kind: r.kind, description: "" }), synthesizerWorkerMeta]
        .map(({ id, label, kind, description }) => ({ id, label, kind, description })),
    });
    for (const r of job.results) {
      send({ type: "result", workerId: r.workerId, result: r });
      send({ type: "status", workerId: r.workerId, status: r.ok ? "done" : "error", error: r.error });
    }
    if (job.dossier) send({ type: "dossier", dossier: job.dossier });
    if (job.betCard) send({ type: "betcard", card: job.betCard });
    send({ type: "done", status: job.status });
    return res.end();
  }
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    clearInterval(ping);
    unsub();
  });
});

app.get("/api/jobs", (_req, res) => res.json(listJobs()));
app.get("/api/jobs/:id", (req, res) => {
  const job = loadJob(req.params.id);
  return job ? res.json(job) : res.status(404).json({ error: "not found" });
});

// In production, serve the built React app from client/dist.
const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist");
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(clientDist, "index.html")));
}

const port = Number(process.env.PORT ?? 8787);
app.listen(port, () => {
  console.log(`Team Intel Swarm API on http://localhost:${port}`);
  console.log(`  workers: ${allWorkers.map((w) => w.id).join(", ")}, ${synthesizerWorkerMeta.id}`);
  if (!hasApiKey()) console.log("  ⚠ ANTHROPIC_API_KEY not set — Claude agents disabled (add it to server/.env)");
});
