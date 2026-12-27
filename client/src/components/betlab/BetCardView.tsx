import { useState } from "react";
import type { BetCandidate, BetCard, Parlay } from "../../betTypes";
import { arr, downloadJson, formatDate, str } from "../../util";
import { Chip } from "../Chip";
import { Empty, Section, BulletList } from "../dossier/common";
import { Markdown } from "../Markdown";
import { AllMarketsTab } from "./AllMarketsTab";
import { BestEvSeenNote, ResponsibleFooter, VerdictChip } from "./BetBits";
import { american, bookLabel, bookList, cardBooks, decOf, evTone, leagueLabel, marketLabel, money, pct, selectionText, signedPct, startTime } from "./betUtil";
import { ParlaysTab } from "./ParlaysTab";
import { ValueBetsTab } from "./ValueBetsTab";

type TabKey = "value" | "likely" | "parlays" | "all" | "strategist" | "method";

interface Props {
  card: BetCard;
  jobId: string | null;
}

export function BetCardView({ card, jobId }: Props) {
  const value = arr<BetCandidate>(card.valueBets);
  const likely = arr<BetCandidate>(card.mostLikely);
  const bestValue = arr<Parlay>(card.parlays?.bestValue);
  const safest = arr<Parlay>(card.parlays?.safest);
  const all = arr<BetCandidate>(card.allCandidates);
  const warnings = arr<string>(card.warnings).filter(Boolean);
  const hasReport = !!str(card.strategistReport).trim();
  const [tab, setTab] = useState<TabKey>("value");

  const req = card.request;
  const books = cardBooks(card);
  const leagues = arr<string>(req?.leagues);
  const totalStake = value.reduce((s, c) => s + (Number(c.stake) || 0), 0);
  const bestEv = value.reduce((m, c) => Math.max(m, Number(c.ev) || -Infinity), -Infinity);
  const confirmed = value.filter((c) => c.ai?.verdict === "confirm").length;

  const tabs: { key: TabKey; label: string; count?: number }[] = [
    { key: "value", label: "Value bets", count: value.length },
    { key: "likely", label: "Most likely", count: likely.length },
    { key: "parlays", label: "Parlays", count: bestValue.length + safest.length },
    { key: "all", label: "All markets", count: all.length },
    ...(hasReport ? [{ key: "strategist" as TabKey, label: "Strategist" }] : []),
    { key: "method", label: "Method" },
  ];

  const exportJson = () => {
    downloadJson(`bet-card-${leagues.join("-") || "slate"}-${new Date().toISOString().slice(0, 10)}.json`, {
      jobId,
      exportedAt: new Date().toISOString(),
      card,
    });
  };

  return (
    <section className="panel dossier bet-card">
      <div className="dossier-hero">
        <div>
          <div className="eyebrow">Bet card</div>
          <h2 className="dossier-team">{leagues.length ? leagues.map(leagueLabel).join(" · ") : "Slate"}</h2>
          <div className="dossier-sub">
            <span title={books.length > 1 ? "Each pick uses the best price among these books" : undefined}>betting at {bookList(books) || "--"}</span>
            {req?.onlyPositiveEv && <span>positive expected profit only</span>}
            <span>{card.source === "the-odds-api" ? "The Odds API" : card.source === "espn" ? "ESPN odds" : card.source === "chrome" ? "Chrome agents (FanDuel + comparison site)" : card.source === "web" ? "Public odds pages" : card.source === "web-chrome" ? "Public odds pages + Claude Chrome agents" : str(card.source)}</span>
            <span>{card.gamesAnalyzed ?? 0} games</span>
            <span>{arr(card.booksSeen).length} books</span>
            {card.generatedAt && <span>generated {formatDate(card.generatedAt)}</span>}
          </div>
        </div>
        <div className="row-gap">
          <button type="button" className="btn btn-primary" onClick={exportJson}>
            Export JSON
          </button>
        </div>
      </div>

      <div className="stat-tiles bet-stats">
        <div className="stat-tile">
          <span className="stat-value">{value.length}</span>
          <span className="stat-label">Value bets</span>
          <span className="stat-context">min EV {pct(req?.minEv)}</span>
        </div>
        <div className="stat-tile">
          <span className="stat-value">{Number.isFinite(bestEv) ? signedPct(bestEv) : "--"}</span>
          <span className="stat-label">Best EV</span>
        </div>
        <div className="stat-tile">
          <span className="stat-value">{money(totalStake)}</span>
          <span className="stat-label">Suggested total</span>
          <span className="stat-context">
            {req?.bankroll ? `${pct(totalStake / req.bankroll)} of ${money(req.bankroll)}` : ""} · {kellyLabel(req?.kellyMultiplier)}
          </span>
        </div>
        <div className="stat-tile">
          <span className="stat-value">{req?.useClaude ? `${confirmed}/${value.length}` : "off"}</span>
          <span className="stat-label">Claude confirmed</span>
        </div>
      </div>

      {warnings.length > 0 && (
        <div className="alert alert-warn">
          <b>Warnings</b>
          <ul className="warn-list">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <nav className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={`tab ${tab === t.key ? "active" : ""}`} onClick={() => setTab(t.key)}>
            {t.label}
            {t.count !== undefined && <span className="tab-count">{t.count}</span>}
          </button>
        ))}
      </nav>

      <div className="tab-body" role="tabpanel">
        {tab === "value" && <ValueBetsTab bets={value} minEv={req?.minEv} bestEvSeen={card.bestEvSeen} books={books} />}
        {tab === "likely" && <MostLikelyTab bets={likely} bestEvSeen={card.bestEvSeen} books={books} onlyPositiveEv={req?.onlyPositiveEv} />}
        {tab === "parlays" && <ParlaysTab bestValue={bestValue} safest={safest} bestEvSeen={card.bestEvSeen} books={books} onlyPositiveEv={req?.onlyPositiveEv} minHitProb={req?.minHitProb} minPayout={req?.minPayout} />}
        {tab === "all" && <AllMarketsTab candidates={all} />}
        {tab === "strategist" && (hasReport ? <Markdown className="report" text={card.strategistReport} /> : <Empty>No strategist report for this run.</Empty>)}
        {tab === "method" && <MethodTab card={card} />}
      </div>
    </section>
  );
}

