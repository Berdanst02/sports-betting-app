// Factory for Claude-powered research specialists. Each agent runs one
// streamed Messages call with the server-side web_search + web_fetch tools,
// resumes `pause_turn` continuations, and returns a markdown report plus a
// structured JSON payload parsed from a trailing ```json block.

import Anthropic from "@anthropic-ai/sdk";
import type { SourceRef, Worker, WorkerContext, WorkerResult } from "../types.js";
import { DEFAULT_EFFORT, DEFAULT_MODEL, FALLBACK_BETA, describeError, getClient, hasApiKey } from "./client.js";
import { dedupeSources, digestPriorResults, extractJsonBlock } from "./util.js";
import { runClaudeCode } from "./claudeCode.js";
import { BLOCKED_SITES, SITE_GUIDANCE } from "./sites/guidance.js";

type BetaContentBlock = Anthropic.Beta.BetaContentBlock;
type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaToolUnion = Anthropic.Beta.BetaToolUnion;

export interface ResearchAgentSpec {
  id: string;
  label: string;
  description: string;
  /** What this specialist should research (inserted into the user prompt). */
  focus: string;
  /** Description / example of the JSON shape expected at the end of the report. */
  outputHints: string;
}

const MAX_CONTINUATIONS = 5;
const MAX_TOKENS = 32000;
const MAX_SOURCES_PER_AGENT = 40;

