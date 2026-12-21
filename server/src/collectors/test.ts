// Usage: npx tsx src/collectors/test.ts "Kansas City Chiefs" football [league] [--verbose|--json]
import type { Sport } from "../types.js";
import { collectors } from "./index.js";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const [team = "Kansas City Chiefs", sport = "football", league] = args.filter((a) => !a.startsWith("--"));
const verbose = flags.has("--verbose");
const dumpJson = flags.has("--json");

function counts(data: any): string {
  if (data == null) return "no data";
  if (Array.isArray(data)) return `${data.length} items`;
  if (typeof data !== "object") return String(data);
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (Array.isArray(v)) parts.push(`${k}=${v.length}`);
    else if (v && typeof v === "object" && !Array.isArray(v) && k === "currentSeason") parts.push(`currentSeason=${(v as any).title}`);
  }
  for (const k of ["record", "standing", "displayName", "name", "title", "subreddit"]) if (typeof data[k] === "string") parts.push(`${k}="${data[k]}"`);
  return parts.join(" ") || "object";
}

const ctrl = new AbortController();
console.log(`Running ${collectors.length} collectors for "${team}" (${sport}${league ? `/${league}` : ""})\n`);
const t0 = Date.now();
const results = await Promise.all(
  collectors.map(async (w) => {
    const s = Date.now();
    try {
      const r = await w.run({
        req: { team, sport: sport as Sport, league },
        log: (m) => verbose && console.log(`  [${w.id}] ${m}`),
        signal: ctrl.signal,
      });
      return { id: w.id, ms: Date.now() - s, ...r };
    } catch (e) {
      return { id: w.id, ms: Date.now() - s, ok: false, error: `THREW: ${(e as Error).stack ?? e}`, data: null, sources: [] };
    }
  }),
);
for (const r of results) {
  console.log(`${r.ok ? "OK  " : "FAIL"} ${r.id.padEnd(12)} ${String(r.ms).padStart(6)}ms  sources=${r.sources.length}  ${counts(r.data)}${r.error ? `\n     error: ${r.error}` : ""}`);
  if (dumpJson) console.log(JSON.stringify(r.data, null, 2).slice(0, 4000));
}
console.log(`\nTotal ${Date.now() - t0}ms`);
