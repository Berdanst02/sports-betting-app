import { useMemo, useState } from "react";
import type { BetCandidate, MarketKey } from "../../betTypes";
import { arr, str } from "../../util";
import { Empty } from "../dossier/common";
import { VerdictChip } from "./BetBits";
import { american, bookLabel, evClass, leagueLabel, MARKETS, marketLabel, pct, point, signedPct, startTime } from "./betUtil";

const MARKET_ORDER: Record<string, number> = { h2h: 0, spreads: 1, totals: 2 };

export function AllMarketsTab({ candidates }: { candidates: BetCandidate[] }) {
  const all = useMemo(() => arr<BetCandidate>(candidates).filter(Boolean), [candidates]);
  const [league, setLeague] = useState("all");
  const [market, setMarket] = useState<"all" | MarketKey>("all");
  const [q, setQ] = useState("");
  const [onlyPos, setOnlyPos] = useState(false);

  const leagues = useMemo(() => [...new Set(all.map((c) => c.league))].filter(Boolean), [all]);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = all.filter(
      (c) =>
        (league === "all" || c.league === league) &&
        (market === "all" || c.market === market) &&
        (!onlyPos || c.ev > 0) &&
        (!needle || `${c.game} ${c.selection} ${c.book}`.toLowerCase().includes(needle)),
    );
    const byGame = new Map<string, BetCandidate[]>();
    for (const c of filtered) {
      const k = c.gameId || c.game;
      const list = byGame.get(k);
      if (list) list.push(c);
      else byGame.set(k, [c]);
    }
    return [...byGame.values()]
      .map((rows) =>
        rows.sort((a, b) => (MARKET_ORDER[a.market] ?? 9) - (MARKET_ORDER[b.market] ?? 9) || str(a.selection).localeCompare(str(b.selection)) || (a.point ?? 0) - (b.point ?? 0)),
      )
      .sort((a, b) => (new Date(a[0].commence).getTime() || 0) - (new Date(b[0].commence).getTime() || 0));
  }, [all, league, market, q, onlyPos]);

  if (!all.length) return <Empty>No markets were priced in this run.</Empty>;

  const shown = groups.reduce((s, g) => s + g.length, 0);

  return (
    <div>
      <div className="table-toolbar">
        <input className="search" type="search" placeholder="Search team, selection or book..." value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={league} onChange={(e) => setLeague(e.target.value)} aria-label="League">
          <option value="all">All leagues</option>
          {leagues.map((l) => (
            <option key={l} value={l}>
              {leagueLabel(l)}
            </option>
          ))}
        </select>
        <select value={market} onChange={(e) => setMarket(e.target.value as "all" | MarketKey)} aria-label="Market">
          <option value="all">All markets</option>
          {MARKETS.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </select>
        <label className={`worker-check inline-check ${onlyPos ? "on" : ""}`}>
          <input type="checkbox" checked={onlyPos} onChange={(e) => setOnlyPos(e.target.checked)} />
          <span className="check-box" aria-hidden />
          <span className="worker-check-label">+EV only</span>
        </label>
        <span className="muted small">
          {shown} of {all.length} · {groups.length} games
        </span>
      </div>

      {groups.length === 0 ? (
        <Empty>No markets match these filters.</Empty>
      ) : (
        <div className="stack">
          {groups.map((rows, gi) => {
            const g = rows[0];
            return (
              <section key={g.gameId || g.game || gi} className="game-board">
                <header className="game-board-head">
                  <div>
                    <span className="strong">{g.game}</span>
                    <span className="muted small"> · {leagueLabel(g.league)}</span>
                  </div>
                  <span className="muted small mono">{startTime(g.commence)}</span>
                </header>
                <div className="table-wrap">
                  <table className="data-table bet-table compact">
                    <thead>
                      <tr>
                        <th>Market</th>
                        <th>Selection</th>
                        <th>Book</th>
                        <th className="num">Odds</th>
                        <th className="num">Implied</th>
                        <th className="num">Fair</th>
                        <th className="num">Edge</th>
                        <th className="num">EV</th>
                        <th>Best price</th>
                        <th>Claude</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((c, ri) => (
                        <tr key={c.id || ri} className={c.ev > 0 ? "row-pos" : undefined} title={c.fairProbMethod}>
                          <td className="nowrap">{marketLabel(c.market)}</td>
                          <td className="nowrap strong">
                            {str(c.selection)} {point(c.point, c.market)}
                          </td>
                          <td className="nowrap">{bookLabel(c.book)}</td>
                          <td className="num mono">{american(c.americanOdds)}</td>
                          <td className="num mono">{pct(c.impliedProb)}</td>
                          <td className="num mono">{pct(c.fairProb)}</td>
                          <td className={`num mono ${evClass(c.edge)}`}>{signedPct(c.edge)}</td>
                          <td className={`num mono ${evClass(c.ev)}`}>{signedPct(c.ev)}</td>
                          <td className="nowrap small">{c.bestPrice ? `${american(c.bestPrice.americanOdds)} ${bookLabel(c.bestPrice.book)}` : "--"}</td>
                          <td>
                            <VerdictChip ai={c.ai} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
