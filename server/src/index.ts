import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { allWorkers, hasApiKey, startHarvest } from "./orchestrator";
import { synthesizerWorkerMeta } from "./agents/synthesizer";
import { subscriptionStatus } from "./agents/claudeCode";
import { startBetAnalysis } from "./betting/orchestrator";
import { listJobs, loadJob, subscribe } from "./store";

const app = express();

// This API spends the user's Claude subscription and drives their Chrome, so it is local-only:
// bind to loopback (override with HOST=...), accept only loopback Host headers (blocks DNS rebinding),
// and refuse cross-site browser requests (any web page could otherwise POST /api/bets).
const HOST = process.env.HOST?.trim();
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const isLocalOrigin = (o: string) => {
  try {
    return LOOPBACK.test(new URL(o).host);
  } catch {
    return false;
  }
};
app.use((req, res, next) => {
  if (!HOST && !LOOPBACK.test(req.headers.host ?? "")) return res.status(403).json({ error: "forbidden host" });
  const origin = req.headers.origin;
  if (origin && !isLocalOrigin(origin)) return res.status(403).json({ error: "cross-origin requests are not allowed" });
  next();
});
app.use(cors({ origin: (origin, cb) => cb(null, !origin || isLocalOrigin(origin)) }));
app.use(express.json({ limit: "1mb" }));

/** Model ids are passed to the Claude CLI as an argument: allow only id-like strings (no leading "-"). */
const ModelId = z.string().trim().max(60).regex(/^([A-Za-z0-9][\w.:\-\[\]@]*)?$/, "invalid model id");

const HarvestSchema = z.object({
  team: z.string().trim().min(2).max(100),
  sport: z.enum(["football", "basketball", "baseball", "hockey", "soccer", "other"]),
  league: z.string().trim().max(40).optional(),
  notes: z.string().max(2000).optional(),
  workers: z.array(z.string().max(60)).max(50).optional(),
  provider: z.enum(["api", "subscription"]).optional(),
  budget: z.enum(["low", "medium", "high"]).optional(),
  model: ModelId.optional(),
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
  // Deduped: a repeated league would create duplicate step ids (and duplicate Chrome agents).
  leagues: z.array(z.enum(LEAGUES)).min(1).max(14).transform((a) => [...new Set(a)]),
  targetBook: z.string().trim().min(2).max(40).default("fanduel"),
  // Books the user can bet at (line shopping); overrides targetBook when non-empty.
  targetBooks: z.array(z.string().regex(/^[a-z0-9_-]{1,40}$/)).max(40).optional(),
  onlyPositiveEv: z.boolean().optional(),
  bankroll: z.number().positive().max(1e9).default(1000),
  kellyMultiplier: z.number().min(0.01).max(1).default(0.25),
  minEv: z.number().min(-1).max(1).default(0.01),
  minPayout: z.number().min(0).max(100).default(0),
  minHitProb: z.number().min(0).max(0.99).default(0),
  maxParlayLegs: z.number().int().min(2).max(6).default(3),
  hoursAhead: z.number().int().min(1).max(24 * 14).default(72),
  markets: z.array(z.enum(["h2h", "spreads", "totals"])).min(1).default(["h2h", "spreads", "totals"]),
  oddsSource: z.enum(["auto", "odds-api", "chrome", "espn", "web", "web-chrome"]).optional(),
  budget: z.enum(["low", "medium", "high"]).optional(),
  useClaude: z.boolean().default(true),
  provider: z.enum(["api", "subscription"]).optional(),
  model: ModelId.optional(),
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
  // Unknown job: a real 404 (an empty 200 stream would make EventSource reconnect forever).
  const job = loadJob(req.params.id);
  if (!job) return res.status(404).json({ error: "not found" });
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const unsub = subscribe(req.params.id, (e) => {
    send(e);
    if (e.type === "done") setTimeout(() => res.end(), 50);
  });
  if (!unsub) {
    // Not live (e.g. server restarted) — replay from disk.
    // Older jobs didn't save their step list: harvest jobs reuse the worker registry; Bet Lab steps get readable names.
    const betLabel = (id: string) =>
      ({ odds: "Odds feed", engine: "Quant engine", strategist: "Strategist" })[id] ?? id.replace(/^ai-game-(\d+)$/, "Game analyst $1");
    const meta = new Map(job.kind === "bets" ? [] : allWorkers.map((w) => [w.id, w]));
    const workers =
      job.workers ??
      [
        ...job.results.map((r) => meta.get(r.workerId) ?? { id: r.workerId, label: job.kind === "bets" ? betLabel(r.workerId) : r.workerId, kind: r.kind, description: "" }),
        ...(job.kind === "bets" ? [] : [synthesizerWorkerMeta]),
      ].map(({ id, label, kind, description }) => ({ id, label, kind, description }));
    send({ type: "job", jobId: job.id, status: job.status, workers });
    for (const r of job.results) {
      send({ type: "result", workerId: r.workerId, result: r });
      send({ type: "status", workerId: r.workerId, status: r.ok ? "done" : "error", error: r.error });
    }
    // Steps that never produced a result were skipped (or never reached because the job errored).
    const ran = new Set(job.results.map((r) => r.workerId));
    for (const w of job.workers ?? []) if (!ran.has(w.id)) send({ type: "status", workerId: w.id, status: "skipped" });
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

// Malformed JSON etc.: JSON error, no HTML stack trace.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = (err as { status?: number })?.status ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? "internal error" : (err as Error)?.message ?? "bad request" });
});

const port = Number(process.env.PORT ?? 8787);
// Loopback only by default (IPv4 + IPv6 so "localhost" works either way); HOST=0.0.0.0 to expose on the LAN.
const hosts = HOST ? [HOST] : ["127.0.0.1", "::1"];
hosts.forEach((host, i) => {
  const server = http.createServer(app);
  server.on("error", (e: NodeJS.ErrnoException) => {
    if (i > 0 && (e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT")) return; // no IPv6 loopback on this machine
    throw e;
  });
  server.listen(port, host, () => {
    if (i > 0) return;
    console.log(`Team Intel Swarm API on http://localhost:${port}${HOST ? ` (listening on ${HOST})` : " (loopback only)"}`);
  console.log(`  workers: ${allWorkers.map((w) => w.id).join(", ")}, ${synthesizerWorkerMeta.id}`);
    if (!hasApiKey()) console.log("  ⚠ ANTHROPIC_API_KEY not set — Claude agents disabled (add it to server/.env)");
  });
});
