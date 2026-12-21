import { useEffect } from "react";
import type { WorkerState } from "../hooks/useHarvestStream";
import { formatDate, formatDuration, hostOf, isSafeUrl } from "../util";
import { KindBadge, StatusPill } from "./Chip";
import { JsonView } from "./JsonView";
import { Markdown } from "./Markdown";

export function ResultDrawer({ worker, onClose }: { worker: WorkerState | null; onClose: () => void }) {
  useEffect(() => {
    if (!worker) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [worker, onClose]);

  if (!worker) return null;
  const r = worker.result;
  const sources = Array.isArray(r?.sources) ? r!.sources.filter((s) => s && isSafeUrl(s.url)) : [];
  const elapsed = worker.startedAt && worker.finishedAt ? worker.finishedAt - worker.startedAt : undefined;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`${worker.label} result`}>
        <div className="drawer-head">
          <div>
            <div className="drawer-title">{worker.label}</div>
            <div className="drawer-badges">
              <KindBadge kind={worker.kind} />
              <StatusPill status={worker.status} />
              {elapsed !== undefined && <span className="muted small mono">{formatDuration(elapsed)}</span>}
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="drawer-body">
          {worker.description && <p className="muted">{worker.description}</p>}
          {(r?.error || worker.error) && <div className="alert alert-error">{r?.error || worker.error}</div>}

          {r?.usage && (
            <div className="usage-row">
              <div className="usage-tile">
                <span>{(r.usage.inputTokens ?? 0).toLocaleString()}</span>
                <label>input tokens</label>
              </div>
              <div className="usage-tile">
                <span>{(r.usage.outputTokens ?? 0).toLocaleString()}</span>
                <label>output tokens</label>
              </div>
              <div className="usage-tile">
                <span>{r.usage.webSearches ?? 0}</span>
                <label>web searches</label>
              </div>
            </div>
          )}

          {r?.report && (
            <section className="drawer-section">
              <h3>Report</h3>
              <Markdown text={r.report} className="report" />
            </section>
          )}

          {r && r.data !== undefined && r.data !== null && (
            <section className="drawer-section">
              <h3>Structured data</h3>
              <JsonView value={r.data} />
            </section>
          )}

          {sources.length > 0 && (
            <section className="drawer-section">
              <h3>Sources ({sources.length})</h3>
              <ul className="source-list">
                {sources.map((s, i) => (
                  <li key={i}>
                    <a href={s.url} target="_blank" rel="noreferrer noopener">
                      {s.title || s.url}
                    </a>
                    <span className="muted small">
                      {hostOf(s.url)}
                      {s.fetchedAt ? ` · ${formatDate(s.fetchedAt)}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {worker.logs.length > 0 && (
            <section className="drawer-section">
              <h3>Log</h3>
              <div className="worker-log worker-log-tall">
                {worker.logs.map((l, i) => (
                  <div key={i} className="log-line">
                    <span className="log-caret">›</span>
                    {l.msg}
                  </div>
                ))}
              </div>
            </section>
          )}

          {!r && worker.logs.length === 0 && <div className="muted">No result recorded for this worker.</div>}
        </div>
      </aside>
    </div>
  );
}
