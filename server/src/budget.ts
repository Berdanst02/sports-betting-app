// Token budget modes. Free collectors always run; the budget only limits the
// parts that spend Claude tokens (research agents, web searches, game analysts).
// Bet Lab Chrome agents don't scale with budget: one odds-comparison agent per league that has games
// (sportsbook-direct reads were dropped: the Claude in Chrome extension blocks sportsbook sites).
export type Budget = "low" | "medium" | "high";

export interface BudgetPlan {
  label: string;
  /** Team Intel: which Claude researchers run (ids from agents/index.ts) */
  teamAgents: string[];
  /** Web searches per Claude researcher / game analyst */
  searches: number;
  /** Bet Lab: how many games Claude analysts check */
  betGames: number;
  /** Bet Lab: write the strategist report */
  strategist: boolean;
}

export const BUDGETS: Record<Budget, BudgetPlan> = {
  low: {
    label: "Low",
    teamAgents: ["ai-results-schedule", "ai-roster-injuries"],
    searches: 2,
    betGames: 2,
    strategist: true,
  },
  medium: {
    label: "Medium",
    teamAgents: ["ai-results-schedule", "ai-roster-injuries", "ai-news-sentiment", "ai-betting-market"],
    searches: 3,
    betGames: 4,
    strategist: true,
  },
  high: {
    label: "High",
    teamAgents: ["ai-roster-injuries", "ai-results-schedule", "ai-stats", "ai-news-sentiment", "ai-betting-market", "ai-matchup-scout"],
    searches: 5,
    betGames: 6,
    strategist: true,
  },
};

export const budgetPlan = (b?: Budget) => BUDGETS[b ?? "medium"];
