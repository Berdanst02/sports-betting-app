// Merges every worker's output into one TeamDossier with a single structured-
// output call (no tools). generatedAt and sources are filled in code.

import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { HarvestRequest, SourceRef, TeamDossier, WorkerKind, WorkerResult } from "../types.js";
import { DEFAULT_EFFORT, DEFAULT_MODEL, FALLBACK_BETA, describeError, getClient } from "./client.js";
import { compactJson, dedupeSources, extractJsonBlock, truncate } from "./util.js";
import { runClaudeCode } from "./claudeCode.js";

export const synthesizerWorkerMeta: { id: string; label: string; kind: WorkerKind; description: string } = {
  id: "synthesizer",
  label: "Synthesizer",
  kind: "synthesizer",
  description: "Claude merges all collector and agent outputs into one deduplicated, conflict-annotated team dossier.",
};

// Mirrors TeamDossier minus generatedAt/sources. Only structured-output-safe
// constructs: objects, strings, arrays, enums, optional fields.
const PlayerSchema = z.object({
  name: z.string(),
  position: z.string().optional(),
  number: z.string().optional(),
  status: z.string().optional(),
  notes: z.string().optional(),
});
const InjurySchema = z.object({
  player: z.string(),
  position: z.string().optional(),
  injury: z.string().optional(),
  status: z.string(),
  expectedReturn: z.string().optional(),
  updated: z.string().optional(),
  source: z.string().optional(),
});
const GameSchema = z.object({
  date: z.string(),
  opponent: z.string(),
  homeAway: z.enum(["home", "away", "neutral"]).optional(),
  result: z.string().optional(),
  score: z.string().optional(),
  competition: z.string().optional(),
});
const NewsSchema = z.object({
  title: z.string(),
  url: z.string().optional(),
  source: z.string().optional(),
  published: z.string().optional(),
  summary: z.string().optional(),
  sentiment: z.enum(["positive", "negative", "neutral"]).optional(),
});
const LineSchema = z.object({
  game: z.string(),
  book: z.string().optional(),
  spread: z.string().optional(),
  moneyline: z.string().optional(),
  total: z.string().optional(),
  notes: z.string().optional(),
});
export const DossierSchema = z.object({
  team: z.string(),
  sport: z.string(),
  league: z.string().optional(),
  summary: z.string(),
  record: z.string().optional(),
  standing: z.string().optional(),
  coach: z.string().optional(),
  venue: z.string().optional(),
  keyStats: z.array(z.object({ label: z.string(), value: z.string(), context: z.string().optional() })),
  roster: z.array(PlayerSchema),
  injuries: z.array(InjurySchema),
  recentGames: z.array(GameSchema),
  upcomingGames: z.array(GameSchema),
  news: z.array(NewsSchema),
  betting: z.object({
    lines: z.array(LineSchema),
    trends: z.array(z.string()),
    marketNotes: z.string().optional(),
  }),
  keyInsights: z.array(z.string()),
  dataGaps: z.array(z.string()),
  conflicts: z.array(z.string()),
});

const SYSTEM_PROMPT = `You are the lead analyst of a sports team-intelligence swarm. Several automated collectors and Claude research agents have each gathered data about one team. Your job is to merge their outputs into a single, accurate team dossier.

Rules:
- Merge and de-duplicate: one entry per player, injury, game, news story, and betting line.
- When inputs disagree, prefer the most recent and most authoritative source (official league/team data and dated reports beat undated or secondary ones). Record each material disagreement in "conflicts" (what differed, which sources, which value you chose and why).
- Never invent facts. Only use information present in the inputs. Anything important that could not be confirmed (or that a failed worker should have provided) goes into "dataGaps".
- "summary" is a markdown executive summary (roughly 150-300 words): current state, form, health, the next game, and the market picture.
- "keyInsights" are 5-10 concise, specific, analysis-ready bullets (each grounded in the data, with numbers where possible).
- Dates as ISO (YYYY-MM-DD) when known. recentGames newest first; upcomingGames soonest first.
- roster: projected starters / key players (not necessarily the full roster). keyStats: the 8-15 most informative team stats, with league rank or context.
- Betting content is informational only: report lines, trends and market notes; do not recommend bets.`;

const TOTAL_BUDGET = 150_000;

