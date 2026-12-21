import { useState } from "react";
import type { BetCandidate, Parlay } from "../../betTypes";
import { arr } from "../../util";
import { Chip } from "../Chip";
import { Empty, Section } from "../dossier/common";
import { VerdictChip } from "./BetBits";
import { american, bookLabel, decOf, evTone, marketLabel, money, pct, selectionText, signedPct, startTime } from "./betUtil";

function parlayDecimal(p: Parlay): number {
  if (typeof p.decimalOdds === "number" && p.decimalOdds > 1) return p.decimalOdds;
  return arr<BetCandidate>(p.legs).reduce((acc, l) => acc * (decOf(l) || 1), 1);
}

/** American odds the way sportsbooks print a parlay: rounded DOWN (2.157 → +115, not +116). */
function bookAmerican(dec: number, fallback: number): number {
  if (!Number.isFinite(dec) || dec <= 1) return fallback;
  return dec >= 2 ? Math.floor((dec - 1) * 100 + 1e-9) : -Math.ceil(100 / (dec - 1) - 1e-9);
}

function ParlayCard({ p, rank }: { p: Parlay; rank: number }) {
  const dec = parlayDecimal(p);
  const legs = arr<BetCandidate>(p.legs);
  const notes = arr<string>(p.notes);
  const [stake, setStake] = useState<number>(() => (p.stake > 0 ? Math.round(p.stake * 100) / 100 : 10));
  const s = Number.isFinite(stake) && stake > 0 ? stake : 0;
  const payout = s * dec;
  const toWin = Math.max(0, payout - s);
  // Average result per bet over many repeats: stake × EV (negative = you lose this much on average).
  const expected = s * (Number.isFinite(p.ev) ? p.ev : 0);

  return (
    <article className="parlay-card">
      <header className="parlay-head">
        <div className="row-gap">
          <span className="rank-badge">#{rank}</span>
          <span className="strong">{legs.length}-leg parlay</span>
        </div>
        <span className="parlay-odds mono">{american(bookAmerican(dec, p.americanOdds))}</span>
      </header>

      <ol className="leg-list">
        {legs.map((l) => (
          <li key={l.id} className="leg">
            <div className="leg-main">
              <span className="strong">{selectionText(l)}</span>
              <span className="mono small">{american(l.americanOdds)}</span>
            </div>
            <div className="leg-sub muted small">
              <span>{l.game}</span>
              <span>{marketLabel(l.market)}</span>
              <span>{startTime(l.commence)}</span>
              <span>fair {pct(l.fairProb)}</span>
              {l.ai && <VerdictChip ai={l.ai} />}
            </div>
          </li>
        ))}
      </ol>

      <div className="parlay-stats">
        <div>
          <label>Hit prob.</label>
          <span className="mono">{pct(p.prob)}</span>
        </div>
        <div>
          <label>EV</label>
          <span>
            <Chip tone={evTone(p.ev)}>{signedPct(p.ev)}</Chip>
          </span>
        </div>
        <div>
          <label>Suggested stake</label>
          <span className="mono">{money(p.stake)}</span>
        </div>
        <div>
          <label>Decimal</label>
          <span className="mono">{Number.isFinite(dec) ? dec.toFixed(2) : "--"}</span>
        </div>
      </div>

      <div className="payout-calc">
        <label className="field">
          <span>Stake ($)</span>
          <input type="number" min={0} step="any" value={Number.isFinite(stake) ? stake : ""} onChange={(e) => setStake(Number(e.target.value))} />
        </label>
        <div className="payout-out">
          <label>To win</label>
          <span className="mono strong">{money(toWin)}</span>
          <span className="muted small">total payout {money(payout)} if it hits</span>
        </div>
      </div>
      <p className="muted small" title="Hit probability × payout − stake. What this bet averages per play over many repeats.">
        Expected profit: <span className={`mono ${expected < 0 ? "exp-neg" : "exp-pos"}`}>{expected < 0 ? "−" : "+"}{money(Math.abs(expected))}</span> per {money(s)} bet
        ({pct(p.prob)} to win {money(toWin)}, {pct(1 - p.prob)} to lose {money(s)})
      </p>

      {notes.length > 0 && (
        <ul className="d-bullets compact">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </article>
  );
}

export function ParlaysTab({ bestValue, safest }: { bestValue: Parlay[]; safest: Parlay[] }) {
  const bv = arr<Parlay>(bestValue).filter(Boolean);
  const sf = arr<Parlay>(safest).filter(Boolean);
  return (
    <div>
      <div className="disclaimer">
        Parlays multiply the book's margin on every leg. Legs come from different games and are treated as independent; correlated outcomes are not modeled. Keep stakes
        small.
      </div>
      <Section title="Best value" count={bv.length} tone="good">
        {bv.length ? (
          <div className="parlay-grid">
            {bv.map((p, i) => (
              <ParlayCard key={p.id} p={p} rank={i + 1} />
            ))}
          </div>
        ) : (
          <Empty>No +EV parlay could be built — there weren't enough independent +EV legs. That's fine; singles are usually the better bet.</Empty>
        )}
      </Section>
      <Section title="Safest" count={sf.length}>
        {sf.length ? (
          <div className="parlay-grid">
            {sf.map((p, i) => (
              <ParlayCard key={p.id} p={p} rank={i + 1} />
            ))}
          </div>
        ) : (
          <Empty>No high-probability parlay with a meaningful payout (+100 or better) was found.</Empty>
        )}
      </Section>
      <p className="muted small">Book shown per leg: {[...new Set([...bv, ...sf].flatMap((p) => arr<BetCandidate>(p.legs).map((l) => bookLabel(l.book))))].join(", ") || "--"}</p>
    </div>
  );
}
