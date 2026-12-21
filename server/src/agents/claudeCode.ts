// "Use my Claude subscription" mode: runs research through the Claude Code CLI
// in headless mode (`claude -p`), signed in with the user's Claude.ai account,
// so no API credits are needed. Each call is trimmed to the bare minimum
// (custom system prompt, only WebSearch/WebFetch, no MCP servers, no skills,
// no user settings) so a run costs ~6k tokens of overhead instead of ~270k.
import { spawn, execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SourceRef } from "../types.js";
import { dedupeSources } from "./util.js";
import { BLOCKED_SITES } from "./sites/lists.js";

/** Claude Code permission rules that stop WebFetch on sites our probe found bot-hostile. */
const BLOCKED_FETCH_RULES = BLOCKED_SITES.flatMap((d) => [`WebFetch(domain:${d})`, `WebFetch(domain:www.${d})`]);

const WORKDIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data/claude-code-work");

let cachedBin: string | null | undefined;

/** Locate the real claude executable (spawning the npm .cmd shim on Windows needs a shell, which mangles args). */
export function claudeBin(): string | null {
  if (cachedBin !== undefined) return cachedBin;
  const candidates: string[] = [];
  if (process.env.CLAUDE_BIN) candidates.push(process.env.CLAUDE_BIN);
  if (process.platform === "win32") {
    if (process.env.APPDATA) {
      candidates.push(path.join(process.env.APPDATA, "npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe"));
    }
    try {
      const root = execSync("npm root -g", { encoding: "utf8", timeout: 15000 }).trim();
      candidates.push(path.join(root, "@anthropic-ai/claude-code/bin/claude.exe"));
    } catch {
      /* npm not available */
    }
    candidates.push(path.join(process.env.USERPROFILE ?? "", ".local/bin/claude.exe"));
  } else {
    candidates.push(path.join(process.env.HOME ?? "", ".local/bin/claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude");
  }
  cachedBin = candidates.find((c) => c && fs.existsSync(c)) ?? null;
  if (!cachedBin && process.platform !== "win32") {
    try {
      cachedBin = execFileSync("which", ["claude"], { encoding: "utf8" }).trim() || null;
    } catch {
      cachedBin = null;
    }
  }
  return cachedBin;
}

/** Child env without API credentials, so the CLI uses the Claude.ai subscription login. */
function subscriptionEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_BASE_URL;
  return env;
}

export interface SubscriptionStatus {
  installed: boolean;
  loggedIn: boolean;
  authMethod?: string;
  error?: string;
}

let statusCache: { at: number; value: SubscriptionStatus } | null = null;

export function subscriptionStatus(): SubscriptionStatus {
  if (statusCache && Date.now() - statusCache.at < 60_000) return statusCache.value;
  const bin = claudeBin();
  let value: SubscriptionStatus;
  if (!bin) {
    value = { installed: false, loggedIn: false, error: "Claude Code CLI not found. Run: npm i -g @anthropic-ai/claude-code" };
  } else {
    try {
      const out = execFileSync(bin, ["auth", "status"], { encoding: "utf8", env: subscriptionEnv(), timeout: 20000 });
      const j = JSON.parse(out);
      const sub = j.authMethod === "claude.ai";
      value = {
        installed: true,
        loggedIn: Boolean(j.loggedIn) && sub,
        authMethod: j.authMethod,
        error: !j.loggedIn ? "Not signed in. Run: claude auth login" : sub ? undefined : `Signed in with ${j.authMethod}, not a Claude.ai subscription. Run: claude auth login`,
      };
    } catch (e) {
      value = { installed: true, loggedIn: false, error: "Could not read sign-in status. Run: claude auth login" };
    }
  }
  statusCache = { at: Date.now(), value };
  return value;
}

export interface ClaudeCodeRun {
  systemPrompt: string;
  prompt: string;
  model: string;
  effort: string;
  /** Built-in tools to allow, e.g. ["WebSearch","WebFetch"]; [] for none. */
  tools: string[];
  /** Connect to the Claude in Chrome extension (adds mcp__claude-in-chrome__* tools). */
  chrome?: boolean;
  /** Extra tools to pre-approve (e.g. MCP tool names). */
  allowedTools?: string[];
  /** Tools to hard-block. */
  disallowedTools?: string[];
  /** JSON Schema for structured output (returned as `structured`). */
  jsonSchema?: object;
  signal: AbortSignal;
  log: (msg: string) => void;
}

/** Thrown when the Claude plan / API rate limit is exhausted. Callers stop launching more Claude work. */
export class UsageLimitError extends Error {
  readonly usageLimit = true;
  constructor(message: string) {
    super(message);
    this.name = "UsageLimitError";
  }
}

export const isUsageLimitError = (e: unknown): boolean =>
  e instanceof UsageLimitError || (e instanceof Error && (e as { usageLimit?: boolean }).usageLimit === true);

export const looksLikeUsageLimit = (s: string) =>
  /usage limit|hit your (\d+-hour |weekly |monthly )?limit|limit reached|out of (extra )?usage|rate[_ ]limit/i.test(s);

export interface ClaudeCodeResult {
  text: string;
  structured?: unknown;
  sources: SourceRef[];
  usage: { inputTokens: number; outputTokens: number; webSearches: number };
}

const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;

