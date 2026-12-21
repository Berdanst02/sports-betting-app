// Bet Lab pipeline (a swarm, like the team harvest):
//
//   1. odds        fetch every game's prices across books (The Odds API / ESPN)
//   2. engine      de-vig, consensus fair probabilities, EV, Kelly, parlays (pure math)
//   3. ai-game-N   Claude analysts in parallel, one per top game: web-research
//                  injuries / lineups / news and give each pick a verdict
//   4. strategist  Claude writes the final card from the math + verdicts
//
// Claude never changes the numbers — it only annotates and explains them.
import { randomUUID } from "node:crypto";
import pLimit from "p-limit";
import { askClaude, claudeReady } from "../agents/llm";
import { isUsageLimitError } from "../agents/claudeCode";
import { extractJsonBlock, truncate } from "../agents/util";
import { createJob, emit, persist } from "../store";
import type { Job, WorkerKind, WorkerResult } from "../types";
import { buildCard } from "./engine";
import { budgetPlan } from "../budget";
import { chromeExtensionInstalled } from "./sources/chromeCheck";
import { fetchOdds } from "./sources/index";
import { chromeTasks, mergeChromeResults, runChromeTask, type ChromeTaskResult } from "./sources/chrome";
import type { BetAnalysisRequest, BetCandidate, BetCard } from "./types";

const fmtPct = (x: number) => `${(x * 100).toFixed(1)}%`;
const fmtOdds = (a: number) => (a > 0 ? `+${a}` : `${a}`);

export function startBetAnalysis(req: BetAnalysisRequest): string {
  const id = `${new Date().toISOString().slice(0, 10)}-betlab-${randomUUID().slice(0, 6)}`;
  const job: Job = {
    id,
    kind: "bets",
    req: { team: `Bet Lab: ${req.leagues.map((l) => l.toUpperCase()).join(", ")}`, sport: "other" },
    betRequest: req,
    status: "running",
    createdAt: new Date().toISOString(),
    results: [],
  };
  createJob(job);
  void run(job, req).catch((e) => {
    job.status = "error";
    job.error = e instanceof Error ? e.message : String(e);
    finish(job);
  });
  return id;
}

