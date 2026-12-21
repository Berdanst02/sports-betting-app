// Small helpers shared across the UI. Everything here is defensive because
// the dossier is LLM-generated and fields can be missing or mistyped.

export function arr<T>(x: unknown): T[] {
  return Array.isArray(x) ? (x as T[]) : [];
}

export function str(x: unknown): string {
  if (x === null || x === undefined) return "";
  if (typeof x === "string") return x;
  if (typeof x === "number" || typeof x === "boolean") return String(x);
  try {
    return JSON.stringify(x);
  } catch {
    return "";
  }
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "--";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem.toString().padStart(2, "0")}s`;
}

export function formatDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function formatDay(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export function timeAgo(iso?: string): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const diff = Date.now() - t;
  const m = Math.round(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return `${d}d ago`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function isSafeUrl(url: unknown): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "team";
}

/** Map a free-text injury/player status to a color tone. */
export function statusTone(status?: string): "red" | "orange" | "yellow" | "blue" | "green" | "gray" {
  const s = (status ?? "").toLowerCase();
  if (!s) return "gray";
  if (/\b(out|ir|injured reserve|season|pup|nfi|suspend|60-day|il)\b/.test(s)) return "red";
  if (/doubt/.test(s)) return "orange";
  if (/question|gtd|game-time/.test(s)) return "yellow";
  if (/day-to-day|dtd|probable|limited/.test(s)) return "blue";
  if (/active|healthy|available|full/.test(s)) return "green";
  return "gray";
}

export function resultTone(result?: string): "green" | "red" | "gray" {
  const r = (result ?? "").trim().toUpperCase();
  if (r.startsWith("W")) return "green";
  if (r.startsWith("L")) return "red";
  return "gray";
}
