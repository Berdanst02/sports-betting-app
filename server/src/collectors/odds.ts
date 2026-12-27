// Betting odds from ESPN's public game summaries (pickcenter / odds /
// againstTheSpread / predictor) for the team's next game(s). No API key.

import { fetchJson, nowIso } from "../http.js";
import type { SourceRef, Worker } from "../types.js";
import { espnScheduleUrls, parseEspnEvents } from "./espn.js";
import { errMsg, resolveEspnTeam, soft } from "./espnShared.js";

const fmtOdds = (n: unknown) => {
  if (n == null || n === "") return undefined;
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  return v > 0 ? `+${v}` : String(v);
};

interface Line {
  game: string;
  date?: string;
  eventId: string;
  book?: string;
  spread?: string;
  moneyline?: string;
  total?: string;
  open?: { spread?: string; moneyline?: string; total?: string };
  favorite?: string;
  status?: "upcoming" | "final";
  result?: string;
  notes?: string;
}

function parseLines(summary: any, eventId: string): { game: string; date?: string; lines: Line[]; home?: any; away?: any } {
  const comp = summary?.header?.competitions?.[0];
  const home = comp?.competitors?.find((c: any) => c.homeAway === "home")?.team;
  const away = comp?.competitors?.find((c: any) => c.homeAway === "away")?.team;
  const date: string | undefined = comp?.date;
  const H = home?.abbreviation ?? home?.displayName ?? "HOME";
  const A = away?.abbreviation ?? away?.displayName ?? "AWAY";
  const game = `${away?.displayName ?? A} @ ${home?.displayName ?? H}${date ? `, ${date.slice(0, 10)}` : ""}`;
  const raw: any[] = summary?.pickcenter?.length ? summary.pickcenter : summary?.odds ?? [];
  const lines: Line[] = raw.map((p) => {
    const hml = fmtOdds(p.homeTeamOdds?.moneyLine);
    const aml = fmtOdds(p.awayTeamOdds?.moneyLine);
    const dml = fmtOdds(p.drawOdds?.moneyLine);
    const homeSpread = p.spread != null ? Number(p.spread) : undefined;
    const spread =
      homeSpread != null && Number.isFinite(homeSpread)
        ? `${H} ${homeSpread > 0 ? "+" : ""}${homeSpread} (${fmtOdds(p.homeTeamOdds?.spreadOdds) ?? "?"}) / ${A} ${-homeSpread > 0 ? "+" : ""}${-homeSpread} (${fmtOdds(p.awayTeamOdds?.spreadOdds) ?? "?"})`
        : p.details;
    const moneyline = hml || aml ? `${A} ${aml ?? "?"} / ${H} ${hml ?? "?"}${dml ? ` / Draw ${dml}` : ""}` : undefined;
    const total = p.overUnder != null ? `O/U ${p.overUnder} (o ${fmtOdds(p.overOdds) ?? "?"} / u ${fmtOdds(p.underOdds) ?? "?"})` : undefined;
    const ps = p.pointSpread;
    const ml = p.moneyline;
    const tt = p.total;
    const open =
      ps || ml || tt
        ? {
            spread: ps?.home?.open?.line ? `${H} ${ps.home.open.line} / ${A} ${ps.away?.open?.line ?? "?"}` : undefined,
            moneyline: ml?.home?.open?.odds ? `${A} ${ml.away?.open?.odds ?? "?"} / ${H} ${ml.home.open.odds}` : undefined,
            total: tt?.over?.open?.line ? `${tt.over.open.line} / ${tt.under?.open?.line ?? "?"}` : undefined,
          }
        : undefined;
    const favorite = p.homeTeamOdds?.favorite ? home?.displayName : p.awayTeamOdds?.favorite ? away?.displayName : undefined;
    return { game, date, eventId, book: p.provider?.name, spread, moneyline, total, open, favorite, details: p.details } as Line;
  });
  return { game, date, lines, home, away };
}