async function run(job: Job, req: BetAnalysisRequest) {
  const signal = new AbortController().signal;
  const claude = req.useClaude ? claudeReady(req.provider) : { ok: false, reason: "Claude analysts turned off" };
  const plan = budgetPlan(req.budget);
  const nGames = Math.max(0, req.maxGamesForClaude ?? plan.betGames);
  const useChrome = req.oddsSource === "chrome";
  const browserTasks = useChrome ? chromeTasks(req.leagues).filter((t) => t.kind === "compare" || plan.chromeFanduelDirect) : [];
  const steps: { id: string; label: string; kind: WorkerKind; description: string }[] = [
    { id: "odds", label: useChrome ? "ESPN base feed" : "Odds feed", kind: "collector", description: useChrome ? "Game list + DraftKings prices from ESPN (browser agents add FanDuel and more books)" : "Prices for every game across sportsbooks" },
    ...browserTasks.map((t) => ({
      id: t.id,
      label: t.label,
      kind: "claude-agent" as WorkerKind,
      description: t.kind === "fanduel" ? "Claude in Chrome reads FanDuel odds in your browser (read-only)" : "Claude in Chrome reads a multi-book odds comparison page (read-only)",
    })),
    { id: "engine", label: "Quant engine", kind: "collector", description: "De-vig, consensus fair probability, EV, Kelly, parlays" },
    ...Array.from({ length: claude.ok ? nGames : 0 }, (_, i) => ({
      id: `ai-game-${i + 1}`,
      label: `Game analyst ${i + 1}`,
      kind: "claude-agent" as WorkerKind,
      description: "Checks injuries, lineups and news for one game's picks",
    })),
    { id: "strategist", label: "Strategist", kind: "synthesizer", description: "Writes the final card from the math and analyst verdicts" },
  ];
  emit(job.id, { type: "job", jobId: job.id, status: "running", workers: steps });
  for (const s of steps) emit(job.id, { type: "status", workerId: s.id, status: "queued" });
  const logger = (wid: string) => (msg: string) => emit(job.id, { type: "log", workerId: wid, msg, at: new Date().toISOString() });

  // 1. Odds (+ browser agents in parallel when oddsSource = "chrome")
  if (useChrome) {
    const sub = claudeReady("subscription");
    if (!sub.ok) throw new Error(`Chrome browser agents need Claude Code signed in with your subscription: ${sub.reason}`);
  }
  const chromeLimit = pLimit(Number(process.env.CHROME_CONCURRENCY ?? 3));
  const browserResults: ChromeTaskResult[] = [];
  let chromeDown: string | null = null;
  const runBrowserTask = async (t: (typeof browserTasks)[number]) => {
    if (limitGate(job, t.id)) return undefined;
    return step(job, t.id, "claude-agent", async () => {
      const r = await runChromeTask(t, { model: req.model, effort: req.effort === "low" || !req.effort ? "low" : req.effort, hoursAhead: req.hoursAhead, signal, log: logger(t.id) });
      const books = new Set(r.games.flatMap((g) => g.books.map((b) => b.book)));
      logger(t.id)(`${r.status === "ok" ? "✅" : "⚠️"} ${r.status}: ${r.games.length} games, books: ${[...books].join(", ") || "none"}${r.message ? ` — ${r.message}` : ""}`);
      if (r.status !== "ok" && !r.games.length) throw new Error(r.message || `browser agent returned ${r.status}`);
      browserResults.push(r);
      return { data: r, sources: r.pageUrl ? [{ url: r.pageUrl }] : [], usage: r.usage, value: r };
    });
  };
  const skipBrowser = (tasks: typeof browserTasks, why: string) => {
    for (const t of tasks) {
      emit(job.id, { type: "log", workerId: t.id, msg: `⏭️ ${why}`, at: new Date().toISOString() });
      emit(job.id, { type: "status", workerId: t.id, status: "skipped", error: why });
    }
  };
  const runAllBrowser = async () => {
    if (!browserTasks.length) return;
    // Free check first: no extension on disk => don't spend a single token.
    const ext = chromeExtensionInstalled();
    if (!ext.installed) {
      chromeDown =
        "Claude extension not found in Chrome — install it from claude.ai/chrome, sign in with the same Claude account, then fully restart Chrome. (Skipped: 0 tokens used.)";
      return skipBrowser(browserTasks, chromeDown);
    }
    // Canary: one agent first; only fan out if Chrome actually connects.
    const [first, ...rest] = browserTasks;
    await runBrowserTask(first);
    const firstErr = job.results.find((r) => r.workerId === first.id)?.error ?? "";
    if (/not connected/i.test(firstErr)) {
      chromeDown = firstErr;
      return skipBrowser(rest, "Chrome not connected (canary agent failed) — skipped to save tokens");
    }
    await Promise.all(rest.map((t) => chromeLimit(() => runBrowserTask(t))));
  };
  const [baseSnap] = await Promise.all([
    step(job, "odds", "collector", async () => {
      const snap = await fetchOdds(useChrome ? { ...req, oddsSource: "espn" } : req, logger("odds"), signal);
      logger("odds")(`📊 ${snap.games.length} games from ${snap.source}${snap.quota?.remaining != null ? ` (${snap.quota.remaining} API credits left)` : ""}`);
      for (const w of snap.warnings.slice(0, 8)) logger("odds")(`⚠️ ${w}`);
      return { data: { source: snap.source, games: snap.games.length, quota: snap.quota, warnings: snap.warnings }, value: snap };
    }),
    runAllBrowser(),
  ]);
  if (chromeDown) logger("odds")(`⚠️ ${chromeDown}`);
  let snapshot = baseSnap;
  if (useChrome) {
    const warnings = [...(baseSnap?.warnings ?? []).filter((w) => !/ODDS_API_KEY|single book/i.test(w))];
    const failed = browserTasks.length - browserResults.length;
    if (failed) warnings.push(`${failed}/${browserTasks.length} browser agent(s) failed — see their cards.`);
    if (!browserResults.length) warnings.push("No browser agent succeeded; prices are ESPN-only (DraftKings).");
    snapshot = {
      fetchedAt: new Date().toISOString(),
      source: "chrome",
      games: mergeChromeResults(baseSnap?.games ?? [], browserResults, warnings),
      warnings,
    };
  }
  if (!snapshot || !snapshot.games.length) throw new Error("Could not load odds for any league.");

  // 2. Engine
  const card = await step(job, "engine", "collector", async () => {
    const c = buildCard(snapshot, req);
    logger("engine")(
      `🧮 ${c.allCandidates.length} priced selections · ${c.valueBets.length} +EV · ${c.parlays.bestValue.length} value parlays · books: ${c.booksSeen.join(", ") || "n/a"}`,
    );
    return { data: { valueBets: c.valueBets.length, candidates: c.allCandidates.length }, value: c };
  });
  if (!card) throw new Error("Quant engine failed.");

  // 3. Per-game Claude analysts
  if (claude.ok && nGames > 0) {
    const games = pickGames(card, nGames);
    const limit = pLimit(req.provider === "subscription" ? Number(process.env.SUBSCRIPTION_CONCURRENCY ?? 2) : 6);
    const summaries: string[] = [];
    await Promise.all(
      Array.from({ length: nGames }, (_, i) => {
        const wid = `ai-game-${i + 1}`;
        const g = games[i];
        if (!g) {
          emit(job.id, { type: "status", workerId: wid, status: "skipped", error: "No more games with picks" });
          return Promise.resolve();
        }
        return limit(async () =>
          limitGate(job, wid) ? undefined : step(job, wid, "claude-agent", async () => {
            const out = await analyzeGame(req, g.picks, logger(wid), signal, plan.searches);
            applyVerdicts(card, out.verdicts);
            if (out.summary) summaries.push(`### ${g.picks[0].game}\n${out.summary}`);
            return { data: { game: g.picks[0].game, verdicts: out.verdicts }, report: out.report, sources: out.sources, usage: out.usage, value: true };
          }),
        );
      }),
    );
    flagParlays(card);
    // Keep EV order, but push picks an analyst flagged "avoid" to the bottom.
    const avoidLast = (a: BetCandidate, b: BetCandidate) => Number(a.ai?.verdict === "avoid") - Number(b.ai?.verdict === "avoid");
    card.valueBets.sort(avoidLast);
    card.mostLikely.sort(avoidLast);

    // 4. Strategist
    if (!limitGate(job, "strategist")) await step(job, "strategist", "synthesizer", async () => {
      const r = await askClaude({
        provider: req.provider,
        model: req.model,
        effort: req.effort,
        system: STRATEGIST_SYSTEM,
        prompt: strategistPrompt(card, summaries),
        signal,
        log: logger("strategist"),
      });
      card.strategistReport = r.text;
      return { data: null, report: r.text, usage: r.usage, value: true };
    });
  } else {
    for (const s of steps.filter((s) => s.kind !== "collector")) {
      emit(job.id, { type: "status", workerId: s.id, status: "skipped", error: claude.reason });
    }
    if (req.useClaude) card.warnings.push(`Claude analysts skipped: ${claude.reason}`);
  }

  const limitMsg = usageLimited.get(job.id);
  if (limitMsg) {
    const got = browserResults.length ? ` ${browserResults.length}/${browserTasks.length} browser agents finished before the limit.` : "";
    card.warnings.unshift(`⚠️ ${limitMsg} Calculated from partial data: the math used every price collected so far; remaining Claude steps were skipped.${got}`);
    usageLimited.delete(job.id);
  }
  job.betCard = card;
  emit(job.id, { type: "betcard", card });
  job.status = "done";
  finish(job);
}

