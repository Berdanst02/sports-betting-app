import type { Injury } from "../../types";
import { isSafeUrl, str, statusTone } from "../../util";
import { Chip } from "../Chip";
import { Empty } from "./common";

const RANK: Record<string, number> = { red: 0, orange: 1, yellow: 2, blue: 3, gray: 4, green: 5 };

export function InjuriesTab({ injuries }: { injuries: Injury[] }) {
  const rows = injuries.filter(Boolean).slice().sort((a, b) => RANK[statusTone(a.status)] - RANK[statusTone(b.status)]);
  if (!rows.length) return <Empty>No injuries reported. That may mean a clean bill of health, or that no source had data.</Empty>;

  const counts = rows.reduce<Record<string, number>>((acc, r) => {
    const t = statusTone(r.status);
    acc[t] = (acc[t] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div>
      <div className="injury-summary">
        {counts.red ? <Chip tone="red">{counts.red} out / IR</Chip> : null}
        {counts.orange ? <Chip tone="orange">{counts.orange} doubtful</Chip> : null}
        {counts.yellow ? <Chip tone="yellow">{counts.yellow} questionable</Chip> : null}
        {counts.blue ? <Chip tone="blue">{counts.blue} day-to-day</Chip> : null}
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Player</th>
              <th>Pos</th>
              <th>Injury</th>
              <th>Status</th>
              <th>Expected return</th>
              <th>Updated</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.player}-${i}`}>
                <td className="strong">{str(r.player) || "Unknown"}</td>
                <td>{str(r.position)}</td>
                <td>{str(r.injury)}</td>
                <td>
                  <Chip tone={statusTone(r.status)}>{str(r.status) || "unknown"}</Chip>
                </td>
                <td>{str(r.expectedReturn)}</td>
                <td className="muted">{str(r.updated)}</td>
                <td className="muted">
                  {isSafeUrl(r.source) ? (
                    <a href={r.source} target="_blank" rel="noreferrer noopener">
                      link
                    </a>
                  ) : (
                    str(r.source)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