export async function runClaudeCode(opts: ClaudeCodeRun): Promise<ClaudeCodeResult> {
  const bin = claudeBin();
  if (!bin) throw new Error("Claude Code CLI not found. Install it with: npm i -g @anthropic-ai/claude-code");
  fs.mkdirSync(WORKDIR, { recursive: true });

  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--model", opts.model,
    "--effort", opts.effort,
    "--tools", opts.tools.length ? opts.tools.join(",") : "",
    "--no-session-persistence",
    "--system-prompt", opts.systemPrompt,
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources", "",
    "--exclude-dynamic-system-prompt-sections",
  ];
  if (opts.chrome) args.push("--chrome");
  const allowed = [...opts.tools, ...(opts.allowedTools ?? [])];
  if (allowed.length) args.push("--allowedTools", ...allowed);
  const disallowed = [...(opts.disallowedTools ?? []), ...(opts.tools.includes("WebFetch") ? BLOCKED_FETCH_RULES : [])];
  if (disallowed.length) args.push("--disallowedTools", ...disallowed);
  if (opts.jsonSchema) args.push("--json-schema", JSON.stringify(opts.jsonSchema));

  const usage = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
  const sources: SourceRef[] = [];
  const now = () => new Date().toISOString();

  return await new Promise<ClaudeCodeResult>((resolve, reject) => {
    const child = spawn(bin, args, { cwd: WORKDIR, env: subscriptionEnv(), windowsHide: true });
    const onAbort = () => child.kill();
    opts.signal.addEventListener("abort", onAbort, { once: true });

    let buf = "";
    let stderr = "";
    let final: any = null;
    let wroteAnnounced = false;
    let fatal: string | null = null;
    let limitHit = false;
    let resetsAt: string | null = null;

    const handle = (e: any) => {
      if (e.type === "assistant") {
        for (const c of e.message?.content ?? []) {
          if (c.type === "tool_use") {
            if (c.name === "WebSearch") {
              usage.webSearches++;
              opts.log(`🔎 searching: ${c.input?.query ?? ""}`);
            } else if (c.name === "WebFetch") {
              opts.log(`🌐 fetching: ${c.input?.url ?? ""}`);
              if (c.input?.url) sources.push({ url: c.input.url, fetchedAt: now() });
            }
            else if (c.name?.startsWith("mcp__claude-in-chrome__")) {
              const t = c.name.slice("mcp__claude-in-chrome__".length);
              if (t === "navigate") {
                opts.log(`🧭 opening ${c.input?.url ?? ""}`);
                if (c.input?.url) sources.push({ url: c.input.url, fetchedAt: now() });
              } else if (t === "get_page_text" || t === "read_page") opts.log("📄 reading page");
              else if (t === "find") opts.log(`🔍 finding: ${c.input?.query ?? ""}`);
              else if (t === "tabs_create_mcp") opts.log("🗂️ new tab");
            }
          } else if (c.type === "text" && !wroteAnnounced) {
            wroteAnnounced = true;
            opts.log("✍️ writing…");
          }
        }
      } else if (e.type === "user") {
        // WebSearch results embed a JSON "Links: [{title,url}]" list.
        for (const c of e.message?.content ?? []) {
          if (c.type !== "tool_result") continue;
          const text = typeof c.content === "string" ? c.content : JSON.stringify(c.content);
          if (/Browser extension is not connected/i.test(text)) {
            fatal =
              "Chrome is not connected. Open Chrome, make sure the Claude extension is installed and signed in to the same Claude account as Claude Code, then try again.";
            child.kill();
            return;
          }
          const m = text.match(/Links: (\[.*?\])\n/s);
          if (m) {
            try {
              for (const l of JSON.parse(m[1])) if (l?.url) sources.push({ url: l.url, title: l.title, fetchedAt: now() });
            } catch {
              /* ignore */
            }
          }
        }
      } else if (e.type === "rate_limit_event" && e.rate_limit_info?.status && e.rate_limit_info.status !== "allowed") {
        opts.log(`⚠️ subscription usage limit: ${e.rate_limit_info.status}`);
        if (e.rate_limit_info.status === "rejected") {
          limitHit = true;
          if (e.rate_limit_info.resetsAt) resetsAt = new Date(e.rate_limit_info.resetsAt * 1000).toLocaleTimeString();
        }
      } else if (e.type === "result") {
        final = e;
      }
    };

    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          handle(JSON.parse(line));
        } catch {
          /* non-JSON line */
        }
      }
    });
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      opts.signal.removeEventListener("abort", onAbort);
      if (fatal) return reject(new Error(fatal));
      if (opts.signal.aborted) return reject(new Error("aborted"));
      const text: string = final?.result ?? "";
      if (limitHit || (final?.is_error && looksLikeUsageLimit(text)) || (!final && looksLikeUsageLimit(stderr))) {
        return reject(new UsageLimitError(`Claude usage limit reached${resetsAt ? ` (resets ${resetsAt})` : ""}.`));
      }
      if (!final) {
        return reject(new Error(`Claude Code exited (code ${code}) without a result. ${stderr.trim().slice(0, 400)}`));
      }
      if (final.is_error) {
        return reject(new Error(`Claude Code error: ${text.slice(0, 400) || final.subtype}`));
      }
      const u = final.usage ?? {};
      usage.inputTokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      usage.outputTokens = u.output_tokens ?? 0;
      for (const m of text.match(URL_RE) ?? []) sources.unshift({ url: m, fetchedAt: now() });
      resolve({ text, structured: final.structured_output, sources: dedupeSources(sources, 40), usage });
    });

    child.stdin.end(opts.prompt);
  });
}
