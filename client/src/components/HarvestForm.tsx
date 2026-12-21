import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { WorkerInfo } from "../api";
import type { Budget, HarvestRequest, Sport } from "../types";
import { BUDGET_TEAM_AGENTS, BudgetPicker, useBudget } from "./BudgetPicker";

const SPORTS: { value: Sport; label: string; league: string }[] = [
  { value: "football", label: "Football (American)", league: "nfl, college-football" },
  { value: "basketball", label: "Basketball", league: "nba, wnba, mens-college-basketball" },
  { value: "baseball", label: "Baseball", league: "mlb" },
  { value: "hockey", label: "Hockey", league: "nhl" },
  { value: "soccer", label: "Soccer", league: "eng.1, esp.1, usa.1, uefa.champions" },
  { value: "other", label: "Other", league: "free text" },
];

const MODELS = [
  { value: "claude-opus-5-5", label: "Claude Opus 5.5 (deepest)" },
  { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (balanced)" },
  { value: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest)" },
];

const EFFORTS: NonNullable<HarvestRequest["effort"]>[] = ["low", "medium", "high", "xhigh", "max"];

interface Props {
  workers: WorkerInfo[];
  workersError: string | null;
  hasApiKey: boolean | undefined;
  subscriptionReady?: boolean;
  subscriptionError?: string;
  busy: boolean;
  onLaunch: (req: HarvestRequest) => void;
}

type Provider = NonNullable<HarvestRequest["provider"]>;

/** Claude agent ids a budget runs ("high" = every Claude agent in the catalog). */
function agentsForBudget(budget: Budget, workers: WorkerInfo[]): Set<string> {
  const agents = workers.filter((w) => w.kind === "claude-agent").map((w) => w.id);
  if (budget === "high") return new Set(agents);
  const ids = BUDGET_TEAM_AGENTS[budget];
  return new Set(agents.filter((id) => ids.includes(id)));
}

export function HarvestForm({ workers, workersError, hasApiKey, subscriptionReady, subscriptionError, busy, onLaunch }: Props) {
  const [provider, setProvider] = useState<Provider>(() => (localStorage.getItem("provider") as Provider) || "subscription");
  useEffect(() => localStorage.setItem("provider", provider), [provider]);
  const [team, setTeam] = useState("");
  const [sport, setSport] = useState<Sport>("football");
  const [league, setLeague] = useState("");
  const [notes, setNotes] = useState("");
  const [model, setModel] = useState(MODELS[0].value);
  const [effort, setEffort] = useState<NonNullable<HarvestRequest["effort"]>>("medium");
  const [budget, setBudget] = useBudget();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showAdvanced, setShowAdvanced] = useState(false);

  // When the catalog loads or the budget changes: all collectors on, Claude agents = what that budget runs.
  // Collector choices are kept across budget changes; the user can still toggle agents afterwards.
  const seededCatalog = useRef<WorkerInfo[] | null>(null);
  useEffect(() => {
    const agents = agentsForBudget(budget, workers);
    const fresh = seededCatalog.current !== workers;
    seededCatalog.current = workers;
    setSelected((prev) => {
      const next = new Set<string>();
      for (const w of workers) {
        if (w.kind === "claude-agent") {
          if (agents.has(w.id)) next.add(w.id);
        } else if (fresh || prev.has(w.id)) next.add(w.id);
      }
      return next;
    });
  }, [workers, budget]);

  const groups = useMemo(
    () => [
      { key: "collector", title: "Web collectors", hint: "Fast, free, no API key needed", items: workers.filter((w) => w.kind === "collector") },
      { key: "claude-agent", title: "Claude agents", hint: `Web-searching researchers · pre-selected for ${budget} budget`, items: workers.filter((w) => w.kind === "claude-agent") },
    ],
    [workers, budget],
  );

  const leagueHint = SPORTS.find((s) => s.value === sport)?.league ?? "";
  const allOn = workers.length > 0 && selected.size === workers.length;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleGroup = (ids: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!team.trim() || busy) return;
    const req: HarvestRequest = {
      team: team.trim(),
      sport,
      provider,
      model,
      effort,
      budget,
    };
    if (league.trim()) req.league = league.trim();
    if (notes.trim()) req.notes = notes.trim();
    // Omitting `workers` = server picks collectors + the budget's agents. Send the explicit list
    // whenever the user's selection could differ from that (anything short of "all on" at high budget).
    if (workers.length && (!allOn || budget !== "high")) req.workers = [...selected];
    onLaunch(req);
  };

  const noneSelected = workers.length > 0 && selected.size === 0;
  const agentsSelected = groups[1].items.some((w) => selected.has(w.id));

  return (
    <form className="panel harvest-form" onSubmit={submit}>
      <div className="panel-head">
        <div>
          <h2>New harvest</h2>
          <p className="muted">Launch a swarm of collectors and Claude research agents against a team.</p>
        </div>
      </div>

      <BudgetPicker value={budget} onChange={setBudget} mode="team" />

      <div className="form-grid">
        <label className="field field-team">
          <span>Team</span>
          <input
            autoFocus
            value={team}
            onChange={(e) => setTeam(e.target.value)}
            placeholder="e.g. Kansas City Chiefs, Boston Celtics, Arsenal"
            required
          />
        </label>
        <label className="field">
          <span>Sport</span>
          <select value={sport} onChange={(e) => setSport(e.target.value as Sport)}>
            {SPORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            League <em className="opt">optional</em>
          </span>
          <input value={league} onChange={(e) => setLeague(e.target.value)} placeholder={leagueHint} />
        </label>
        <label className="field field-wide">
          <span>
            Notes for agents <em className="opt">optional</em>
          </span>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. focus on QB injury status and how the line has moved this week"
          />
        </label>
      </div>

      <div className="provider-switch" role="radiogroup" aria-label="How Claude agents run">
        {(
          [
            { value: "subscription", title: "My Claude subscription", desc: "Uses your Claude.ai plan via Claude Code — no API credits", ready: subscriptionReady },
            { value: "api", title: "Claude API key", desc: "Pay per token from API credits (server/.env)", ready: hasApiKey },
          ] as { value: Provider; title: string; desc: string; ready?: boolean }[]
        ).map((p) => (
          <button
            key={p.value}
            type="button"
            role="radio"
            aria-checked={provider === p.value}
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

      <button type="button" className="advanced-toggle" onClick={() => setShowAdvanced((s) => !s)} aria-expanded={showAdvanced}>
        <span className={`caret ${showAdvanced ? "open" : ""}`}>▸</span> Model settings
        <span className="muted small">
          {MODELS.find((m) => m.value === model)?.label.split(" (")[0]} · {effort} effort
        </span>
      </button>
      {showAdvanced && (
        <div className="form-grid">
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
            <select value={effort} onChange={(e) => setEffort(e.target.value as typeof effort)}>
              {EFFORTS.map((ef) => (
                <option key={ef} value={ef}>
                  {ef}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      <div className="workers-select">
        <div className="workers-select-head">
          <h3>Workers</h3>
          <span className="muted small">
            {selected.size}/{workers.length} selected
          </span>
          <button type="button" className="btn btn-small btn-ghost" onClick={() => setSelected(allOn ? new Set() : new Set(workers.map((w) => w.id)))} disabled={!workers.length}>
            {allOn ? "Clear all" : "Select all"}
          </button>
        </div>
        {workersError && <div className="alert alert-error">Could not load workers: {workersError}</div>}
        {!workersError && workers.length === 0 && <div className="muted small">Loading worker catalog...</div>}
        <div className="worker-groups">
          {groups.map((g) =>
            g.items.length === 0 ? null : (
              <fieldset key={g.key} className={`worker-group worker-group-${g.key}`}>
                <legend>
                  <span>{g.title}</span>
                  <span className="muted small">{g.hint}</span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      const ids = g.items.map((w) => w.id);
                      toggleGroup(ids, !ids.every((id) => selected.has(id)));
                    }}
                  >
                    toggle
                  </button>
                </legend>
                {g.items.map((w) => (
                  <label key={w.id} className={`worker-check ${selected.has(w.id) ? "on" : ""}`} title={w.description}>
                    <input type="checkbox" checked={selected.has(w.id)} onChange={() => toggle(w.id)} />
                    <span className="check-box" aria-hidden />
                    <span className="worker-check-text">
                      <span className="worker-check-label">{w.label}</span>
                      {w.description && <span className="worker-check-desc">{w.description}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
            ),
          )}
        </div>
        {provider === "api" && hasApiKey === false && agentsSelected && (
          <div className="alert alert-warn">
            No API key on the server: Claude agents and the synthesizer will be skipped. Collectors still run. Add <code>ANTHROPIC_API_KEY</code> to{" "}
            <code>server/.env</code> and restart the server — or switch to <b>My Claude subscription</b>.
          </div>
        )}
        {provider === "subscription" && subscriptionReady === false && agentsSelected && (
          <div className="alert alert-warn">
            Claude subscription not connected: {subscriptionError ?? "sign in with Claude Code"}. In a terminal run <code>claude auth login</code> and sign in
            with your Claude account. Collectors still run meanwhile.
          </div>
        )}
        {provider === "subscription" && subscriptionReady && agentsSelected && (
          <div className="muted small">Runs 2 agents at a time and counts toward your plan's usage limit. Sonnet or Haiku stretch it further.</div>
        )}
      </div>

      <button type="submit" className="btn btn-launch" disabled={!team.trim() || busy || noneSelected}>
        {busy ? (
          <>
            <span className="spinner" /> Launching...
          </>
        ) : (
          <>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
              <path fill="currentColor" d="M13.13 22.19 11.5 18.36c1.57-.58 3.04-1.36 4.4-2.27l-2.77 6.1ZM5.64 12.5 1.81 10.87l6.1-2.77c-.91 1.36-1.69 2.83-2.27 4.4ZM21.61 2.39S16.66.27 11 5.93c-2.19 2.19-3.5 4.6-4.35 6.71-.28.75-.09 1.57.46 2.13l2.13 2.12c.55.56 1.37.74 2.12.46A19.1 19.1 0 0 0 18.07 13c5.66-5.66 3.54-10.61 3.54-10.61Zm-7.07 7.07a2 2 0 1 1 2.83-2.83 2 2 0 0 1-2.83 2.83ZM8.88 16.53l-1.41-1.41 1.41 1.41ZM6.24 22l3.64-3.64a2.8 2.8 0 0 1-.97-.62l-.59-.59c-.24-.24-.44-.55-.62-.97L4.1 19.82 6.24 22Z" />
            </svg>
            Launch swarm
          </>
        )}
      </button>
    </form>
  );
}
