// Smoke test for one research agent.
// Usage (from server/):  npx tsx src/agents/test.ts "Kansas City Chiefs" football
import "dotenv/config";
import type { Sport } from "../types.js";
import { claudeAgents } from "./index.js";
import { hasApiKey } from "./client.js";

const team = process.argv[2] || "Kansas City Chiefs";
const sport = (process.argv[3] || "football") as Sport;

async function main() {
  if (!hasApiKey()) {
    console.log("ANTHROPIC_API_KEY is not set (env or server/.env) - skipping the live agent run.");
    console.log("Add ANTHROPIC_API_KEY=... to server/.env to run this test.");
    return;
  }
  const agent = claudeAgents.find((a) => a.id === "ai-results-schedule");
  if (!agent) throw new Error("ai-results-schedule agent not found");

  const ctrl = new AbortController();
  process.on("SIGINT", () => ctrl.abort());
  const t0 = Date.now();
  const res = await agent.run({
    req: { team, sport, effort: "low", maxSearchesPerAgent: 3 },
    log: (m) => console.log(`[log] ${m}`),
    signal: ctrl.signal,
    priorResults: [],
  });

  console.log(`\n===== ok: ${res.ok} (${((Date.now() - t0) / 1000).toFixed(1)}s) =====`);
  if (res.error) console.log("error:", res.error);
  console.log("\n===== REPORT =====\n" + (res.report ?? "(none)"));
  console.log("\n===== DATA =====\n" + JSON.stringify(res.data, null, 2));
  console.log("\n===== SOURCES =====");
  for (const s of res.sources) console.log(`- ${s.title ?? ""} <${s.url}>`);
  console.log("\n===== USAGE =====\n" + JSON.stringify(res.usage));
  if (!res.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
