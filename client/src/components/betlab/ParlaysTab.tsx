import { useState } from "react";
import type { BetCandidate, BetCard, Parlay } from "../../betTypes";
import { arr } from "../../util";
import { Chip } from "../Chip";
import { Empty, Section } from "../dossier/common";
import { BestEvSeenNote, VerdictChip } from "./BetBits";
import { american, bookLabel, decOf, evTone, marketLabel, money, pct, selectionText, signedPct, startTime } from "./betUtil";

function parlayDecimal(p: Parlay): number {
  if (typeof p.decimalOdds === "number" && p.decimalOdds > 1) return p.decimalOdds;
  return arr<BetCandidate>(p.legs).reduce((acc, l) => acc * (decOf(l) || 1), 1);
}

/** American odds the way sportsbooks print a parlay: rounded DOWN (2.157 → +115, not +116). */
function bookAmerican(dec: number, fallback: number): number {
  if (!Number.isFinite(dec) || dec <= 1) return fallback;
  // Snap float noise first: -150 x -500 multiplies to 1.9999999999999998, which is even money (+100), not -100.
  dec = Math.round(dec * 1e9) / 1e9;
  return dec >= 2 ? Math.floor((dec - 1) * 100 + 1e-9) : -Math.ceil(100 / (dec - 1) - 1e-9);
}

