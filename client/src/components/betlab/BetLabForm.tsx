import { useEffect, useState, type FormEvent } from "react";
import type { BetAnalysisRequest, LeagueKey, MarketKey } from "../../betTypes";
import { BOOKS, LEAGUES, MARKETS } from "./betUtil";
import { BudgetPicker, useBudget } from "../BudgetPicker";

const MODELS = [
  { value: "claude-opus-5-5", label: "Claude Opus 5.5 (deepest)" },
  { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (balanced)" },
  { value: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest)" },
];

type Effort = NonNullable<BetAnalysisRequest["effort"]>;
type Provider = NonNullable<BetAnalysisRequest["provider"]>;
type OddsSource = NonNullable<BetAnalysisRequest["oddsSource"]>;
const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

const KELLY = [
  { value: 0.125, label: "1/8 Kelly (conservative)" },
  { value: 0.25, label: "1/4 Kelly (recommended)" },
  { value: 0.5, label: "1/2 Kelly (aggressive)" },
  { value: 1, label: "Full Kelly (very aggressive)" },
];

const HOURS = [
  { value: 24, label: "Next 24 hours" },
  { value: 48, label: "Next 48 hours" },
  { value: 72, label: "Next 72 hours" },
  { value: 168, label: "Next 7 days" },
];

const PAYOUT_CHIPS = [10, 25, 50, 100, 200];

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saved "Bigger payouts" floor; anything that isn't one of the chips (old/garbage value) falls back to 10%. */
function readPayPct(): number {
  const v = Number(readStored("bigPayPct"));
  return PAYOUT_CHIPS.includes(v) ? v : 10;
}

const BOOK_KEYS = new Set(BOOKS.map((b) => b.key));
const BOOK_GROUPS = [
  { region: "us", label: "US" },
  { region: "on", label: "Ontario" },
] as const;

/** Saved "Books I can bet at": known keys only, in the order they were picked; falls back to FanDuel. */
function readBooks(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem("targetBooks") ?? "null");
    if (Array.isArray(raw)) {
      const keys = [...new Set(raw.filter((k): k is string => typeof k === "string" && BOOK_KEYS.has(k)))];
      if (keys.length) return keys;
    }
  } catch {
    /* storage blocked or bad JSON */
  }
  return ["fanduel"];
}

/** Payout floor as American odds: 100% -> "+100", 25% -> "-400". */
function payoutOdds(pctProfit: number): string {
  return pctProfit >= 100 ? `+${pctProfit}` : `-${Math.round(10000 / pctProfit)}`;
}

function readProvider(): Provider {
  try {
    const v = localStorage.getItem("provider");
    return v === "api" || v === "subscription" ? v : "subscription";
  } catch {
    return "subscription";
  }
}

interface Props {
  hasApiKey: boolean | undefined;
  subscriptionReady?: boolean;
  subscriptionError?: string;
  hasOddsApiKey?: boolean;
  oddsSource: OddsSource;
  onOddsSourceChange: (s: OddsSource) => void;
  busy: boolean;
  onLaunch: (req: BetAnalysisRequest) => void;
}

