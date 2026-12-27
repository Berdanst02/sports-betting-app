import { Fragment, useMemo, useState } from "react";
import type { BetCandidate, BetCard } from "../../betTypes";
import { arr } from "../../util";
import { Empty } from "../dossier/common";
import { BestEvSeenNote, ConfidenceChip, VerdictChip } from "./BetBits";
import {
  american,
  bookLabel,
  CONF_RANK,
  decOf,
  evClass,
  leagueLabel,
  marketLabel,
  money,
  pct,
  selectionText,
  signedPct,
  startTime,
  VERDICT_RANK,
} from "./betUtil";

type SortKey = "game" | "start" | "market" | "selection" | "book" | "odds" | "implied" | "fair" | "edge" | "ev" | "stake" | "confidence" | "verdict";

const ACCESSORS: Record<SortKey, (c: BetCandidate) => string | number> = {
  game: (c) => c.game ?? "",
  start: (c) => new Date(c.commence).getTime() || 0,
  market: (c) => marketLabel(c.market),
  selection: (c) => selectionText(c),
  book: (c) => bookLabel(c.book),
  odds: (c) => decOf(c) || 0,
  implied: (c) => c.impliedProb ?? 0,
  fair: (c) => c.fairProb ?? 0,
  edge: (c) => c.edge ?? 0,
  ev: (c) => c.ev ?? 0,
  stake: (c) => c.stake ?? 0,
  confidence: (c) => CONF_RANK[c.confidence] ?? 0,
  verdict: (c) => (c.ai ? (VERDICT_RANK[c.ai.verdict] ?? 0) : 0),
};

const COLUMNS: { key: SortKey; label: string; num?: boolean }[] = [
  { key: "game", label: "Game" },
  { key: "start", label: "Start" },
  { key: "market", label: "Market" },
  { key: "selection", label: "Selection" },
  { key: "book", label: "Book" },
  { key: "odds", label: "Odds", num: true },
  { key: "implied", label: "Implied", num: true },
  { key: "fair", label: "Fair", num: true },
  { key: "edge", label: "Edge", num: true },
  { key: "ev", label: "EV", num: true },
  { key: "stake", label: "Stake", num: true },
  { key: "confidence", label: "Conf." },
  { key: "verdict", label: "Claude" },
];

export function useSorted<T, K extends string>(rows: T[], accessors: Record<K, (r: T) => string | number>, initial: K, initialDir: "asc" | "desc" = "desc") {
  const [key, setKey] = useState<K>(initial);
  const [dir, setDir] = useState<"asc" | "desc">(initialDir);
  const sorted = useMemo(() => {
    const get = accessors[key];
    const out = [...rows];
    out.sort((a, b) => {
      const x = get(a);
      const y = get(b);
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return dir === "asc" ? c : -c;
    });
    return out;
  }, [rows, accessors, key, dir]);
  const toggle = (k: K) => {
    if (k === key) setDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setKey(k);
      setDir("desc");
    }
  };
  return { sorted, key, dir, toggle };
}

