// ESPN public (unofficial) site API collector: team profile, roster,
// schedule/results, news and injuries.

import { fetchJson, nowIso } from "../http.js";
import type { SourceRef, Worker } from "../types.js";
import { ESPN_BASE, errMsg, resolveEspnTeam, soft, type ResolvedTeam } from "./espnShared.js";

/**
 * Schedule URLs for a team. Soccer uses ESPN's "all" competitions path so
 * Champions League / cup games aren't dropped from form and fixtures (the
 * league-scoped path only lists that league's matches).
 */
export function espnScheduleUrls(team: Pick<ResolvedTeam, "sport" | "base" | "teamId">): { results: string; fixtures?: string } {
  if (team.sport === "soccer") {
    const all = `${ESPN_BASE}/soccer/all/teams/${team.teamId}/schedule`;
    return { results: all, fixtures: `${all}?fixture=true` };
  }
  return { results: `${team.base}/teams/${team.teamId}/schedule` };
}

export interface EspnGame {
  eventId: string;
  date: string;
  opponent: string;
  homeAway: "home" | "away" | "neutral";
  result?: string;
  score?: string;
  competition?: string;
  status?: string;
}

const scoreVal = (s: any): string | undefined => {
  if (s == null) return undefined;
  if (typeof s === "object") return s.displayValue ?? (s.value != null ? String(s.value) : undefined);
  return String(s);
};

/** Parse an ESPN schedule/event list into games from our team's perspective. */
export function parseEspnEvents(events: any[], teamId: string): EspnGame[] {
  const out: EspnGame[] = [];
  for (const e of events ?? []) {
    const c = e?.competitions?.[0];
    if (!c) continue;
    const comps: any[] = c.competitors ?? [];
    const us = comps.find((x) => String(x?.team?.id ?? x?.id) === teamId);
    const them = comps.find((x) => x !== us);
    if (!us) continue;
    const completed = !!c.status?.type?.completed;
    const g: EspnGame = {
      eventId: String(e.id),
      date: e.date ?? c.date,
      opponent: them?.team?.displayName ?? them?.team?.shortDisplayName ?? "TBD",
      homeAway: c.neutralSite ? "neutral" : us.homeAway === "home" ? "home" : "away",
      competition: e.league?.abbreviation ?? e.seasonType?.name ?? e.season?.displayName,
      status: c.status?.type?.detail ?? c.status?.type?.description,
    };
    if (completed) {
      const a = scoreVal(us.score);
      const b = scoreVal(them?.score);
      if (a != null && b != null) {
        g.score = `${a}-${b}`;
        const na = Number(a);
        const nb = Number(b);
        const res = us.winner === true ? "W" : them?.winner === true ? "L" : na > nb ? "W" : na < nb ? "L" : "D";
        g.result = `${res} ${a}-${b}`;
      }
    }
    out.push(g);
  }
  return out;
}

function parseRoster(json: any) {
  const groups: any[] = json?.athletes ?? [];
  const flat: any[] = groups.length && Array.isArray(groups[0]?.items) ? groups.flatMap((g) => g.items ?? []) : groups;
  return flat.map((a) => ({
    name: a.fullName ?? a.displayName,
    position: a.position?.abbreviation ?? a.position?.name,
    number: a.jersey,
    status: a.injuries?.[0]?.status ?? a.status?.name ?? a.status?.type,
  }));
}

function parseInjury(j: any) {
  return {
    player: j.athlete?.displayName ?? j.athlete?.fullName ?? "Unknown",
    position: j.athlete?.position?.abbreviation,
    status: j.status ?? j.type?.description ?? "unknown",
    injury: [j.details?.type, j.details?.detail && j.details.detail !== "Not Specified" ? j.details.detail : undefined, j.details?.side && j.details.side !== "Not Specified" ? j.details.side : undefined]
      .filter(Boolean)
      .join(" - ") || (j.shortComment ? String(j.shortComment).slice(0, 200) : undefined),
    expectedReturn: j.details?.returnDate,
    updated: j.date,
    comment: j.longComment && j.longComment !== j.shortComment ? String(j.longComment).slice(0, 300) : undefined,
  };
}