/** Jobs whose Claude usage ran out mid-run (job id -> message). */
const usageLimited = new Map<string, string>();

/** If usage ran out, mark this Claude step skipped and return true (caller should not start it). */
function limitGate(job: Job, wid: string): boolean {
  const msg = usageLimited.get(job.id);
  if (!msg) return false;
  const why = "Skipped: Claude usage limit reached — using data already collected";
  emit(job.id, { type: "log", workerId: wid, msg: `⏭️ ${why}`, at: new Date().toISOString() });
  emit(job.id, { type: "status", workerId: wid, status: "skipped", error: why });
  return true;
}

/** Run one step, emit status/result events, return its value (or undefined on failure). */
async function step<T>(
  job: Job,
  wid: string,
  kind: WorkerKind,
  fn: () => Promise<{ data: unknown; value: T; report?: string; sources?: WorkerResult["sources"]; usage?: WorkerResult["usage"] }>,
): Promise<T | undefined> {
  const startedAt = new Date().toISOString();
  emit(job.id, { type: "status", workerId: wid, status: "running" });
  let result: WorkerResult;
  let value: T | undefined;
  try {
    const out = await fn();
    value = out.value;
    result = { workerId: wid, kind, ok: true, startedAt, finishedAt: new Date().toISOString(), data: out.data, report: out.report, sources: out.sources ?? [], usage: out.usage };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (isUsageLimitError(e) && !usageLimited.has(job.id)) {
      usageLimited.set(job.id, error);
      emit(job.id, { type: "log", workerId: wid, msg: "🛑 Usage limit reached — no more Claude work will start; finishing with the data already collected.", at: new Date().toISOString() });
    }
    emit(job.id, { type: "log", workerId: wid, msg: `❌ ${error}`, at: new Date().toISOString() });
    result = { workerId: wid, kind, ok: false, error, startedAt, finishedAt: new Date().toISOString(), data: null, sources: [] };
  }
  job.results.push(result);
  emit(job.id, { type: "result", workerId: wid, result });
  emit(job.id, { type: "status", workerId: wid, status: result.ok ? "done" : "error", error: result.error });
  return value;
}

