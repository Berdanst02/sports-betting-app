import { isBetSummary, type JobSummary } from "../api";
import { timeAgo } from "../util";
import { Chip } from "./Chip";

interface Props {
  open: boolean;
  jobs: JobSummary[];
  loading: boolean;
  error: string | null;
  activeId: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}

export function HistoryPanel({ open, jobs, loading, error, activeId, onSelect, onRefresh, onClose }: Props) {
  return (
    <>
      <div className={`history-backdrop ${open ? "open" : ""}`} onClick={onClose} />
      <aside className={`history ${open ? "open" : ""}`} aria-hidden={!open}>
        <div className="history-head">
          <h3>History</h3>
          <div className="row-gap">
            <button type="button" className="btn btn-small btn-ghost" onClick={onRefresh} disabled={loading}>
              {loading ? <span className="spinner spinner-sm" /> : "Refresh"}
            </button>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close history">
              ✕
            </button>
          </div>
        </div>
        {error && <div className="alert alert-error">{error}</div>}
        {!error && !loading && jobs.length === 0 && <div className="empty-state small">No runs yet. Launch a harvest or a Bet Lab run.</div>}
        <ul className="history-list">
          {jobs.map((j) => {
            const bet = isBetSummary(j);
            return (
            <li key={j.id}>
              <button type="button" className={`history-item ${activeId === j.id ? "active" : ""}`} onClick={() => onSelect(j.id)}>
                <div className="history-item-top">
                  <span className="history-team">{j.team || (bet ? "Bet Lab" : "Untitled")}</span>
                  <Chip tone={j.status === "done" ? "green" : j.status === "error" ? "red" : "blue"}>
                    {j.status === "running" && <span className="pulse-dot" />}
                    {j.status}
                  </Chip>
                </div>
                <div className="history-item-bot">
                  <span className="row-gap">
                    {bet ? <Chip tone="purple">Bet Lab</Chip> : <Chip tone="teal">Team Intel</Chip>}
                    {!bet && j.sport && <span className="cap">{j.sport}</span>}
                  </span>
                  <span>{timeAgo(j.createdAt)}</span>
                </div>
              </button>
            </li>
            );
          })}
        </ul>
      </aside>
    </>
  );
}