function ParlayCard({ p, rank }: { p: Parlay; rank: number }) {
  const dec = parlayDecimal(p);
  const legs = arr<BetCandidate>(p.legs);
  // The server names the book by key ("betmgm"); show its display name ("BetMGM").
  const notes = arr<string>(p.notes).map((n) =>
    typeof n === "string" ? n.replace(/^Every leg is priced at ([a-z0-9_-]+):/, (_, k: string) => `Every leg is priced at ${bookLabel(k)}:`) : n,
  );
  // Raw input text, so the field can be cleared and retyped (a number state would snap "" back to "0").
  const [stakeText, setStakeText] = useState<string>(() => String(p.stake > 0 ? Math.round(p.stake * 100) / 100 : 10));
  const stake = Number(stakeText);
  const s = stakeText.trim() !== "" && Number.isFinite(stake) && stake > 0 ? stake : 0;
  const payout = s * dec;
  const toWin = Math.max(0, payout - s);
  // Average result per bet over many repeats: stake × EV (negative = you lose this much on average).
  // Same formula as the server (ev = prob × decimal − 1); recomputed if an older job lacks ev.
  const ev = Number.isFinite(p.ev) ? p.ev : Number.isFinite(p.prob) && Number.isFinite(dec) ? p.prob * dec - 1 : 0;
  const expected = s * ev;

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
        {legs.map((l, li) => (
          <li key={l.id || li} className="leg">
            <div className="leg-main">
              <span className="strong">{selectionText(l)}</span>
              <span className="mono small nowrap">
                {american(l.americanOdds)} <span className="leg-book">@ {bookLabel(l.book) || "--"}</span>
              </span>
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
          <input type="number" min={0} step="any" value={stakeText} onChange={(e) => setStakeText(e.target.value)} />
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

type Band = NonNullable<Parlay["band"]>;

/** American-odds range of a band below even money, e.g. [1.25, 2) -> "-400 to -101"; undefined at +100 and up (the % already says it). */
function bandAmericanRange(b: Band): string | undefined {
  if (!(b.min > 1) || b.min >= 2) return undefined;
  const lo = american(-Math.round(100 / (b.min - 1)));
  if (b.max === undefined) return `odds ${lo} or better`;
  const hi = b.max > 2 ? Math.round((b.max - 1) * 100) - 1 : -Math.round(100 / (b.max - 1)) - 1;
  return `odds ${lo} to ${american(hi)}`;
}

/** Consecutive runs of parlays sharing a band (older jobs have no band: one unlabeled group). */
function groupByBand(ps: Parlay[]): { band?: Band; items: { p: Parlay; rank: number }[] }[] {
  const groups: { band?: Band; items: { p: Parlay; rank: number }[] }[] = [];
  ps.forEach((p, i) => {
    const band = p.band && typeof p.band.label === "string" ? p.band : undefined;
    const last = groups[groups.length - 1];
    if (last && last.band?.label === band?.label) last.items.push({ p, rank: i + 1 });
    else groups.push({ band, items: [{ p, rank: i + 1 }] });
  });
  return groups;
}

interface ParlaysProps {
  bestValue: Parlay[];
  safest: Parlay[];
  bestEvSeen?: BetCard["bestEvSeen"];
  books?: string[];
  onlyPositiveEv?: boolean;
  minHitProb?: number;
  minPayout?: number;
}

/** Why a parlay list can be empty, in terms of the filters the user actually set. */
function emptyReason(onlyPositiveEv?: boolean, minHitProb?: number, minPayout?: number): string {
  const f: string[] = [];
  if (onlyPositiveEv) f.push("positive expected profit");
  if (minHitProb && minHitProb > 0) f.push(`at least a ${Math.round(minHitProb * 100)}% chance to hit`);
  if (minPayout && minPayout > 0) f.push(`pays +${Math.round(minPayout * 100)}% or more`);
  let s = f.length ? `No parlay meets all of your filters (${f.join(", ")}).` : "No parlay could be built.";
  if (minHitProb && minHitProb > 0)
    s += ` A parlay's hit chance is its legs' chances multiplied (two 60% legs = 36%), so a ${Math.round(minHitProb * 100)}% minimum rules out most parlays.`;
  return s;
}

export function ParlaysTab({ bestValue, safest, bestEvSeen, books = [], onlyPositiveEv, minHitProb, minPayout }: ParlaysProps) {
  const filtered = !!onlyPositiveEv || (minHitProb ?? 0) > 0 || (minPayout ?? 0) > 0;
  const why = "— a parlay needs 2+ legs like this from different games, at one book, that together still meet your filters.";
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
              <ParlayCard key={p.id || i} p={p} rank={i + 1} />
            ))}
          </div>
        ) : (
          <Empty>
            <div className="stack-tight">
              <div>
                {filtered
                  ? `${emptyReason(false, minHitProb, minPayout).replace("No parlay", "No +EV parlay")} Singles are usually the better bet anyway.`
                  : "No +EV parlay could be built — there weren't enough independent +EV legs. That's fine; singles are usually the better bet."}
              </div>
              <BestEvSeenNote best={bestEvSeen} books={books} why={why} />
            </div>
          </Empty>
        )}
      </Section>
      <Section title="Safest" count={sf.length}>
        {sf.length ? (
          <>
            {sf.some((p) => p.band) && (
              <p className="muted small">The likeliest parlays at each payout level: pick the payout you want, then the hit chance you can live with.</p>
            )}
            {groupByBand(sf).map((g, gi) => (
              <div key={g.band?.label ?? `g${gi}`} className="parlay-band">
                {g.band && (
                  <h4 className="parlay-band-head">
                    {g.band.label}
                    {bandAmericanRange(g.band) && <span className="muted small mono">{bandAmericanRange(g.band)}</span>}
                  </h4>
                )}
                <div className="parlay-grid">
                  {g.items.map(({ p, rank }) => (
                    <ParlayCard key={p.id || rank} p={p} rank={rank} />
                  ))}
                </div>
              </div>
            ))}
          </>
        ) : (
          <Empty>
            <div className="stack-tight">
              <div>
                {filtered ? emptyReason(onlyPositiveEv, minHitProb, minPayout) : "No parlay could be built at any payout level."} Parlays skip legs above 93% to
                win, low-confidence legs and legs an analyst flagged "avoid", and need legs from at least two different games.
              </div>
            </div>
          </Empty>
        )}
      </Section>
      <p className="muted small">Books used in these parlays (each leg is priced at the book shown next to it): {[...new Set([...bv, ...sf].flatMap((p) => arr<BetCandidate>(p.legs).map((l) => bookLabel(l.book))))].join(", ") || "--"}</p>
    </div>
  );
}
