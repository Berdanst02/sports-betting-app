import type { BettingLine, TeamDossier } from "../../types";
import { arr, str } from "../../util";
import { Markdown } from "../Markdown";
import { BulletList, Empty, Section } from "./common";

export function BettingTab({ betting }: { betting: TeamDossier["betting"] | undefined }) {
  const lines = arr<BettingLine>(betting?.lines).filter(Boolean);
  const trends = arr<string>(betting?.trends).map(str);
  const notes = str(betting?.marketNotes);

  return (
    <div className="betting">
      <div className="disclaimer">Lines are harvested from public sources and may be stale. Verify with your book before acting.</div>
      <Section title="Lines" count={lines.length}>
        {lines.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Game</th>
                  <th>Book</th>
                  <th>Spread</th>
                  <th>Moneyline</th>
                  <th>Total</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i}>
                    <td className="strong">{str(l.game)}</td>
                    <td>{str(l.book)}</td>
                    <td className="mono">{str(l.spread) || "--"}</td>
                    <td className="mono">{str(l.moneyline) || "--"}</td>
                    <td className="mono">{str(l.total) || "--"}</td>
                    <td className="muted">{str(l.notes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No betting lines found.</Empty>
        )}
      </Section>
      <div className="two-col">
        <Section title="Trends" count={trends.filter(Boolean).length}>
          <BulletList items={trends} empty="No trends reported." />
        </Section>
        <Section title="Market notes">{notes.trim() ? <Markdown text={notes} /> : <Empty>No market notes.</Empty>}</Section>
      </div>
    </div>
  );
}