function finish(job: Job) {
  usageLimited.delete(job.id);
  job.finishedAt = new Date().toISOString();
  persist(job);
  emit(job.id, { type: "done", status: job.status });
}

/** Games to send to analysts: those with +EV picks first, then parlay legs, then most-likely picks. */
function pickGames(card: BetCard, n: number): { gameId: string; picks: BetCandidate[] }[] {
  const order: string[] = [];
  const add = (c: BetCandidate) => !order.includes(c.gameId) && order.push(c.gameId);
  card.valueBets.forEach(add);
  card.parlays.bestValue.forEach((p) => p.legs.forEach(add));
  card.parlays.safest.forEach((p) => p.legs.forEach(add));
  card.mostLikely.forEach(add);
  return order.slice(0, n).map((gameId) => {
    const ids = new Set<string>();
    const picks: BetCandidate[] = [];
    const push = (c: BetCandidate) => c.gameId === gameId && !ids.has(c.id) && (ids.add(c.id), picks.push(c));
    card.valueBets.forEach(push);
    card.parlays.bestValue.forEach((p) => p.legs.forEach(push));
    card.parlays.safest.forEach((p) => p.legs.forEach(push));
    card.mostLikely.forEach(push);
    return { gameId, picks: picks.slice(0, 8) };
  });
}

const ANALYST_SYSTEM = `You are a sharp sports-betting analyst. A quantitative engine has already priced some bets for one game using de-vigged multi-book consensus probabilities. Your job is NOT to redo the math: it is to check, with web research, whether current news changes the picture.

Check, for this specific game and date: injury reports and game-time decisions, confirmed/projected lineups or starting pitchers/goalies/QBs, suspensions, rest/back-to-backs/travel, weather for outdoor games, and any notable line movement explained in the news.

Then give each pick a verdict:
- "confirm": nothing found that undermines it
- "caution": relevant uncertainty (e.g. a key player questionable)
- "avoid": news strongly suggests the market price is right and the "edge" is stale or wrong (e.g. star ruled out after the line moved at other books)

Be concrete and cite outlet + date. Never invent injuries or news. Do not give financial guarantees.
End with exactly one fenced \`\`\`json block: {"summary": "2-4 sentence game outlook", "verdicts": [{"id": "<pick id>", "verdict": "confirm|caution|avoid", "reason": "short reason"}]}`;

async function analyzeGame(req: BetAnalysisRequest, picks: BetCandidate[], log: (m: string) => void, signal: AbortSignal, maxSearches: number) {
  const g = picks[0];
  const lines = picks.map(
    (p) =>
      `- id: ${p.id}\n  ${p.market} · ${p.selection}${p.point != null ? ` ${p.point > 0 && p.market === "spreads" ? "+" : ""}${p.point}` : ""} @ ${fmtOdds(p.americanOdds)} (${p.book}) · fair ${fmtPct(p.fairProb)} vs implied ${fmtPct(p.impliedProb)} · EV ${fmtPct(p.ev)} · ${p.fairProbMethod}`,
  );
  log(`🏟️ ${g.game} — checking ${picks.length} picks`);
  const r = await askClaude({
    provider: req.provider,
    model: req.model,
    effort: req.effort,
    system: ANALYST_SYSTEM,
    prompt: `Today's date: ${new Date().toISOString().slice(0, 10)}\nGame: ${g.game} (${g.league.toUpperCase()}), starts ${g.commence}\n\nPicks to check:\n${lines.join("\n")}`,
    web: true,
    maxSearches,
    signal,
    log,
  });
  const { data, rest } = extractJsonBlock(r.text);
  const d = (data ?? {}) as { summary?: string; verdicts?: { id: string; verdict: string; reason: string }[] };
  const verdicts = (d.verdicts ?? []).filter((v) => ["confirm", "caution", "avoid"].includes(v.verdict)) as {
    id: string;
    verdict: "confirm" | "caution" | "avoid";
    reason: string;
  }[];
  log(`✅ ${verdicts.map((v) => v.verdict).join(", ") || "no verdicts parsed"}`);
  return { summary: d.summary ?? "", verdicts, report: rest, sources: r.sources, usage: r.usage };
}