export function BetLabForm({ hasApiKey, subscriptionReady, subscriptionError, hasOddsApiKey, oddsSource, onOddsSourceChange, busy, onLaunch }: Props) {
  const [leagues, setLeagues] = useState<Set<LeagueKey>>(() => new Set<LeagueKey>(["nfl", "nba"]));
  // Books the user can bet at (pick order kept; the first one is also sent as targetBook). Remembered.
  const [books, setBooks] = useState<string[]>(readBooks);
  useEffect(() => {
    try {
      localStorage.setItem("targetBooks", JSON.stringify(books));
    } catch {
      /* storage unavailable */
    }
  }, [books]);
  const toggleBook = (k: string) => setBooks((prev) => (prev.includes(k) ? prev.filter((b) => b !== k) : [...prev, k]));
  // Hide everything with negative expected profit. Remembered, default off.
  const [onlyPosEv, setOnlyPosEv] = useState(() => readStored("onlyPositiveEv") === "1");
  useEffect(() => {
    try {
      localStorage.setItem("onlyPositiveEv", onlyPosEv ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  }, [onlyPosEv]);
  // Number inputs keep their raw text so they can be cleared and retyped.
  const [bankrollText, setBankrollText] = useState("1000");
  const bankroll = Math.round(Number(bankrollText) * 100) / 100;
  const [kelly, setKelly] = useState(0.25);
  const [minEvPct, setMinEvPct] = useState("1");
  const [minHitPct, setMinHitPct] = useState(() => {
    try {
      return localStorage.getItem("minHitPct") ?? "0";
    } catch {
      return "0";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("minHitPct", minHitPct);
    } catch {
      /* storage blocked */
    }
  }, [minHitPct]);
  const minHitNum = Math.min(99, Math.max(0, Number(minHitPct) || 0));
  // "Bigger payouts" mode: only bets that profit at least minPayPct% of the stake if they win. Remembered.
  const [bigPay, setBigPay] = useState(() => readStored("bigPay") === "1");
  const [minPayPct, setMinPayPct] = useState(readPayPct);
  useEffect(() => {
    try {
      localStorage.setItem("bigPay", bigPay ? "1" : "0");
      localStorage.setItem("bigPayPct", String(minPayPct));
    } catch {
      /* storage unavailable */
    }
  }, [bigPay, minPayPct]);
  const [maxLegs, setMaxLegs] = useState(3);
  const [hours, setHours] = useState(72);
  const [markets, setMarkets] = useState<Set<MarketKey>>(() => new Set<MarketKey>(["h2h", "spreads", "totals"]));
  const [useClaude, setUseClaude] = useState(true);
  const [provider, setProvider] = useState<Provider>(readProvider);
  const [model, setModel] = useState(MODELS[0].value);
  const [effort, setEffort] = useState<Effort>("medium");
  const [budget, setBudget] = useBudget();

  useEffect(() => {
    try {
      localStorage.setItem("provider", provider);
    } catch {
      /* storage unavailable */
    }
  }, [provider]);

  // Chrome browser agents run through Claude Code, so they need the subscription provider.
  const chromeSource = oddsSource === "chrome" || oddsSource === "web-chrome";
  useEffect(() => {
    if (chromeSource) setProvider("subscription");
  }, [chromeSource]);

  const toggleLeague = (k: LeagueKey) =>
    setLeagues((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const toggleMarket = (k: MarketKey) =>
    setMarkets((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const bankrollOk = bankrollText.trim() !== "" && Number.isFinite(bankroll) && bankroll > 0;
  const canLaunch = leagues.size > 0 && markets.size > 0 && books.length > 0 && bankrollOk && !busy;

  // Settings that fight each other. Any bet with hit chance >= h paying profit >= p has expected profit >= h*(1+p) - 1,
  // so once that floor is >= 0 only bets the book has underpriced can qualify.
  const conflicts: string[] = [];
  if (bigPay && minHitNum > 0) {
    const floorEv = (minHitNum / 100) * (1 + minPayPct / 100) - 1;
    if (floorEv >= 0) {
      conflicts.push(
        `A ${minHitNum}%+ chance to win that also pays ${payoutOdds(minPayPct)} or longer only exists when the book has misjudged the game` +
          (floorEv > 0.005 ? ` (expected profit of at least +${(floorEv * 100).toFixed(1)}%)` : "") +
          ". Expect very few or no results — lower the hit chance or the payout floor.",
      );
    }
  }
  if (onlyPosEv && books.length === 1) {
    conflicts.push("With one book, +EV picks are rare. Add the other books you have accounts at so each pick can use the best price.");
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!canLaunch) return;
    const req: BetAnalysisRequest = {
      // keep the canonical league order
      leagues: LEAGUES.map((l) => l.key).filter((k) => leagues.has(k)),
      targetBook: books[0],
      targetBooks: books,
      onlyPositiveEv: onlyPosEv,
      bankroll,
      kellyMultiplier: kelly,
      minEv: Math.max(0, Number(minEvPct) || 0) / 100,
      minHitProb: minHitNum / 100,
      minPayout: bigPay ? Math.max(0, Number(minPayPct) || 0) / 100 : 0,
      maxParlayLegs: maxLegs,
      hoursAhead: hours,
      markets: MARKETS.map((m) => m.key).filter((k) => markets.has(k)),
      useClaude,
      oddsSource,
      budget,
    };
    if (useClaude) {
      req.provider = provider;
      req.model = model;
      req.effort = effort;
    }
    onLaunch(req);
  };

  return (
    <form className="panel harvest-form betlab-form" onSubmit={submit}>
      <div className="panel-head">
        <div>
          <h2>Bet Lab</h2>
          <p className="muted">Pull live odds, price every market against a no-vig consensus, size stakes with fractional Kelly, then let Claude check the top picks.</p>
        </div>
      </div>

      <BudgetPicker value={budget} onChange={setBudget} mode="bets" />

      <div className="field">
        <span>Odds source</span>
        <div className="provider-switch" role="radiogroup" aria-label="Where odds come from">
          {(
            [
              {
                value: "web",
                title: "Public odds pages (free)",
                desc: "~24 books incl. FanDuel, DraftKings, BetMGM, Caesars, bet365 + Ontario books, from 8 public odds sites (plus Kalshi/Polymarket as reference prices). No keys, no tokens. Recommended.",
                ready: true,
              },
              {
                value: "web-chrome",
                title: "Public pages + Claude Chrome agents",
                desc: "The free page scrapers run first; then 1 Claude in Chrome agent per league that has games reads an odds-comparison page (lists FanDuel) and fills books/markets the pages missed on those games. Leagues with no games cost 0 tokens. No sportsbook is opened directly (the Claude extension blocks sportsbook sites). If Chrome isn't connected, the free pages still run.",
              },
              {
                value: "chrome",
                title: "Chrome browser agents",
                desc: "ESPN supplies the game list; then 1 Claude in Chrome agent per league that has games reads an odds-comparison page (lists FanDuel) in your own Chrome. No sportsbook is opened directly (the Claude extension blocks sportsbook sites). No keys. Needs Chrome open with the Claude extension signed in to the same Claude account.",
              },
              { value: "odds-api", title: "The Odds API", desc: "Exact FanDuel prices + ~40 books incl. Pinnacle. Needs free ODDS_API_KEY.", ready: hasOddsApiKey },
              { value: "espn", title: "ESPN only", desc: "Free, DraftKings only — can't prove an edge." },
              { value: "auto", title: "Auto", desc: "Odds API if a key is set, otherwise public odds pages, with ESPN filling gaps." },
            ] as { value: OddsSource; title: string; desc: string; ready?: boolean }[]
          ).map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={oddsSource === o.value}
              className={`provider-option ${oddsSource === o.value ? "on" : ""}`}
              onClick={() => onOddsSourceChange(o.value)}
            >
              <span className="provider-title">
                {o.ready !== undefined && <span className={`dot ${o.ready ? "dot-done" : "dot-warn"}`} />} {o.title}
              </span>
              <span className="provider-desc">{o.desc}</span>
            </button>
          ))}
        </div>
        {chromeSource && (
          <em className="field-hint">
            Uses your Claude subscription (Claude Code). Browser agents are read-only: they never click bets, use the bet slip, or type anything, and they only read
            public odds-comparison pages. Automated reading may be against a site's terms — use at your own discretion.
          </em>
        )}
        {chromeSource && subscriptionReady === false && (
          <div className="alert alert-warn">
            Browser agents need Claude Code signed in with your subscription ({subscriptionError ?? "not signed in"}); the server stops this run before reading any odds
            until you run <code>claude auth login</code>.
          </div>
        )}
      </div>

      <div className="field">
        <span>
          Leagues <em className="opt">{leagues.size} selected</em>
        </span>
        <div className="chip-select-row">
          {LEAGUES.map((l) => (
            <button
              key={l.key}
              type="button"
              className={`chip-select ${leagues.has(l.key) ? "on" : ""}`}
              aria-pressed={leagues.has(l.key)}
              onClick={() => toggleLeague(l.key)}
            >
              {l.label}
            </button>
          ))}
        </div>
        {leagues.size === 0 && <div className="muted small warn-text">Pick at least one league.</div>}
      </div>

      <div className="field">
        <span>
          Books I can bet at <em className="opt">{books.length} selected</em>
        </span>
        {BOOK_GROUPS.map((g) => (
          <div key={g.region} className="book-group">
            <span className="book-group-label muted small">{g.label}</span>
            <div className="chip-select-row">
              {BOOKS.filter((b) => b.region === g.region).map((b) => (
                <button key={b.key} type="button" className={`chip-select ${books.includes(b.key) ? "on" : ""}`} aria-pressed={books.includes(b.key)} onClick={() => toggleBook(b.key)}>
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        ))}
        {books.length === 0 ? (
          <em className="field-hint warn-text">Pick at least one book you can bet at.</em>
        ) : (
          <em className="field-hint">Each pick uses the best price among these books. More books = more chances to find a price that beats the market.</em>
        )}
      </div>

      <div className="form-grid form-grid-3">
        <label className="field">
          <span>Bankroll ($)</span>
          <input type="number" min={1} step="any" value={bankrollText} onChange={(e) => setBankrollText(e.target.value)} />
          {!bankrollOk && <em className="field-hint warn-text">Enter a bankroll above $0.</em>}
        </label>
        <label className="field">
          <span>Kelly multiplier</span>
          <select value={kelly} onChange={(e) => setKelly(Number(e.target.value))}>
            {KELLY.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
          {kelly >= 1 ? (
            <em className="field-hint warn-text">Full Kelly is very aggressive: big swings even with a real edge, and ruinous if the edge is overestimated.</em>
          ) : (
            <em className="field-hint">Fraction of the Kelly stake. Stakes are capped at 5% of bankroll.</em>
          )}
        </label>
        <label className="field">
          <span>Min EV %</span>
          <input type="number" min={0} max={50} step={0.5} value={minEvPct} onChange={(e) => setMinEvPct(e.target.value)} />
        </label>
        <label className="field">
          <span>Min hit chance %</span>
          <input type="number" min={0} max={99} step={5} value={minHitPct} placeholder="0" onChange={(e) => setMinHitPct(e.target.value)} />
          <em className="field-hint">
            {minHitNum > 0
              ? `Only picks and parlays with at least a ${minHitNum}% chance to win (fair odds ${minHitNum >= 50 ? "-" + Math.round((100 * minHitNum) / (100 - minHitNum)) : "+" + Math.round((100 * (100 - minHitNum)) / minHitNum)} or shorter).`
              : "0 = off. E.g. 60 hides anything less likely than about -150."}
          </em>
        </label>
        <label className="field">
          <span>Max parlay legs</span>
          <select value={maxLegs} onChange={(e) => setMaxLegs(Number(e.target.value))}>
            {[2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n} legs
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Games starting within</span>
          <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            {HOURS.map((h) => (
              <option key={h.value} value={h.value}>
                {h.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="field betlab-markets">
        <span>Markets</span>
        <div className="row-gap">
          {MARKETS.map((m) => (
            <label key={m.key} className={`worker-check inline-check ${markets.has(m.key) ? "on" : ""}`}>
              <input type="checkbox" checked={markets.has(m.key)} onChange={() => toggleMarket(m.key)} />
              <span className="check-box" aria-hidden />
              <span className="worker-check-label">{m.label}</span>
            </label>
          ))}
        </div>
        {markets.size === 0 && <div className="muted small warn-text">Pick at least one market.</div>}
      </div>

      <div className="claude-toggle-row">
        <label className={`switch ${onlyPosEv ? "on" : ""}`}>
          <input type="checkbox" checked={onlyPosEv} onChange={(e) => setOnlyPosEv(e.target.checked)} />
          <span className="switch-track" aria-hidden>
            <span className="switch-thumb" />
          </span>
          <span>
            <span className="strong">Only positive expected profit</span>
            <span className="muted small block">Hides every bet and parlay that loses money on average. Some days nothing qualifies — that's the honest answer.</span>
          </span>
        </label>
      </div>

      <div className="claude-toggle-row">
        <label className={`switch ${bigPay ? "on" : ""}`}>
          <input type="checkbox" checked={bigPay} onChange={(e) => setBigPay(e.target.checked)} />
          <span className="switch-track" aria-hidden>
            <span className="switch-thumb" />
          </span>
          <span>
            <span className="strong">Bigger payouts only</span>
            <span className="muted small block">
              {bigPay
                ? `Only bets that profit at least ${minPayPct}% if they win: $10 wins $${(minPayPct / 10).toFixed(2)}+ (${minPayPct >= 100 ? "plus odds: " : "odds "}${payoutOdds(minPayPct)} or longer).`
                : "Off: heavy favorites that win only cents (e.g. $10 to win $0.43) are included."}
            </span>
          </span>
        </label>
        {bigPay && (
          <div className="provider-switch payout-chips" role="radiogroup" aria-label="Minimum profit if the bet wins">
            {PAYOUT_CHIPS.map((v) => (
              <button type="button" key={v} role="radio" aria-checked={minPayPct === v} className={`provider-option ${minPayPct === v ? "on" : ""}`} onClick={() => setMinPayPct(v)}>
                <span className="provider-title">+{v}% profit</span>
                <span className="provider-desc">
                  $10 wins ${(v / 10).toFixed(2)}+ · {v >= 100 ? `plus odds (${payoutOdds(v)} or better)` : `odds ${payoutOdds(v)} or longer`}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {conflicts.length > 0 && (
        <div className="settings-conflict small" role="note">
          {conflicts.map((c, i) => (
            <div key={i}>{c}</div>
          ))}
        </div>
      )}

      <div className="claude-toggle-row">
        <label className={`switch ${useClaude ? "on" : ""}`}>
          <input type="checkbox" checked={useClaude} onChange={(e) => setUseClaude(e.target.checked)} />
          <span className="switch-track" aria-hidden>
            <span className="switch-thumb" />
          </span>
          <span>
            <span className="strong">Claude analysts</span>
            <span className="muted small block">Web-search injuries and news on the top games, then a strategist writes up the card.</span>
          </span>
        </label>
      </div>

      {useClaude && (
        <>
          <div className="provider-switch" role="radiogroup" aria-label="How Claude analysts run">
            {(
              [
                { value: "subscription", title: "My Claude subscription", desc: "Uses your Claude.ai plan via Claude Code — no API credits", ready: subscriptionReady },
                {
                  value: "api",
                  title: "Claude API key",
                  desc: chromeSource ? "Not available with Chrome browser agents — they run through Claude Code on your subscription." : "Pay per token from API credits (server/.env)",
                  ready: hasApiKey,
                  disabled: chromeSource,
                },
              ] as { value: Provider; title: string; desc: string; ready?: boolean; disabled?: boolean }[]
            ).map((p) => (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={provider === p.value}
                aria-disabled={p.disabled || undefined}
                disabled={p.disabled}
                title={p.disabled ? "Chrome browser agents need the Claude subscription provider" : undefined}
                className={`provider-option ${provider === p.value ? "on" : ""}`}
                onClick={() => setProvider(p.value)}
              >
                <span className="provider-title">
                  <span className={`dot ${p.ready ? "dot-done" : "dot-warn"}`} /> {p.title}
                </span>
                <span className="provider-desc">{p.desc}</span>
              </button>
            ))}
          </div>
          <div className="form-grid form-grid-3">
            <label className="field">
              <span>Model</span>
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                {MODELS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Effort</span>
              <select value={effort} onChange={(e) => setEffort(e.target.value as Effort)}>
                {EFFORTS.map((ef) => (
                  <option key={ef} value={ef}>
                    {ef}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {provider === "api" && hasApiKey === false && (
            <div className="alert alert-warn">
              No API key on the server: Claude analysts will be skipped and you'll get the quant-only card. Add <code>ANTHROPIC_API_KEY</code> to <code>server/.env</code> — or
              switch to <b>My Claude subscription</b>.
            </div>
          )}
          {provider === "subscription" && subscriptionReady === false && (
            <div className="alert alert-warn">
              Claude subscription not connected: {subscriptionError ?? "sign in with Claude Code"}. Run <code>claude auth login</code> in a terminal. The quant engine
              still runs meanwhile.
            </div>
          )}
        </>
      )}

      <button type="submit" className="btn btn-launch" disabled={!canLaunch}>
        {busy ? (
          <>
            <span className="spinner" /> Launching...
          </>
        ) : (
          <>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
              <path fill="currentColor" d="M7 2v2h1v6.3L3.2 18.6A2.25 2.25 0 0 0 5.2 22h13.6a2.25 2.25 0 0 0 2-3.4L16 10.3V4h1V2H7Zm3 2h4v6.85l2.04 3.15H7.96L10 10.85V4Z" />
            </svg>
            Run Bet Lab
          </>
        )}
      </button>
    </form>
  );
}
