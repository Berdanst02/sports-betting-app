// Live check for the Pickswise site module + cross-check against VegasInsider (via fetchWebOdds).
//   npx tsx src/betting/sources/web/pickswise.check.ts [leagues...] [--hours=N]   (default: nfl nba nhl ncaab, 24 h)
//   npx tsx src/betting/sources/web/pickswise.check.ts --fixture                 (parse the saved fixture only)
// (To check SportsLine + Pickswise against one reference fetch: sportsline.check.ts --with-pickswise.)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LeagueKey } from "../../types.js";
import { parsePickswise, pickswiseSite } from "./pickswise.js";
import { runCheck, summary } from "./sportsline.check.js";

const args = process.argv.slice(2);
if (args.includes("--fixture")) {
  const html = readFileSync(fileURLToPath(new URL("../fixtures/pickswise-nfl.html", import.meta.url)), "utf8");
  summary("Pickswise fixture nfl (no time filter)", parsePickswise(html, "nfl", ["h2h", "spreads", "totals"]).filter((g) => g.markets.length));
} else {
  const hours = Number(args.find((a) => a.startsWith("--hours="))?.slice(8)) || 24;
  const leagues = args.filter((a) => !a.startsWith("--")) as LeagueKey[];
  await runCheck([pickswiseSite], leagues.length ? leagues : ["nfl", "nba", "nhl", "ncaab"], hours);
}
