// Formatting helpers for the Bet Lab. Defensive: the card comes from the server
// and fields may be missing on older jobs.

import type { BetCandidate, LeagueKey, MarketKey } from "../../betTypes";
import type { Tone } from "../Chip";

export const LEAGUES: { key: LeagueKey; label: string }[] = [
  { key: "nfl", label: "NFL" },
  { key: "ncaaf", label: "NCAAF" },
  { key: "nba", label: "NBA" },
  { key: "ncaab", label: "NCAAB" },
  { key: "wnba", label: "WNBA" },
  { key: "mlb", label: "MLB" },
  { key: "nhl", label: "NHL" },
  { key: "epl", label: "EPL" },
  { key: "laliga", label: "La Liga" },
  { key: "bundesliga", label: "Bundesliga" },
  { key: "seriea", label: "Serie A" },
  { key: "ligue1", label: "Ligue 1" },
  { key: "mls", label: "MLS" },
  { key: "ucl", label: "UCL" },
];

export const BOOKS: { key: string; label: string }[] = [
  { key: "fanduel", label: "FanDuel" },
  { key: "draftkings", label: "DraftKings" },
  { key: "betmgm", label: "BetMGM" },
  { key: "caesars", label: "Caesars" },
  { key: "espnbet", label: "ESPN BET" },
  { key: "bet365", label: "bet365" },
  { key: "fanatics", label: "Fanatics" },
  { key: "hardrockbet", label: "Hard Rock Bet" },
  // Ontario accounts (prices from Covers / SportsbookReview, today's games mostly)
  { key: "fanduel-on", label: "FanDuel (Ontario)" },
  { key: "draftkings-on", label: "DraftKings (Ontario)" },
  { key: "betmgm-on", label: "BetMGM (Ontario)" },
  { key: "bet365-on", label: "bet365 (Ontario)" },
  { key: "thescore-on", label: "theScore Bet (Ontario)" },
  { key: "sportsinteraction", label: "Sports Interaction" },
  { key: "bet99", label: "BET99" },
  { key: "betano", label: "Betano" },
];

export const MARKETS: { key: MarketKey; label: string }[] = [
  { key: "h2h", label: "Moneyline" },
  { key: "spreads", label: "Spread" },
  { key: "totals", label: "Total" },
];

export function leagueLabel(k?: string): string {
  return LEAGUES.find((l) => l.key === k)?.label ?? (k ?? "").toUpperCase();
}

export function bookLabel(k?: string): string {
  if (!k) return "";
  return BOOKS.find((b) => b.key === k)?.label ?? k.replace(/(^|[-_ ])(\w)/g, (_, s: string, c: string) => `${s ? " " : ""}${c.toUpperCase()}`);
}

export function marketLabel(k?: string): string {
  return MARKETS.find((m) => m.key === k)?.label ?? k ?? "";
}

function num(x: unknown): number {
  return typeof x === "number" && Number.isFinite(x) ? x : NaN;
}

export function american(n: unknown): string {
  const v = num(n);
  if (Number.isNaN(v)) return "--";
  const r = Math.round(v);
  return r > 0 ? `+${r}` : String(r);
}

export function pct(p: unknown, digits = 1): string {
  const v = num(p);
  if (Number.isNaN(v)) return "--";
  return `${(v * 100).toFixed(digits)}%`;
}

export function signedPct(p: unknown, digits = 1): string {
  const v = num(p);
  if (Number.isNaN(v)) return "--";
  return `${v > 0 ? "+" : ""}${(v * 100).toFixed(digits)}%`;
}

export function money(n: unknown): string {
  const v = num(n);
  if (Number.isNaN(v)) return "--";
  return v.toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function point(n: unknown, market?: string): string {
  const v = num(n);
  if (Number.isNaN(v)) return "";
  if (market === "totals") return String(v);
  return v > 0 ? `+${v}` : String(v);
}

/** "Kansas City Chiefs -3.5", "Over 47.5", "Draw" */
export function selectionText(c: Pick<BetCandidate, "selection" | "point" | "market">): string {
  const p = point(c.point, c.market);
  return p ? `${c.selection} ${p}` : c.selection;
}

export function evTone(ev: unknown): Tone {
  const v = num(ev);
  if (Number.isNaN(v)) return "gray";
  if (v >= 0.03) return "green";
  if (v > 0) return "teal";
  if (v > -0.03) return "yellow";
  return "red";
}

export function evClass(ev: unknown): string {
  const v = num(ev);
  if (Number.isNaN(v)) return "";
  if (v >= 0.03) return "ev-strong";
  if (v > 0) return "ev-pos";
  return "ev-neg";
}

export const CONF_TONE: Record<BetCandidate["confidence"], Tone> = { high: "green", medium: "yellow", low: "gray" };
export const CONF_RANK: Record<BetCandidate["confidence"], number> = { high: 3, medium: 2, low: 1 };

export const VERDICT_TONE: Record<NonNullable<BetCandidate["ai"]>["verdict"], Tone> = { confirm: "green", caution: "orange", avoid: "red" };
export const VERDICT_RANK: Record<NonNullable<BetCandidate["ai"]>["verdict"], number> = { confirm: 3, caution: 2, avoid: 1 };

export function startTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Decimal odds from American. */
export function decimalFromAmerican(a: number): number {
  return a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a);
}

export function decOf(c: Pick<BetCandidate, "decimalOdds" | "americanOdds">): number {
  const d = num(c.decimalOdds);
  if (!Number.isNaN(d) && d > 1) return d;
  const a = num(c.americanOdds);
  return Number.isNaN(a) || a === 0 ? NaN : decimalFromAmerican(a);
}