// Static system prompt (no dates / per-request content) so it stays cacheable.
const SYSTEM_PROMPT = `You are an expert sports data researcher working inside a team-intelligence platform. You use web search and web fetch to gather current, verifiable facts about a sports team and report them precisely.

Research standards:
- Prefer authoritative, current sources: the official team site, the league's official site, ESPN, CBS Sports, The Athletic, Yahoo Sports, NBC Sports, Rotowire, Rotoworld, Pro-Football-Reference / Basketball-Reference / Baseball-Reference / Hockey-Reference / FBref, Covers.com, Action Network, VegasInsider, team beat reporters at established outlets. Treat fan blogs and aggregators as low confidence.
- The current date is given in the user message. Sports information goes stale fast: prioritise the most recent reports and state the date (or "as of" date) for every fact you report. If you can only find older information, say so explicitly.
- Verify important facts (injury status, records, lines) against a second source when practical. When sources disagree, report both values with their sources and dates and flag it as a conflict.
- Never invent numbers, names, dates, or lines. If something cannot be confirmed, say it is unconfirmed and leave it out of the JSON or mark it null.
- You are given data already harvested by automated collectors. Use it as a starting point: verify it, correct it if it is stale or wrong, and spend your searches on gaps rather than re-finding what is already known.
- Be efficient with searches: use targeted queries, and fetch a page only when the search snippet is not enough.

${SITE_GUIDANCE}

Output format:
1. A concise markdown research report with clear headings and bullet points. Cite the source (outlet + date) next to each important fact. Include a short "Conflicts & uncertainties" section if there are any.
2. End your response with exactly one fenced \`\`\`json code block containing the structured data in the requested shape. The JSON must be valid (double quotes, no comments, no trailing commas). Use null or omit fields you could not confirm. Nothing may follow the JSON block.`;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildUserPrompt(spec: ResearchAgentSpec, ctx: WorkerContext): string {
  const { req } = ctx;
  const digest = digestPriorResults(ctx.priorResults, 12000);
  const lines = [
    `Today's date: ${today()}`,
    "",
    "## Target",
    `- Team: ${req.team}`,
    `- Sport: ${req.sport}`,
    req.league ? `- League: ${req.league}` : "",
    req.notes ? `- Analyst notes: ${req.notes}` : "",
    "",
    `## Your assignment (${spec.label})`,
    spec.focus,
    "",
    "## Already-collected data (from automated collectors; may be incomplete or stale)",
    digest
      ? "Verify and fill gaps rather than re-finding these facts:\n\n" + digest
      : "(none available - research from scratch)",
    "",
    "## Required JSON output",
    "End your report with a single ```json block with this shape (fill what you can confirm; use null / omit otherwise):",
    spec.outputHints,
  ];
  return lines.filter((l) => l !== "").join("\n").replace(/\n## /g, "\n\n## ");
}

/**
 * After a mid-output refusal fallback, blocks before the final `fallback` block
 * that the fallback model can't accept must be omitted when echoing the turn back.
 */
function sanitizeForEcho(content: BetaContentBlock[]): BetaContentBlock[] {
  let lastFallback = -1;
  content.forEach((b, i) => {
    if (b.type === "fallback") lastFallback = i;
  });
  if (lastFallback < 0) return content;
  const resultIds = new Set<string>();
  for (const b of content) {
    if (b.type === "web_search_tool_result" || b.type === "web_fetch_tool_result") resultIds.add(b.tool_use_id);
  }
  return content.filter((b, i) => {
    if (i >= lastFallback) return true;
    if (b.type === "thinking" || b.type === "redacted_thinking" || b.type === "tool_use") return false;
    if (b.type === "server_tool_use" && !resultIds.has(b.id)) return false;
    return true;
  });
}

/** Join text blocks: adjacent text pieces (split by citations) are concatenated; tool calls between them add a paragraph break. */
function collectText(blocks: BetaContentBlock[]): string {
  let out = "";
  let prevWasText = false;
  for (const b of blocks) {
    if (b.type === "text") {
      if (!prevWasText && out) out += "\n\n";
      out += b.text;
      prevWasText = true;
    } else if (b.type !== "thinking" && b.type !== "redacted_thinking") {
      prevWasText = false;
    }
  }
  return out.trim();
}

/** Sources ranked: cited in text > fetched pages > search results. */
function collectSources(blocks: BetaContentBlock[]): SourceRef[] {
  const cited: SourceRef[] = [];
  const fetched: SourceRef[] = [];
  const searched: SourceRef[] = [];
  const now = new Date().toISOString();
  for (const b of blocks) {
    if (b.type === "text" && b.citations) {
      for (const c of b.citations) {
        if (c.type === "web_search_result_location") cited.push({ url: c.url, title: c.title ?? undefined, fetchedAt: now });
      }
    } else if (b.type === "web_fetch_tool_result") {
      if (b.content.type === "web_fetch_result") {
        fetched.push({
          url: b.content.url,
          title: b.content.content?.title ?? undefined,
          fetchedAt: b.content.retrieved_at ?? now,
        });
      }
    } else if (b.type === "web_search_tool_result") {
      if (Array.isArray(b.content)) {
        for (const r of b.content) searched.push({ url: r.url, title: r.title, fetchedAt: now });
      }
    }
  }
  return dedupeSources([...cited, ...fetched, ...searched], MAX_SOURCES_PER_AGENT);
}

function inputStr(input: unknown, key: string): string {
  if (input && typeof input === "object" && key in input) return String((input as Record<string, unknown>)[key]);
  return "";
}

type RunOutput = Omit<WorkerResult, "workerId" | "kind" | "startedAt" | "finishedAt">;

/** Same research task, run through Claude Code on the user's Claude.ai subscription. */
async function runViaSubscription(spec: ResearchAgentSpec, ctx: WorkerContext): Promise<RunOutput> {
  const { req, log, signal } = ctx;
  const model = req.model || DEFAULT_MODEL;
  const effort = req.effort || DEFAULT_EFFORT;
  const maxSearches = Math.max(1, req.maxSearchesPerAgent ?? 6);
  log(`🧠 ${spec.label}: researching ${req.team} via your Claude subscription (${model}, effort ${effort})`);
  try {
    const r = await runClaudeCode({
      systemPrompt: SYSTEM_PROMPT + `\n\nBudget: use at most ${maxSearches} web searches.`,
      prompt: buildUserPrompt(spec, ctx),
      model,
      effort,
      tools: ["WebSearch", "WebFetch"],
      signal,
      log,
    });
    const { data, rest, found, error: parseErr } = extractJsonBlock(r.text);
    if (!found) log("⚠️ no ```json block found in the report - data = null");
    else if (data == null) log(`⚠️ could not parse the JSON block (${parseErr ?? "unknown"}) - data = null`);
    log(`✅ done: ${r.usage.webSearches} searches, ${r.sources.length} sources, ${r.usage.inputTokens} in / ${r.usage.outputTokens} out tokens`);
    if (!r.text) return { ok: false, error: "Claude Code returned no text.", data: null, sources: r.sources, usage: r.usage };
    return { ok: true, data, report: rest, sources: r.sources, usage: r.usage };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    log(`❌ ${msg}`);
    return { ok: false, error: msg, data: null, sources: [] };
  }
}

export function makeResearchAgent(spec: ResearchAgentSpec): Worker {
  return {
    id: spec.id,
    kind: "claude-agent",
    label: spec.label,
    description: spec.description,
    async run(ctx: WorkerContext): Promise<RunOutput> {
      const { req, log, signal } = ctx;
      const usage = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
      const allBlocks: BetaContentBlock[] = [];

      if (req.provider === "subscription") return runViaSubscription(spec, ctx);

      if (!hasApiKey()) {
        return {
          ok: false,
          error: "ANTHROPIC_API_KEY is not set. Add it to server/.env and restart the server.",
          data: null,
          sources: [],
          usage,
        };
      }

      const client = getClient();
      const model = req.model || DEFAULT_MODEL;
      const effort = req.effort || DEFAULT_EFFORT;
      const maxSearches = Math.max(1, req.maxSearchesPerAgent ?? 6);
      const tools: BetaToolUnion[] = [
        { type: "web_search_20260209", name: "web_search", max_uses: maxSearches },
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: Math.max(2, Math.ceil(maxSearches * 0.75)), blocked_domains: BLOCKED_SITES },
      ];
      const messages: BetaMessageParam[] = [{ role: "user", content: buildUserPrompt(spec, ctx) }];

      log(`🧠 ${spec.label}: researching ${req.team} (${model}, effort ${effort}, ≤${maxSearches} searches)`);

      try {
        let stopReason: string | null = null;
        for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
          if (signal.aborted) throw new Anthropic.APIUserAbortError();
          let announcedWriting = false;
          const stream = client.beta.messages.stream(
            {
              model,
              max_tokens: MAX_TOKENS,
              betas: [FALLBACK_BETA],
              fallbacks: "default",
              cache_control: { type: "ephemeral" },
              system: SYSTEM_PROMPT,
              output_config: { effort },
              tools,
              messages,
            },
            { signal },
          );

          stream.on("contentBlock", (block) => {
            if (block.type === "server_tool_use") {
              if (block.name === "web_search") log(`🔎 searching: ${inputStr(block.input, "query")}`);
              else if (block.name === "web_fetch") log(`🌐 fetching: ${inputStr(block.input, "url")}`);
            } else if (block.type === "web_search_tool_result" && !Array.isArray(block.content)) {
              log(`⚠️ web_search error: ${block.content.error_code}`);
            } else if (block.type === "web_fetch_tool_result" && block.content.type === "web_fetch_tool_result_error") {
              log(`⚠️ web_fetch error: ${block.content.error_code}`);
            } else if (block.type === "fallback") {
              log(`↪️ ${block.from.model} declined; continuing on ${block.to.model}`);
            }
          });
          stream.on("text", () => {
            if (!announcedWriting) {
              announcedWriting = true;
              log("✍️ writing…");
            }
          });

          const msg = await stream.finalMessage();
          const u = msg.usage;
          usage.inputTokens += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
          usage.outputTokens += u.output_tokens ?? 0;
          usage.webSearches += u.server_tool_use?.web_search_requests ?? 0;
          stopReason = msg.stop_reason;

          // Check refusal before reading content (a refusal here means the whole fallback chain declined).
          if (msg.stop_reason === "refusal") {
            const why = msg.stop_details?.explanation || msg.stop_details?.category || "no details";
            return {
              ok: false,
              error: `Model declined this research request (refusal: ${why}).`,
              data: null,
              sources: collectSources(allBlocks),
              usage,
            };
          }

          allBlocks.push(...msg.content);

          if (msg.stop_reason === "pause_turn") {
            if (turn === MAX_CONTINUATIONS) {
              log(`⚠️ still paused after ${MAX_CONTINUATIONS} continuations - using partial results`);
              break;
            }
            log(`⏸️ server tool loop paused - continuing (${turn + 1}/${MAX_CONTINUATIONS})`);
            messages.push({ role: "assistant", content: sanitizeForEcho(msg.content) });
            continue;
          }
          if (msg.stop_reason === "max_tokens") log("⚠️ hit max_tokens - report may be truncated");
          break;
        }

        const fullText = collectText(allBlocks);
        const { data, rest, found, error: parseErr } = extractJsonBlock(fullText);
        if (!found) log("⚠️ no ```json block found in the report - data = null");
        else if (data == null) log(`⚠️ could not parse the JSON block (${parseErr ?? "unknown"}) - data = null`);

        const sources = collectSources(allBlocks);
        log(
          `✅ done: ${usage.webSearches} searches, ${sources.length} sources, ${usage.inputTokens} in / ${usage.outputTokens} out tokens` +
            (stopReason && stopReason !== "end_turn" ? ` (stop: ${stopReason})` : ""),
        );

        if (!fullText) {
          return { ok: false, error: `Model returned no text (stop_reason: ${stopReason}).`, data: null, sources, usage };
        }
        return { ok: true, data, report: rest, sources, usage };
      } catch (e) {
        const msg = describeError(e);
        log(`❌ ${msg}`);
        return { ok: false, error: msg, data: null, sources: collectSources(allBlocks), usage };
      }
    },
  };
}
