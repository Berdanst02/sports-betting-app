import { useMemo, useState } from "react";
import type { Player } from "../../types";
import { str, statusTone } from "../../util";
import { Chip } from "../Chip";
import { Empty } from "./common";

export function RosterTab({ roster }: { roster: Player[] }) {
  const [q, setQ] = useState("");
  const [pos, setPos] = useState("");

  const positions = useMemo(
    () => [...new Set(roster.map((p) => str(p?.position).trim()).filter(Boolean))].sort(),
    [roster],
  );

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return roster.filter((p) => {
      if (!p) return false;
      if (pos && str(p.position).trim() !== pos) return false;
      if (!needle) return true;
      return [p.name, p.position, p.number, p.status, p.notes].some((f) => str(f).toLowerCase().includes(needle));
    });
  }, [roster, q, pos]);

  if (!roster.length) return <Empty>No roster data was collected.</Empty>;

  return (
    <div>
      <div className="table-toolbar">
        <input className="search" placeholder="Filter by name, position, status..." value={q} onChange={(e) => setQ(e.target.value)} />
        {positions.length > 1 && (
          <select value={pos} onChange={(e) => setPos(e.target.value)}>
            <option value="">All positions</option>
            {positions.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}
        <span className="muted small">
          {rows.length} of {roster.length}
        </span>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
              <th>Pos</th>
              <th>Status</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p, i) => (
              <tr key={`${p.name}-${i}`}>
                <td className="mono muted">{str(p.number)}</td>
                <td className="strong">{str(p.name) || "Unknown"}</td>
                <td>{str(p.position)}</td>
                <td>{p.status ? <Chip tone={statusTone(p.status)}>{str(p.status)}</Chip> : <span className="muted">--</span>}</td>
                <td className="muted">{str(p.notes)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="muted center">
                  No players match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
