import type { TeamDossier } from "../../types";
import { arr, str } from "../../util";
import { Markdown } from "../Markdown";
import { BulletList, Section } from "./common";

export function OverviewTab({ d }: { d: TeamDossier }) {
  const facts = [
    { k: "Record", v: str(d.record) },
    { k: "Standing", v: str(d.standing) },
    { k: "Coach", v: str(d.coach) },
    { k: "Venue", v: str(d.venue) },
  ];
  const stats = arr<TeamDossier["keyStats"][number]>(d.keyStats).filter((s) => s && (s.label || s.value));

  return (
    <div className="overview">
      <div className="facts-row">
        {facts.map((f) => (
          <div key={f.k} className="fact">
            <label>{f.k}</label>
            <span className={f.v ? "" : "muted"}>{f.v || "unknown"}</span>
          </div>
        ))}
      </div>

      <Section title="Executive summary">
        {str(d.summary).trim() ? <Markdown text={str(d.summary)} className="summary" /> : <div className="muted">No summary produced.</div>}
      </Section>

      {stats.length > 0 && (
        <Section title="Key stats" count={stats.length}>
          <div className="stat-tiles">
            {stats.map((s, i) => (
              <div key={i} className="stat-tile">
                <span className="stat-value">{str(s.value) || "--"}</span>
                <span className="stat-label">{str(s.label)}</span>
                {s.context && <span className="stat-context">{str(s.context)}</span>}
              </div>
            ))}
          </div>
        </Section>
      )}

      <div className="two-col">
        <Section title="Key insights" count={arr(d.keyInsights).length} tone="good">
          <BulletList items={arr<string>(d.keyInsights).map(str)} empty="No insights listed." />
        </Section>
        <div className="stack">
          <Section title="Source conflicts" count={arr(d.conflicts).length} tone="warn">
            <BulletList items={arr<string>(d.conflicts).map(str)} empty="No conflicts reported." />
          </Section>
          <Section title="Data gaps" count={arr(d.dataGaps).length} tone="bad">
            <BulletList items={arr<string>(d.dataGaps).map(str)} empty="No gaps reported." />
          </Section>
        </div>
      </div>
    </div>
  );
}