function buildInput(req: HarvestRequest, results: WorkerResult[]): string {
  const usable = results.filter((r) => r.ok && r.kind !== "synthesizer");
  const failed = results.filter((r) => !r.ok).map((r) => `${r.workerId}: ${r.error ?? "failed"}`);
  const per = Math.floor((TOTAL_BUDGET - 4000) / Math.max(1, usable.length));
  const parts = usable.map((r) => {
    const hasReport = Boolean(r.report);
    const dataBudget = hasReport ? Math.floor(per * 0.55) : per;
    const reportBudget = per - dataBudget;
    return [
      `<worker id="${r.workerId}" kind="${r.kind}" finished="${r.finishedAt}">`,
      `<data>${compactJson(r.data, dataBudget)}</data>`,
      hasReport ? `<report>\n${truncate(r.report, reportBudget)}\n</report>` : "",
      `</worker>`,
    ]
      .filter(Boolean)
      .join("\n");
  });
  return [
    `Today's date: ${new Date().toISOString().slice(0, 10)}`,
    `Team: ${req.team}`,
    `Sport: ${req.sport}`,
    req.league ? `League: ${req.league}` : "",
    req.notes ? `Analyst notes: ${req.notes}` : "",
    failed.length ? `Workers that failed (their areas may be gaps):\n- ${failed.join("\n- ")}` : "",
    "",
    "Worker outputs:",
    ...parts,
    "",
    "Produce the merged team dossier.",
  ]
    .filter((l) => l !== "")
    .join("\n");
}

export async function synthesize(
  req: HarvestRequest,
  results: WorkerResult[],
  log: (msg: string) => void,
): Promise<TeamDossier> {
  const model = req.model || DEFAULT_MODEL;
  const effort = req.effort || DEFAULT_EFFORT;
  const usable = results.filter((r) => r.ok && r.kind !== "synthesizer");
  if (!usable.length) throw new Error("Synthesizer: no successful worker results to merge.");

  const input = buildInput(req, results);
  log(`🧩 merging ${usable.length} worker outputs (${Math.round(input.length / 1000)}k chars) with ${model}…`);

  if (req.provider === "subscription") {
    let r;
    try {
      r = await runClaudeCode({
        systemPrompt: SYSTEM_PROMPT,
        prompt: input,
        model,
        effort,
        tools: [],
        // The CLI's validator rejects the draft-2020-12 "$schema" key zod adds.
        jsonSchema: (({ $schema, ...rest }) => rest)(z.toJSONSchema(DossierSchema) as Record<string, unknown>),
        signal: new AbortController().signal,
        log,
      });
    } catch (e) {
      throw new Error(`Synthesizer failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    let raw: unknown = r.structured;
    if (raw == null) {
      const j = extractJsonBlock(r.text);
      raw = j.data ?? (() => { try { return JSON.parse(r.text); } catch { return null; } })();
    }
    const parsed = DossierSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`Synthesizer: dossier JSON did not match the schema (${parsed.error.issues[0]?.message}).`);
    log(`✅ dossier ready (${r.usage.inputTokens} in / ${r.usage.outputTokens} out tokens, via subscription)`);
    return finalize(req, results, parsed.data);
  }

  let msg;
  try {
    // Streamed so a long structured output doesn't hit HTTP / SDK non-streaming timeouts.
    const stream = getClient().beta.messages.stream({
      model,
      max_tokens: 32000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      output_config: { format: betaZodOutputFormat(DossierSchema), effort },
      messages: [{ role: "user", content: input }],
    });
    msg = await stream.finalMessage();
  } catch (e) {
    throw new Error(`Synthesizer failed: ${describeError(e)}`);
  }

  if (msg.stop_reason === "refusal") {
    throw new Error(
      `Synthesizer: model declined (refusal: ${msg.stop_details?.explanation || msg.stop_details?.category || "no details"}).`,
    );
  }
  if (msg.stop_reason === "max_tokens") {
    throw new Error("Synthesizer: output hit max_tokens before the dossier JSON was complete.");
  }
  const parsed = msg.parsed_output;
  if (!parsed) {
    throw new Error(`Synthesizer: structured output could not be parsed (stop_reason: ${msg.stop_reason}).`);
  }
  log(`✅ dossier ready (${msg.usage.input_tokens} in / ${msg.usage.output_tokens} out tokens)`);
  return finalize(req, results, parsed);
}

function finalize(req: HarvestRequest, results: WorkerResult[], parsed: z.infer<typeof DossierSchema>): TeamDossier {
  const sources: SourceRef[] = dedupeSources(results.flatMap((r) => r.sources ?? []));
  return {
    ...parsed,
    team: parsed.team || req.team,
    sport: parsed.sport || req.sport,
    league: parsed.league || req.league,
    generatedAt: new Date().toISOString(),
    sources,
  };
}

