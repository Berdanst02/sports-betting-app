// TheSportsDB free API (test key "123"): team profile, last/next events,
// players. Free tier limits some endpoints; everything is best-effort.

import { fetchJson, nowIso } from "../http.js";
import type { SourceRef, Sport, Worker } from "../types.js";
import { errMsg, norm, soft } from "./espnShared.js";

const BASE = "https://www.thesportsdb.com/api/v1/json/123";

const SPORT_NAMES: Record<Sport, string[]> = {
  football: ["american football"],
  basketball: ["basketball"],
  baseball: ["baseball"],
  hockey: ["ice hockey"],
  soccer: ["soccer"],
  other: [],
};

const trim = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, "") + "..." : t || undefined;
};

const url = (s: unknown) => {
  const v = String(s ?? "").trim();
  if (!v) return undefined;
  return /^https?:\/\//.test(v) ? v : `https://${v}`;
};

function mapEvent(e: any) {
  const hs = e.intHomeScore;
  const as = e.intAwayScore;
  return {
    id: e.idEvent,
    event: e.strEvent,
    date: e.strTimestamp ?? (e.dateEvent ? `${e.dateEvent}${e.strTime ? `T${e.strTime}` : ""}` : undefined),
    league: e.strLeague,
    season: e.strSeason,
    round: e.intRound,
    home: e.strHomeTeam,
    away: e.strAwayTeam,
    score: hs != null && as != null ? `${hs}-${as}` : undefined,
    venue: e.strVenue || undefined,
    status: e.strStatus || undefined,
  };
}

export const thesportsdbWorker: Worker = {
  id: "thesportsdb",
  kind: "collector",
  label: "TheSportsDB",
  description: "Team profile (stadium, founded, description, socials) and last/next events",
  async run(ctx) {
    const { req, signal, log } = ctx;
    const sources: SourceRef[] = [];
    const get = async (u: string) => {
      const j = await fetchJson(u, { signal });
      sources.push({ url: u, fetchedAt: nowIso() });
      return j;
    };

    const wanted = SPORT_NAMES[req.sport] ?? [];
    const pick = (teams: any[]) => {
      const sportOk = teams.filter((t) => !wanted.length || wanted.includes(norm(t.strSport)));
      const q = norm(req.team);
      return (
        sportOk.find((t) => norm(t.strTeam) === q) ??
        sportOk.find((t) => norm(t.strTeamAlternate).split(" ").join(" ").includes(q)) ??
        sportOk[0]
      );
    };

    let team: any;
    try {
      const queries = [req.team];
      const words = req.team.trim().split(/\s+/);
      if (words.length > 1) queries.push(words[words.length - 1]);
      for (const q of queries) {
        log(`Searching TheSportsDB for "${q}"...`);
        const j: any = await get(`${BASE}/searchteams.php?t=${encodeURIComponent(q)}`);
        team = pick(j?.teams ?? []);
        if (team) break;
      }
    } catch (e) {
      return { ok: false, error: `TheSportsDB search failed: ${errMsg(e)}`, data: null, sources };
    }
    if (!team) return { ok: false, error: `Team "${req.team}" not found on TheSportsDB`, data: null, sources };
    log(`Matched ${team.strTeam} (${team.strLeague}, id ${team.idTeam}); fetching events & players...`);

    const id = team.idTeam;
    const [last, next, players] = await Promise.all([
      soft(get(`${BASE}/eventslast.php?id=${id}`), "eventslast (free tier may rate-limit)", log),
      soft(get(`${BASE}/eventsnext.php?id=${id}`), "eventsnext", log),
      soft(get(`${BASE}/lookup_all_players.php?id=${id}`), "players", log),
    ]);

    const lastEvents = (((last as any)?.results ?? []) as any[]).map(mapEvent);
    const nextEvents = (((next as any)?.events ?? []) as any[]).map(mapEvent);
    const playerList = (((players as any)?.player ?? []) as any[]).map((p) => ({
      name: p.strPlayer,
      position: p.strPosition || undefined,
      number: p.strNumber || undefined,
      nationality: p.strNationality || undefined,
      status: p.strStatus || undefined,
    }));

    const data = {
      teamId: id,
      name: team.strTeam,
      alternateNames: team.strTeamAlternate || undefined,
      shortName: team.strTeamShort || undefined,
      sport: team.strSport,
      league: team.strLeague,
      otherCompetitions: [2, 3, 4, 5, 6, 7].map((n) => team[`strLeague${n}`]).filter(Boolean),
      country: team.strCountry,
      location: team.strLocation || undefined,
      stadium: team.strStadium || undefined,
      stadiumCapacity: team.intStadiumCapacity || undefined,
      formedYear: team.intFormedYear || undefined,
      keywords: team.strKeywords || undefined,
      description: trim(team.strDescriptionEN, 800),
      badge: team.strBadge || undefined,
      socials: {
        website: url(team.strWebsite),
        facebook: url(team.strFacebook),
        twitter: url(team.strTwitter),
        instagram: url(team.strInstagram),
        youtube: url(team.strYoutube),
      },
      espnId: team.idESPN || undefined,
      lastEvents,
      nextEvents,
      players: playerList,
      warnings: [!last && "last events unavailable", !next && "next events unavailable", !players && "players unavailable"].filter(Boolean),
      notes: "Free API key: event and player lists are truncated (typically last/next 1-5 events, partial player list).",
    };
    log(`TheSportsDB: ${lastEvents.length} last, ${nextEvents.length} next events, ${playerList.length} players`);
    return { ok: true, data, sources };
  },
};

export default thesportsdbWorker;