function applyVerdicts(card: BetCard, verdicts: { id: string; verdict: "confirm" | "caution" | "avoid"; reason: string }[]) {
  const byId = new Map(verdicts.map((v) => [v.id, { verdict: v.verdict, reason: v.reason }]));
  const all = [
    ...card.allCandidates,
    ...card.valueBets,
    ...card.mostLikely,
    ...card.parlays.bestValue.flatMap((p) => p.legs),
    ...card.parlays.safest.flatMap((p) => p.legs),
  ];
  for (const c of all) {
    const v = byId.get(c.id);
    if (v) c.ai = v;
  }
}

function flagParlays(card: BetCard) {
  for (const p of [...card.parlays.bestValue, ...card.parlays.safest]) {
    const bad = p.legs.filter((l) => l.ai?.verdict === "avoid");
    if (bad.length) p.notes.unshift(`⚠️ Contains ${bad.length} leg(s) a Claude analyst flagged "avoid": ${bad.map((b) => b.selection).join(", ")}`);
  }
  // Parlays with an "avoid" leg go to the bottom of each list (fewest flagged legs first, original order kept otherwise).
  const flagged = (p: { legs: BetCandidate[] }) => p.legs.filter((l) => l.ai?.verdict === "avoid").length;
  card.parlays.bestValue.sort((a, b) => flagged(a) - flagged(b));
  card.parlays.safest.sort((a, b) => flagged(a) - flagged(b));
}

const STRATEGIST_SYSTEM = `You are the head strategist of a sports-betting analytics desk. You receive the output of a quantitative engine (de-vigged consensus probabilities, expected value, fractional-Kelly stakes, parlays) plus game analysts' news verdicts. Write the final betting card for the user in markdown.

Rules:
- Never change, invent or re-estimate the numbers; quote them as given.
- Lead with the best singles (highest EV that analysts did not flag "avoid"), then the best value parlay and the safest parlay, then "Avoid / pass" items, then bankroll guidance (stakes are fractional Kelly; never exceed them).
- Explain briefly WHY each pick has value (price vs fair probability, line shopping, analyst context).
- If there are no +EV bets, say so plainly: passing is the correct play.
- Be honest about uncertainty: these are probabilities, not locks. Parlays multiply risk.
- Keep it under ~450 words. End with: "For information only — no method guarantees profit. Bet responsibly (1-800-GAMBLER)."`;

function strategistPrompt(card: BetCard, summaries: string[]): string {
  const row = (c: BetCandidate) =>
    `${c.game} | ${c.market} ${c.selection}${c.point != null ? ` ${c.point}` : ""} @ ${fmtOdds(c.americanOdds)} ${c.book} | fair ${fmtPct(c.fairProb)} | EV ${fmtPct(c.ev)} | stake $${c.stake.toFixed(2)} | ${c.confidence}${c.ai ? ` | analyst: ${c.ai.verdict} — ${c.ai.reason}` : ""}`;
  const parlay = (p: BetCard["parlays"]["bestValue"][number]) =>
    `${p.legs.map((l) => `${l.selection}${l.point != null ? ` ${l.point}` : ""}`).join(" + ")} @ ${fmtOdds(p.americanOdds)} | hit ${fmtPct(p.prob)} | EV ${fmtPct(p.ev)} | stake $${p.stake.toFixed(2)}${p.notes.length ? ` | ${p.notes.join("; ")}` : ""}`;
  return truncate(
    [
      `Date: ${new Date().toISOString().slice(0, 10)} · target book: ${card.request.targetBook} · bankroll $${card.request.bankroll} · Kelly ×${card.request.kellyMultiplier}`,
      `Odds source: ${card.source} · games analysed: ${card.gamesAnalyzed} · books: ${card.booksSeen.join(", ")}`,
      "",
      "## +EV singles (best first)",
      ...(card.valueBets.slice(0, 12).map(row) || []),
      card.valueBets.length ? "" : "(none)",
      "## Most likely outcomes",
      ...card.mostLikely.slice(0, 6).map(row),
      "## Best value parlays",
      ...card.parlays.bestValue.slice(0, 3).map(parlay),
      "## Safest parlays",
      ...card.parlays.safest.slice(0, 3).map(parlay),
      "## Analyst game notes",
      ...(summaries.length ? summaries : ["(none)"]),
      "## Engine warnings",
      ...card.warnings.slice(0, 8),
    ].join("\n"),
    40000,
  );
}
