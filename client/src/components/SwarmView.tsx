import type { SwarmState, WorkerState } from "../hooks/useHarvestStream";
import { WorkerCard } from "./WorkerCard";

interface Props {
  state: SwarmState;
  title: string;
  subtitle?: string;
  /** Text on the connector above the synthesizer row. */
  mergeLabel?: string;
  /** Text shown before any worker reports in. */
  waitingLabel?: string;
  onOpen: (w: WorkerState) => void;
}

export function SwarmView({ state, title, subtitle, mergeLabel = "all findings merge into", waitingLabel = "Waiting for the swarm to report in...", onOpen }: Props) {
  const total = state.workers.length;
  const finished = state.workers.filter((w) => w.status === "done" || w.status === "error" || w.status === "skipped").length;
  const running = state.workers.filter((w) => w.status === "running").length;
  const errors = state.workers.filter((w) => w.status === "error").length;
  const pct = total ? Math.round((finished / total) * 100) : 0;
  const live = state.status === "running";

  const nonSynth = state.workers.filter((w) => w.kind !== "synthesizer");
  const synth = state.workers.filter((w) => w.kind === "synthesizer");

  let conn: string | null = null;
  if (live && state.connection === "connecting") conn = "connecting...";
  else if (live && state.connection === "reconnecting") conn = "connection lost, reconnecting...";

  return (
    <section className="panel swarm">
      <div className="panel-head">
        <div>
          <h2>
            {live && <span className="live-dot" />} {title}
          </h2>
          {subtitle && <p className="muted">{subtitle}</p>}
        </div>
        <div className="swarm-stats">
          <div className="stat-mini">
            <span className="stat-mini-val">{running}</span>
            <span className="stat-mini-lbl">running</span>
          </div>
          <div className="stat-mini">
            <span className="stat-mini-val">
              {finished}/{total}
            </span>
            <span className="stat-mini-lbl">finished</span>
          </div>
          <div className={`stat-mini ${errors ? "bad" : ""}`}>
            <span className="stat-mini-val">{errors}</span>
            <span className="stat-mini-lbl">errors</span>
          </div>
        </div>
      </div>

      <div className={`progress ${live ? "live" : ""}`}>
        <div className="progress-bar" style={{ width: `${live ? Math.max(pct, 3) : 100}%` }} />
      </div>
      <div className="progress-meta">
        <span>{live ? `${pct}% complete` : state.status === "error" ? "Finished with errors" : "Complete"}</span>
        {conn && <span className="warn-text">{conn}</span>}
      </div>

      {state.error && <div className="alert alert-error">{state.error}</div>}

      {total === 0 ? (
        <div className="empty-state">
          <span className="spinner" /> {waitingLabel}
        </div>
      ) : (
        <>
          <div className="worker-grid">
            {nonSynth.map((w) => (
              <WorkerCard key={w.id} worker={w} onOpen={onOpen} />
            ))}
          </div>
          {synth.length > 0 && (
            <div className="synth-row">
              <div className="synth-connector" aria-hidden>
                <span /> {mergeLabel} <span />
              </div>
              {synth.map((w) => (
                <WorkerCard key={w.id} worker={w} onOpen={onOpen} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