export const espnWorker: Worker = {
  id: "espn",
  kind: "collector",
  label: "ESPN",
  description: "ESPN public API: record, standing, roster, schedule/results, news, injuries",
  async run(ctx) {
    const { req, signal, log } = ctx;
    const sources: SourceRef[] = [];
    const get = async (url: string, timeoutMs = 15000) => {
      const j = await fetchJson(url, { signal, timeoutMs });
      sources.push({ url, fetchedAt: nowIso() });
      return j;
    };

    log(`Resolving "${req.team}" on ESPN...`);
    let team: ResolvedTeam | null;
    try {
      team = await resolveEspnTeam(req, { signal, log });
    } catch (e) {
      return { ok: false, error: `ESPN team lookup failed: ${errMsg(e)}`, data: null, sources };
    }
    if (!team) return { ok: false, error: `Team "${req.team}" not found on ESPN for sport ${req.sport}${req.league ? `/${req.league}` : ""}`, data: null, sources };
    log(`Matched ${team.displayName} (${team.sport}/${team.league}, id ${team.teamId}, score ${team.score.toFixed(0)})`);

    const { base, teamId } = team;
    if (team.alternatives?.length) log(`Ambiguous name: also matched ${team.alternatives.join(", ")}`);
    const isSoccer = team.sport === "soccer";
    const schedUrls = espnScheduleUrls(team);
    log("Fetching team detail, roster, schedule, news, injuries...");
    const [detail, roster, sched, fixtures, news, leagueInj] = await Promise.all([
      soft(get(`${base}/teams/${teamId}`), "team detail", log),
      soft(get(`${base}/teams/${teamId}/roster`), "roster", log),
      soft(get(schedUrls.results), "schedule", log),
      schedUrls.fixtures ? soft(get(schedUrls.fixtures), "fixtures", log) : Promise.resolve(undefined),
      soft(get(`${base}/news?team=${teamId}&limit=25`), "news", log),
      soft(get(`${base}/injuries`, 30000), "league injuries", log),
    ]);

    const t = (detail as any)?.team ?? {};
    const recordItems: any[] = t.record?.items ?? [];
    const rawRecord: string | undefined = recordItems.find((i) => i.type === "total")?.summary ?? recordItems[0]?.summary;
    // ESPN soccer summaries are wins-draws-losses ("11-4-1"); label them so they
    // aren't misread as W-L-T.
    let record = isSoccer && rawRecord && /^\d+-\d+-\d+$/.test(rawRecord) ? `W-D-L ${rawRecord}` : rawRecord;
    const recordSplits = Object.fromEntries(recordItems.filter((i) => i.summary).map((i) => [i.type ?? i.description, i.summary]));
    const venueObj = t.franchise?.venue ?? t.venue;
    const venue = venueObj?.fullName
      ? [venueObj.fullName, [venueObj.address?.city, venueObj.address?.state].filter(Boolean).join(", ")].filter(Boolean).join(" - ")
      : undefined;
    const c0 = (roster as any)?.coach?.[0];
    // ESPN's soccer coach field is often stale; only trust it for US sports.
    const coach = !isSoccer && c0 ? `${c0.firstName ?? ""} ${c0.lastName ?? ""}`.trim() : undefined;

    const rosterList = roster ? parseRoster(roster) : [];

    // Schedule: merge results + fixtures, dedupe by event id, sort by date.
    const byId = new Map<string, EspnGame>();
    const extra: any[] = [];
    let prevSeasonYear: number | undefined;
    if (!isSoccer && sched) {
      // The default schedule only covers ESPN's "requested" season type:
      // off-season returns next season's (unplayed) schedule, and the
      // postseason returns playoff games only. Backfill completed games.
      const rs = (sched as any).requestedSeason;
      const year = Number(rs?.year);
      const hasResults = parseEspnEvents((sched as any).events, teamId).some((g) => g.result);
      const url = schedUrls.results;
      if (Number.isFinite(year) && Number(rs?.type) === 3) {
        extra.push(await soft(get(`${url}?season=${year}&seasontype=2`), "regular-season schedule", log));
      } else if (Number.isFinite(year) && !hasResults) {
        log("No completed games in current schedule (off-season?) - fetching previous season");
        prevSeasonYear = year - 1;
        extra.push(
          ...(await Promise.all([
            soft(get(`${url}?season=${year - 1}&seasontype=2`), "previous-season schedule", log),
            soft(get(`${url}?season=${year - 1}&seasontype=3`), "previous postseason schedule", log),
          ])),
        );
      }
    }
    for (const src of [sched, fixtures, ...extra]) for (const g of parseEspnEvents((src as any)?.events, teamId)) byId.set(g.eventId, g);
    const games = [...byId.values()].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    if (!record && prevSeasonYear != null && extra[0]) {
      // Off-season: ESPN drops the record; derive last regular season's from its full schedule.
      const reg = parseEspnEvents((extra[0] as any)?.events, teamId).filter((g) => g.result);
      const w = reg.filter((g) => g.result!.startsWith("W")).length;
      const l = reg.filter((g) => g.result!.startsWith("L")).length;
      const d = reg.length - w - l;
      if (reg.length) record = `${w}-${l}${d ? `-${d}` : ""} (${prevSeasonYear} regular season, off-season now)`;
    }
    const recentGames = games.filter((g) => g.result).slice(-10).reverse();
    const upcomingGames = games.filter((g) => !g.result && Date.parse(g.date) > Date.now() - 6 * 3600e3).slice(0, 10);
    const nextEventId: string | undefined = upcomingGames[0]?.eventId ?? t.nextEvent?.[0]?.id;

    const articles: any[] = (news as any)?.articles ?? [];
    const tagged = (a: any) => (a.categories ?? []).some((c: any) => c.type === "team" && String(c.teamId ?? c.team?.id) === teamId);
    const mapArticle = (a: any) => ({
      title: a.headline,
      url: a.links?.web?.href ?? a.links?.mobile?.href,
      published: a.published,
      summary: a.description,
      teamTagged: tagged(a),
    });
    // ESPN's team news feed mixes in league-wide stories; prefer team-tagged ones.
    const teamArticles = articles.filter(tagged);
    const newsList = (teamArticles.length >= 3 ? teamArticles : articles).map(mapArticle);

    // Injuries: league-wide endpoint filtered to our team, then fall back to
    // roster injury flags, then to the next game's summary.
    let injuries: ReturnType<typeof parseInjury>[] = [];
    const teamInj = ((leagueInj as any)?.injuries ?? []).find((x: any) => String(x.id) === teamId);
    // ESPN's injury feed also carries plain player-news blurbs with status
    // "Active" (e.g. "X caught one pass..."); those aren't injuries.
    const isInjury = (j: any) => !/^active$/i.test(String(j?.status ?? "").trim());
    if (teamInj?.injuries?.length) injuries = teamInj.injuries.filter(isInjury).map(parseInjury);
    if (!injuries.length && roster) {
      const groups: any[] = (roster as any).athletes ?? [];
      const flat: any[] = groups.length && Array.isArray(groups[0]?.items) ? groups.flatMap((g) => g.items ?? []) : groups;
      injuries = flat
        .filter((a) => a.injuries?.length)
        .map((a) => parseInjury({ ...a.injuries[0], athlete: { displayName: a.fullName, position: a.position } }));
    }
    if (!injuries.length && nextEventId) {
      const summ: any = await soft(get(`${base}/summary?event=${nextEventId}`), "next-game summary (injuries)", log);
      const entry = (summ?.injuries ?? []).find((x: any) => String(x.team?.id) === teamId);
      if (entry?.injuries?.length) injuries = entry.injuries.filter(isInjury).map(parseInjury);
    }

    const data = {
      teamId,
      sport: team.sport,
      league: team.league,
      displayName: t.displayName ?? team.displayName,
      ...(team.alternatives?.length ? { ambiguousMatch: `"${req.team}" also matched: ${team.alternatives.join(", ")}` } : {}),
      abbreviation: t.abbreviation ?? team.abbreviation,
      record,
      recordSplits,
      standing: t.standingSummary,
      venue,
      coach,
      nextEventId,
      roster: rosterList,
      recentGames,
      upcomingGames,
      news: newsList,
      injuries,
    };
    log(
      `ESPN: record ${record ?? "?"}, ${rosterList.length} players, ${recentGames.length} recent / ${upcomingGames.length} upcoming games, ${newsList.length} news, ${injuries.length} injuries`,
    );
    const anything = detail || roster || sched || news;
    return {
      ok: !!anything,
      error: anything ? undefined : "All ESPN sub-requests failed",
      data,
      sources: [{ title: `ESPN - ${data.displayName}`, url: team.raw?.links?.[0]?.href ?? base, fetchedAt: nowIso() }, ...sources],
    };
  },
};

export default espnWorker;
