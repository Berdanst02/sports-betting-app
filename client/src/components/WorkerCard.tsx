import { useEffect, useRef, useState } from "react";
import type { WorkerState } from "../hooks/useHarvestStream";
import { formatDuration } from "../util";
import { KindBadge, StatusPill } from "./Chip";

function useNow(active: boolean, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}

interface Props {
  worker: WorkerState;
  onOpen: (w: WorkerState) => void;
}

export function WorkerCard({ worker: w, onOpen }: Props) {
  const running = w.status === "running";
  const now = useNow(running);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [w.logs.length]);

  const elapsed = w.startedAt ? (w.finishedAt ?? (running ? now : w.startedAt)) - w.startedAt : undefined;
  const clickable = !!w.result || w.status === "done" || w.status === "error";
  const usage = w.result?.usage;
  const sources = Array.isArray(w.result?.sources) ? w.result!.sources.length : 0;

  return (
    <div
      className={`worker-card status-${w.status} kind-${w.kind} ${clickable ? "clickable" : ""}`}
      onClick={clickable ? () => onOpen(w) : undefined}
      onKeyDown={clickable ? (e) => (e.key === "Enter" || e.key === " ") && onOpen(w) : undefined}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
    >
      {running && <div className="card-scan" aria-hidden />}
      <div className="worker-card-head">
        <div className="worker-card-title">
          <span className="worker-card-label">{w.label}</span>
          <KindBadge kind={w.kind} />
        </div>
        <StatusPill status={w.status} />
      </div>
      {w.description && <div className="worker-card-desc">{w.description}</div>}

      <div className="worker-log" ref={logRef} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}>
        {w.logs.length === 0 ? (
          <div className="log-empty">{w.status === "queued" ? "waiting for dispatch..." : w.status === "skipped" ? w.error || "skipped" : "no log output"}</div>
        ) : (
          w.logs.map((l, i) => (
            <div key={i} className="log-line">
              <span className="log-caret">›</span>
              {l.msg}
            </div>
          ))
        )}
        {running && <div className="log-line log-cursor">▍</div>}
      </div>

      {w.error && w.status === "error" && <div className="worker-card-error" title={w.error}>{w.error}</div>}

      <div className="worker-card-foot">
        <span className="mono">{elapsed !== undefined ? formatDuration(elapsed) : "--"}</span>
        {usage && (
          <span className="muted small" title="input / output tokens">
            {(usage.inputTokens ?? 0).toLocaleString()} in · {(usage.outputTokens ?? 0).toLocaleString()} out · {usage.webSearches ?? 0} searches
          </span>
        )}
        {!usage && sources > 0 && <span className="muted small">{sources} sources</span>}
        {clickable && <span className="open-hint">details →</span>}
      </div>
    </div>
  );
}
