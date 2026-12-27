import type { Game } from "../../types";
import { formatDay, resultTone, str } from "../../util";
import { Chip } from "../Chip";
import { Empty, Section } from "./common";

function HA({ v }: { v?: string }) {
  if (v === "home") return <span className="ha ha-home">vs</span>;
  if (v === "away") return <span className="ha ha-away">@</span>;
  if (v === "neutral") return <span className="ha">N</span>;
  return <span className="ha">vs</span>;
}

function GameRow({ g, upcoming }: { g: Game; upcoming?: boolean }) {
  const result = str(g.result) || str(g.score);
  return (
    <div className="game-row">
      <div className="game-date">{formatDay(str(g.date)) || "TBD"}</div>
      <div className="game-opp">
        <HA v={g.homeAway} /> <span className="strong">{str(g.opponent) || "TBD"}</span>
        {g.competition && <span className="muted small"> · {str(g.competition)}</span>}
      </div>
      <div className="game-result">
        {upcoming || !result ? (
          <Chip tone="blue">upcoming</Chip>
        ) : (
          <Chip tone={resultTone(result)}>{result}{str(g.score) && str(g.result) && !str(g.result).includes(str(g.score)) ? ` (${str(g.score)})` : ""}</Chip>
        )}
      </div>
    </div>
  );
}

export function GamesTab({ recent, upcoming }: { recent: Game[]; upcoming: Game[] }) {
  const r = recent.filter(Boolean);
  const u = upcoming.filter(Boolean);
  const wins = r.filter((g) => resultTone(str(g.result)) === "green").length;
  const losses = r.filter((g) => resultTone(str(g.result)) === "red").length;

  return (
    <div className="two-col">
      <Section title="Upcoming" count={u.length}>
        {u.length ? u.map((g, i) => <GameRow key={i} g={g} upcoming />) : <Empty>No upcoming games found.</Empty>}
      </Section>
      <Section title="Recent results" count={r.length}>
        {r.length > 0 && (
          <div className="form-strip">
            {r.slice(0, 10).map((g, i) => {
              const t = resultTone(str(g.result));
              return (
                <span key={i} className={`form-pip form-${t}`} title={`${str(g.result)} vs ${str(g.opponent)}`}>
                  {t === "green" ? "W" : t === "red" ? "L" : "-"}
                </span>
              );
            })}
            <span className="muted small">
              {wins}-{losses} in last {r.length}
            </span>
          </div>
        )}
        {r.length ? r.map((g, i) => <GameRow key={i} g={g} />) : <Empty>No recent results found.</Empty>}
      </Section>
    </div>
  );
}