export const oddsWorker: Worker = {
  id: "odds",
  kind: "collector",
  label: "Betting Odds (ESPN)",
  description: "Spread / moneyline / total, ATS records and ESPN matchup predictor for upcoming games",
  async run(ctx) {
    const { req, signal, log } = ctx;
    const sources: SourceRef[] = [];
    const get = async (url: string) => {
      const j = await fetchJson(url, { signal });
      sources.push({ url, fetchedAt: nowIso() });
      return j;
    };

    log(`Resolving "${req.team}" on ESPN for odds...`);
    let team;
    try {
      team = await resolveEspnTeam(req, { signal, log });
    } catch (e) {
      return { ok: false, error: `ESPN team lookup failed: ${errMsg(e)}`, data: null, sources };
    }
    if (!team) return { ok: false, error: `Team "${req.team}" not found on ESPN; cannot look up odds`, data: null, sources };
    const { base, teamId } = team;
    log(`Matched ${team.displayName} (${team.league}); finding upcoming games...`);

    const schedUrls = espnScheduleUrls(team);
    const [detail, sched, fixtures] = await Promise.all([
      soft(get(`${base}/teams/${teamId}`), "team detail", log),
      soft(get(schedUrls.results), "schedule", log),
      schedUrls.fixtures ? soft(get(schedUrls.fixtures), "fixtures", log) : Promise.resolve(undefined),
    ]);
    const byId = new Map(
      [...parseEspnEvents((sched as any)?.events, teamId), ...parseEspnEvents((fixtures as any)?.events, teamId)].map((g) => [g.eventId, g] as const),
    );
    const all = [...byId.values()].sort(
      (a, b) => Date.parse(a.date) - Date.parse(b.date),
    );
    const upcoming = all.filter((g) => !g.result && Date.parse(g.date) > Date.now() - 4 * 3600e3);
    const ids: string[] = upcoming.slice(0, 3).map((g) => g.eventId);
    // team.nextEvent can be stale (already played); only use it as a fallback.
    const nextId = (detail as any)?.team?.nextEvent?.[0]?.id;
    if (!ids.length && nextId) ids.push(String(nextId));
    // Also include the most recent completed game for closing-line context.
    const lastGame = all.filter((g) => g.result).pop();
    const finalIds = new Set<string>();
    if (lastGame && !ids.includes(lastGame.eventId)) {
      ids.push(lastGame.eventId);
      finalIds.add(lastGame.eventId);
    }
    const eventIds = ids;
    if (!eventIds.length) return { ok: false, error: "No upcoming games found on ESPN (off-season?)", data: { lines: [], notes: ["No games found"] }, sources };

    log(`Fetching odds for ${eventIds.length - finalIds.size} upcoming game(s)${finalIds.size ? " + last result" : ""}...`);
    const summaries = await Promise.all(eventIds.map((id) => soft(get(`${base}/summary?event=${id}`), `summary ${id}`, log)));

    const lines: Line[] = [];
    const notes: string[] = [];
    let ats: any;
    const predictions: any[] = [];
    summaries.forEach((s: any, i) => {
      if (!s) return;
      const parsed = parseLines(s, eventIds[i]);
      const isFinal = finalIds.has(eventIds[i]);
      if (isFinal) {
        const g = lastGame!;
        lines.push(...parsed.lines.map((l) => ({ ...l, status: "final" as const, result: g.result, notes: `Closing line, last game (${g.result})` })));
        return;
      }
      lines.push(...parsed.lines.map((l) => ({ ...l, status: "upcoming" as const })));
      if (!parsed.lines.length) notes.push(`No lines posted yet for ${parsed.game}`);
      if (!ats && Array.isArray(s.againstTheSpread)) {
        const rows = s.againstTheSpread
          .map((x: any) => ({ team: x.team?.displayName, records: (x.records ?? []).map((r: any) => ({ type: r.type ?? r.name, summary: r.summary, description: r.description })) }))
          .filter((r: any) => r.records.length);
        if (rows.length) ats = rows;
      }
      const pr = s.predictor;
      if (pr?.homeTeam?.gameProjection || pr?.awayTeam?.gameProjection) {
        predictions.push({
          game: parsed.game,
          home: parsed.home?.displayName,
          homeWinPct: pr.homeTeam?.gameProjection,
          away: parsed.away?.displayName,
          awayWinPct: pr.awayTeam?.gameProjection,
          source: "ESPN Matchup Predictor",
        });
      }
    });
    if (!ats) notes.push("ESPN did not provide ATS records for these games");

    const upcomingLines = lines.filter((l) => l.status === "upcoming").length;
    if (!upcomingLines) notes.push("No lines posted yet for upcoming games (books often post 1-7 days before tip/kickoff)");
    log(`Odds: ${upcomingLines} upcoming + ${lines.length - upcomingLines} closing line(s), ${predictions.length} prediction(s)`);
    const ok = lines.length > 0 || predictions.length > 0;
    return {
      ok,
      error: ok ? undefined : "No betting lines available from ESPN for upcoming games",
      data: { team: team.displayName, lines, ats, predictions, notes },
      sources,
    };
  },
};

export default oddsWorker;