function kellyLabel(k?: number): string {
  if (k === undefined || k === null) return "";
  const m: Record<string, string> = { "0.125": "1/8 Kelly", "0.25": "1/4 Kelly", "0.5": "1/2 Kelly", "1": "full Kelly" };
  return m[String(k)] ?? `${k}x Kelly`;
}

function MostLikelyTab({ bets, bestEvSeen, books, onlyPositiveEv }: { bets: BetCandidate[]; bestEvSeen: BetCard["bestEvSeen"]; books: string[]; onlyPositiveEv?: boolean }) {
  const rows = [...bets].filter(Boolean).sort((a, b) => (b.fairProb ?? 0) - (a.fairProb ?? 0));
  if (!rows.length)
    return (
      <Empty>
        <div className="stack-tight">
          <div>{onlyPositiveEv ? "No pick passed your filters with positive expected profit." : "No pick passed your filters (hit chance, payout floor, markets)."}</div>
          <BestEvSeenNote best={bestEvSeen} books={books} />
        </div>
      </Empty>
    );
  return (
    <div>
      <div className="disclaimer">
        Ranked by our fair probability, regardless of price. Likely is not the same as profitable: a 75% favorite priced at 80% loses money over time.
      </div>
      <div className="likely-grid">
        {rows.map((c, i) => {
          const dec = decOf(c);
          const payout = Number.isFinite(dec) ? 100 * dec : NaN;
          const neg = (c.ev ?? 0) <= 0;
          return (
            <article key={c.id || i} className={`likely-card ${neg ? "neg" : "pos"}`}>
              <div className="likely-top">
                <span className="rank-badge">#{i + 1}</span>
                <span className="likely-prob mono">{pct(c.fairProb)}</span>
              </div>
              <div className="strong likely-sel">{selectionText(c)}</div>
              <div className="muted small">
                {c.game} · {marketLabel(c.market)} · {leagueLabel(c.league)}
              </div>
              <div className="muted small">{startTime(c.commence)}</div>
              <div className="likely-meta">
                <span className="mono">
                  {american(c.americanOdds)} @ {bookLabel(c.book)}
                </span>
                <Chip tone={evTone(c.ev)}>EV {signedPct(c.ev)}</Chip>
                <VerdictChip ai={c.ai} />
              </div>
              <div className="small">
                $100 returns <b className="mono">{money(payout)}</b> <span className="muted">(implied {pct(c.impliedProb)})</span>
              </div>
              {neg && <div className="likely-warn small">Likely, but priced fairly/poorly — not value.</div>}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function MethodTab({ card }: { card: BetCard }) {
  const req = card.request;
  const books = cardBooks(card);
  return (
    <div>
      <Section title="Methodology" tone="good">
        <BulletList items={arr<string>(card.methodology)} empty="No methodology notes." />
      </Section>
      <Section title="Warnings" tone="warn">
        <BulletList items={arr<string>(card.warnings)} empty="No warnings for this run." />
      </Section>
      <Section title="Run settings">
        <div className="facts-row">
          <div className="fact">
            <label>Bankroll</label>
            <span>{money(req?.bankroll)}</span>
          </div>
          <div className="fact">
            <label>Kelly</label>
            <span>{kellyLabel(req?.kellyMultiplier) || "--"}</span>
          </div>
          <div className="fact">
            <label>Min EV</label>
            <span>{pct(req?.minEv)}</span>
          </div>
          <div className="fact">
            <label>Window</label>
            <span>{req?.hoursAhead ?? "--"}h ahead</span>
          </div>
          <div className="fact">
            <label>Markets</label>
            <span>{arr<string>(req?.markets).map(marketLabel).join(", ") || "--"}</span>
          </div>
          <div className="fact">
            <label>Max parlay legs</label>
            <span>{req?.maxParlayLegs ?? "--"}</span>
          </div>
          <div className="fact">
            <label>Claude</label>
            <span>{req?.useClaude ? `${req.model ?? "default"} · ${req.effort ?? "medium"} · ${req.provider ?? ""}` : "off"}</span>
          </div>
          <div className="fact">
            <label>Betting at</label>
            <span>{bookList(books) || "--"}</span>
          </div>
          <div className="fact">
            <label>Positive EV only</label>
            <span>{req?.onlyPositiveEv ? "on" : "off"}</span>
          </div>
          <div className="fact">
            <label>Books seen</label>
            <span>{arr<string>(card.booksSeen).map(bookLabel).join(", ") || "--"}</span>
          </div>
        </div>
      </Section>
      <ResponsibleFooter />
    </div>
  );
}
