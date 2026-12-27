import { useEffect, useState } from "react";
import type { Budget } from "../types";

export const BUDGETS: Budget[] = ["low", "medium", "high"];

/** Team Intel Claude researchers each budget runs (mirrors server/src/budget.ts). "high" = every Claude agent. */
export const BUDGET_TEAM_AGENTS: Record<Exclude<Budget, "high">, string[]> = {
  low: ["ai-results-schedule", "ai-roster-injuries"],
  medium: ["ai-results-schedule", "ai-roster-injuries", "ai-news-sentiment", "ai-betting-market"],
};

const META: Record<Budget, { title: string; mult: string; fill: number; team: string; bets: string }> = {
  low: {
    title: "Low",
    mult: "~1×",
    fill: 25,
    team: "2 Claude researchers (results & schedule, roster & injuries), 2 web searches each.",
    bets: "Claude checks 2 games, 2 searches each. Chrome modes (any budget): 1 odds-comparison agent per league with games.",
  },
  medium: {
    title: "Medium",
    mult: "~2×",
    fill: 50,
    team: "4 researchers (adds news & sentiment, betting market), 3 web searches each.",
    bets: "Claude checks 4 games, 3 searches each. Chrome modes: 1 comparison agent per league with games.",
  },
  high: {
    title: "High",
    mult: "~4×",
    fill: 100,
    team: "All 6 Claude researchers, 5 web searches each.",
    bets: "Claude checks 6 games, 5 searches each. Chrome modes: still 1 comparison agent per league with games (no direct sportsbook reads — the extension blocks them).",
  },
};

function readBudget(): Budget {
  try {
    const v = localStorage.getItem("budget");
    return v === "low" || v === "medium" || v === "high" ? v : "medium";
  } catch {
    return "medium";
  }
}

/** Budget state persisted in localStorage("budget"). */
export function useBudget(): [Budget, (b: Budget) => void] {
  const [budget, setBudget] = useState<Budget>(readBudget);
  useEffect(() => {
    try {
      localStorage.setItem("budget", budget);
    } catch {
      /* storage unavailable */
    }
  }, [budget]);
  return [budget, setBudget];
}

interface Props {
  value: Budget;
  onChange: (b: Budget) => void;
  /** Which description to show */
  mode: "team" | "bets";
}

export function BudgetPicker({ value, onChange, mode }: Props) {
  return (
    <div className="field budget-field">
      <span>
        Token budget{" "}
        <em className="opt">{mode === "team" ? "free collectors (ESPN, Wikipedia, Google News, ESPN odds) always run" : "free odds feeds (public odds pages, ESPN) always run"}</em>
      </span>
      <div className="provider-switch budget-switch" role="radiogroup" aria-label="Token budget">
        {BUDGETS.map((b) => {
          const m = META[b];
          return (
            <button
              key={b}
              type="button"
              role="radio"
              aria-checked={value === b}
              className={`provider-option budget-option ${value === b ? "on" : ""}`}
              onClick={() => onChange(b)}
            >
              <span className="provider-title budget-title">
                {m.title}
                {b === "medium" && <em className="opt">default</em>}
                <span className="budget-mult">{m.mult} tokens</span>
              </span>
              <span className="budget-bar" aria-hidden>
                <span style={{ width: `${m.fill}%` }} />
              </span>
              <span className="provider-desc">{mode === "team" ? m.team : m.bets}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
