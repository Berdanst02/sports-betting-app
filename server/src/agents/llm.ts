// One entry point for "ask Claude something" that works with either the
// Claude.ai subscription (Claude Code CLI) or an API key (Messages API with
// server-side web_search / web_fetch).
import Anthropic from "@anthropic-ai/sdk";
import type { SourceRef } from "../types.js";
import { DEFAULT_EFFORT, DEFAULT_MODEL, FALLBACK_BETA, describeError, getClient, hasApiKey } from "./client.js";
import { UsageLimitError, isUsageLimitError, runClaudeCode, subscriptionStatus } from "./claudeCode.js";
import { dedupeSources } from "./util.js";
import { BLOCKED_SITES, SITE_GUIDANCE } from "./sites/guidance.js";

type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AskOpts {
  provider?: "api" | "subscription";
  model?: string;
  effort?: Effort;
  system: string;
  prompt: string;
  /** Give Claude web search + fetch. */
  web?: boolean;
  maxSearches?: number;
  signal: AbortSignal;
  log: (msg: string) => void;
}

export interface AskResult {
  text: string;
  sources: SourceRef[];
  usage: { inputTokens: number; outputTokens: number; webSearches: number };
}

export function claudeReady(provider?: "api" | "subscription"): { ok: boolean; reason?: string } {
  if (provider === "subscription") {
    const st = subscriptionStatus();
    return st.loggedIn ? { ok: true } : { ok: false, reason: st.error ?? "Claude subscription not connected" };
  }
  return hasApiKey() ? { ok: true } : { ok: false, reason: "No ANTHROPIC_API_KEY set" };
}

export async function askClaude(o: AskOpts): Promise<AskResult> {
  const model = o.model || DEFAULT_MODEL;
  const effort = o.effort || DEFAULT_EFFORT;
  const maxSearches = Math.max(1, o.maxSearches ?? 5);

  if (o.provider === "subscription") {
    return runClaudeCode({
      systemPrompt: o.web ? `${o.system}\n\nBudget: use at most ${maxSearches} web searches.` : o.system,
      prompt: o.prompt,
      model,
      effort,
      tools: o.web ? ["WebSearch", "WebFetch"] : [],
      signal: o.signal,
      log: o.log,
    });
  }

  const client = getClient();
  const tools: Anthropic.Beta.BetaToolUnion[] = o.web
    ? [
        { type: "web_search_20260209", name: "web_search", max_uses: maxSearches },
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: Math.max(2, Math.ceil(maxSearches / 2)), blocked_domains: BLOCKED_SITES },
      ]
    : [];
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: o.prompt }];
  const usage = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
  const blocks: Anthropic.Beta.BetaContentBlock[] = [];
  try {
    for (let turn = 0; turn <= 4; turn++) {
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: 32000,
          betas: [FALLBACK_BETA],
          fallbacks: "default",
          system: o.web ? `${o.system}

${SITE_GUIDANCE}` : o.system,
          output_config: { effort },
          ...(tools.length ? { tools } : {}),
          messages,
        },
        { signal: o.signal },
      );
      stream.on("contentBlock", (b) => {
        if (b.type === "server_tool_use") {
          const inp = b.input as Record<string, unknown>;
          if (b.name === "web_search") o.log(`🔎 searching: ${inp?.query ?? ""}`);
          else if (b.name === "web_fetch") o.log(`🌐 fetching: ${inp?.url ?? ""}`);
        }
      });
      const msg = await stream.finalMessage();
      usage.inputTokens += (msg.usage.input_tokens ?? 0) + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0);
      usage.outputTokens += msg.usage.output_tokens ?? 0;
      usage.webSearches += msg.usage.server_tool_use?.web_search_requests ?? 0;
      if (msg.stop_reason === "refusal") throw new Error("Claude declined this request.");
      blocks.push(...msg.content);
      if (msg.stop_reason === "pause_turn") {
        messages.push({ role: "assistant", content: msg.content });
        continue;
      }
      break;
    }
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new UsageLimitError(`Claude API rate/usage limit reached: ${describeError(e)}`);
    if (isUsageLimitError(e)) throw e;
    throw new Error(describeError(e));
  }
  const text = blocks
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  const sources: SourceRef[] = [];
  for (const b of blocks) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const r of b.content) sources.push({ url: r.url, title: r.title });
    }
  }
  return { text, sources: dedupeSources(sources, 40), usage };
}