export function SortTh({ label, active, dir, onClick, num }: { label: string; active: boolean; dir: "asc" | "desc"; onClick: () => void; num?: boolean }) {
  return (
    <th className={num ? "num" : undefined} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className={`sort-btn ${active ? "active" : ""}`} onClick={onClick}>
        {label}
        <span className="sort-ind" aria-hidden>
          {active ? (dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );
}

export function ValueBetsTab({ bets, minEv, bestEvSeen, books = [] }: { bets: BetCandidate[]; minEv?: number; bestEvSeen?: BetCard["bestEvSeen"]; books?: string[] }) {
  const rows = useMemo(() => arr<BetCandidate>(bets).filter(Boolean), [bets]);
  const { sorted, key, dir, toggle } = useSorted<BetCandidate, SortKey>(rows, ACCESSORS, "ev");
  const [open, setOpen] = useState<string | null>(null);

  if (!rows.length) {
    return (
      <Empty>
        <div className="stack-tight">
          <div className="strong">No +EV bets cleared the bar{typeof minEv === "number" ? ` (min EV ${pct(minEv)})` : ""}.</div>
          <BestEvSeenNote best={bestEvSeen} books={books} />
          <div className="muted">
            That's normal and it's good discipline. Books price most markets efficiently; on many slates nothing is worth betting. Check back closer to game time,
            add leagues{books.length <= 1 ? ", add more books you can bet at" : ""}, or lower the min EV — but don't force action.
          </div>
        </div>
      </Empty>
    );
  }

  const totalStake = rows.reduce((s, c) => s + (Number(c.stake) || 0), 0);

  return (
    <div>
      <div className="table-toolbar">
        <span className="muted small">
          {rows.length} value bet{rows.length === 1 ? "" : "s"} · total suggested stake <b className="mono">{money(totalStake)}</b> · click a row for details
        </span>
      </div>
      <div className="table-wrap">
        <table className="data-table bet-table">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <SortTh key={c.key} label={c.label} num={c.num} active={key === c.key} dir={dir} onClick={() => toggle(c.key)} />
              ))}
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((c, ri) => {
              const isOpen = open === c.id;
              const notes = arr<string>(c.notes);
              return (
                <Fragment key={c.id || ri}>
                  <tr className={`clickable-row ${isOpen ? "open" : ""}`} onClick={() => setOpen(isOpen ? null : c.id)}>
                    <td>
                      <div className="cell-game">{c.game}</div>
                      <div className="muted small">{leagueLabel(c.league)}</div>
                    </td>
                    <td className="nowrap small">{startTime(c.commence)}</td>
                    <td className="nowrap">{marketLabel(c.market)}</td>
                    <td className="strong nowrap">{selectionText(c)}</td>
                    <td className="nowrap">{bookLabel(c.book)}</td>
                    <td className="num mono">{american(c.americanOdds)}</td>
                    <td className="num mono">{pct(c.impliedProb)}</td>
                    <td className="num mono">{pct(c.fairProb)}</td>
                    <td className={`num mono ${evClass(c.edge)}`}>{signedPct(c.edge)}</td>
                    <td className={`num mono strong ${evClass(c.ev)}`}>{signedPct(c.ev)}</td>
                    <td className="num mono">{money(c.stake)}</td>
                    <td>
                      <ConfidenceChip c={c.confidence} />
                    </td>
                    <td>
                      <VerdictChip ai={c.ai} />
                    </td>
                    <td className="small muted cell-notes">{notes[0] ?? ""}{notes.length > 1 ? ` (+${notes.length - 1})` : ""}</td>
                  </tr>
                  {isOpen && (
                    <tr className="detail-row">
                      <td colSpan={COLUMNS.length + 1}>
                        <BetDetail c={c} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function BetDetail({ c }: { c: BetCandidate }) {
  const notes = arr<string>(c.notes);
  return (
    <div className="bet-detail">
      {c.ai && (
        <div className={`verdict-box verdict-${c.ai.verdict}`}>
          <span className="eyebrow">Claude analyst · {c.ai.verdict}</span>
          <div>{c.ai.reason}</div>
        </div>
      )}
      <div className="bet-detail-grid">
        <div>
          <label>Fair probability method</label>
          <span>{c.fairProbMethod || "--"}</span>
        </div>
        <div>
          <label>Books compared</label>
          <span>{c.booksCompared ?? "--"}</span>
        </div>
        <div>
          <label>Best price anywhere</label>
          <span>{c.bestPrice ? `${american(c.bestPrice.americanOdds)} at ${bookLabel(c.bestPrice.book)}` : "--"}</span>
        </div>
        <div>
          <label>Full Kelly</label>
          <span>{pct(c.kellyFull)}</span>
        </div>
      </div>
      {notes.length > 0 && (
        <ul className="d-bullets compact">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
