// Small helpers shared by the research agents and the synthesizer.

import type { SourceRef, WorkerResult } from "../types.js";

/** Recursively shrink a JSON value: cap array lengths and string lengths. */
function shrink(v: unknown, arrMax: number, strMax: number, depth = 0): unknown {
  if (typeof v === "string") return v.length > strMax ? v.slice(0, strMax) + "…" : v;
  if (v === null || typeof v !== "object") return v;
  if (depth > 8) return "[…]";
  if (Array.isArray(v)) {
    const out = v.slice(0, arrMax).map((x) => shrink(x, arrMax, strMax, depth + 1));
    if (v.length > arrMax) out.push(`[+${v.length - arrMax} more]`);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (val === undefined || val === null || val === "") continue;
    out[k] = shrink(val, arrMax, strMax, depth + 1);
  }
  return out;
}

/**
 * Compact JSON string of `value` that fits in `maxChars`, progressively trimming
 * arrays and long strings (keeps it valid JSON where possible).
 */
export function compactJson(value: unknown, maxChars: number): string {
  if (value === undefined) return "null";
  const tries: [number, number][] = [
    [Infinity, Infinity],
    [60, 600],
    [30, 300],
    [15, 200],
    [8, 120],
    [4, 80],
    [2, 60],
  ];
  let s = "";
  for (const [a, b] of tries) {
    s = JSON.stringify(a === Infinity ? value : shrink(value, a, b)) ?? "null";
    if (s.length <= maxChars) return s;
  }
  return s.slice(0, Math.max(0, maxChars - 14)) + "…(truncated)";
}

export function truncate(s: string | undefined, max: number): string {
  if (!s) return "";
  return s.length > max ? s.slice(0, max) + "\n…(truncated)" : s;
}

function normUrl(u: string): string {
  try {
    const url = new URL(u);
    url.hash = "";
    let s = url.toString();
    if (s.endsWith("/")) s = s.slice(0, -1);
    return s.toLowerCase();
  } catch {
    return u.trim().toLowerCase();
  }
}

/** De-duplicate sources by normalized URL, keeping the first occurrence (and filling a missing title). */
export function dedupeSources(list: SourceRef[], max = Infinity): SourceRef[] {
  const seen = new Map<string, SourceRef>();
  for (const s of list) {
    if (!s?.url || !/^https?:\/\//i.test(s.url)) continue;
    const key = normUrl(s.url);
    const prev = seen.get(key);
    if (prev) {
      if (!prev.title && s.title) prev.title = s.title;
      if (!prev.fetchedAt && s.fetchedAt) prev.fetchedAt = s.fetchedAt;
      continue;
    }
    if (seen.size >= max) continue;
    seen.set(key, { ...s });
  }
  return [...seen.values()];
}

/**
 * Compact digest of collector results for a Claude agent's prompt, so it can
 * verify / fill gaps instead of re-finding known facts.
 */
export function digestPriorResults(prior: WorkerResult[] | undefined, maxChars = 12000): string {
  const ok = (prior ?? []).filter((r) => r.ok && r.data != null);
  if (!ok.length) return "";
  const failed = (prior ?? []).filter((r) => !r.ok).map((r) => r.workerId);
  const per = Math.max(1200, Math.floor((maxChars - 300) / ok.length));
  const parts = ok.map((r) => `### ${r.workerId}\n${compactJson(r.data, per)}`);
  if (failed.length) parts.push(`(collectors that failed: ${failed.join(", ")})`);
  return truncate(parts.join("\n\n"), maxChars);
}

/** Extract the LAST ```json fenced block. Returns the parsed value (or null) and the text without it. */
export function extractJsonBlock(text: string): { data: unknown; rest: string; found: boolean; error?: string } {
  const re = /```json\s*\n?([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((m = re.exec(text))) last = m;
  // Unterminated fence (e.g. max_tokens hit): take everything after the last ```json
  let raw: string | null = null;
  let rest = text;
  if (last) {
    raw = last[1];
    rest = text.slice(0, last.index) + text.slice(last.index + last[0].length);
  } else {
    const idx = text.toLowerCase().lastIndexOf("```json");
    if (idx >= 0) {
      raw = text.slice(idx + 7);
      rest = text.slice(0, idx);
    }
  }
  if (raw == null) return { data: null, rest: text.trim(), found: false };
  const attempt = (s: string) => JSON.parse(s);
  const candidates = [
    raw,
    raw.replace(/,\s*([}\]])/g, "$1"), // trailing commas
    (() => {
      const a = raw!.indexOf("{");
      const b = raw!.lastIndexOf("}");
      return a >= 0 && b > a ? raw!.slice(a, b + 1).replace(/,\s*([}\]])/g, "$1") : "";
    })(),
  ];
  let error = "";
  for (const c of candidates) {
    if (!c.trim()) continue;
    try {
      return { data: attempt(c), rest: rest.trim(), found: true };
    } catch (e) {
      error = (e as Error).message;
    }
  }
  return { data: null, rest: rest.trim(), found: true, error };
}
