// Formatting helpers for the Bet Lab. Defensive: the card comes from the server
// and fields may be missing on older jobs.

import type { BetCandidate, LeagueKey, MarketKey } from "../../betTypes";
import type { Tone } from "../Chip";
import { str } from "../../util";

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

/** Books the user can bet at. region groups the "Books I can bet at" chips (US vs Ontario accounts). */
export const BOOKS: { key: string; label: string; region: "us" | "on" }[] = [
  { key: "fanduel", label: "FanDuel", region: "us" },
  { key: "draftkings", label: "DraftKings", region: "us" },
  { key: "betmgm", label: "BetMGM", region: "us" },
  { key: "caesars", label: "Caesars", region: "us" },
  { key: "thescore", label: "theScore Bet", region: "us" }, // ESPN BET was renamed theScore Bet (Dec 2025); odds pages list it as theScore
  { key: "betrivers", label: "BetRivers", region: "us" },
  { key: "espnbet", label: "ESPN BET", region: "us" },
  { key: "bet365", label: "bet365", region: "us" },
  { key: "fanatics", label: "Fanatics", region: "us" },
  { key: "hardrockbet", label: "Hard Rock Bet", region: "us" },
  // Ontario accounts (prices from Covers / SportsbookReview, today's games mostly)
  { key: "fanduel-on", label: "FanDuel (Ontario)", region: "on" },
  { key: "draftkings-on", label: "DraftKings (Ontario)", region: "on" },
  { key: "betmgm-on", label: "BetMGM (Ontario)", region: "on" },
  { key: "bet365-on", label: "bet365 (Ontario)", region: "on" },
  { key: "thescore-on", label: "theScore Bet (Ontario)", region: "on" },
  { key: "betway-on", label: "Betway (Ontario)", region: "on" },
  { key: "sportsinteraction", label: "Sports Interaction", region: "on" },
  { key: "bet99", label: "BET99", region: "on" },
  { key: "betano", label: "Betano", region: "on" },
];

export const MARKETS: { key: MarketKey; label: string }[] = [
  { key: "h2h", label: "Moneyline" },
  { key: "spreads", label: "Spread" },
  { key: "totals", label: "Total" },
];

export function leagueLabel(k?: string): string {
  return LEAGUES.find((l) => l.key === k)?.label ?? str(k).toUpperCase();
}

/** Display names of books that show up in consensus/best-price columns but aren't target-book choices. */
const OTHER_BOOK_LABELS: Record<string, string> = {
  betr: "Betr",
  betway: "Betway",
  betvictor: "BetVictor",
  tonybet: "TonyBet",
  tooniebet: "Tooniebet",
  betinia: "Betinia",
  circa: "Circa",
  pinnacle: "Pinnacle",
  bovada: "Bovada",
  betonline: "BetOnline",
  kalshi: "Kalshi",
  polymarket: "Polymarket",
};

export function bookLabel(k?: string): string {
  if (!k || typeof k !== "string") return str(k);
  const known = BOOKS.find((b) => b.key === k)?.label ?? OTHER_BOOK_LABELS[k];
  if (known) return known;
  // "-on" = the book's Ontario account ("betway-on" -> "Betway (Ontario)", not "Betway On").
  if (k.endsWith("-on")) return `${bookLabel(k.slice(0, -3))} (Ontario)`;
  return k.replace(/(^|[-_ ])(\w)/g, (_, s: string, c: string) => `${s ? " " : ""}${c.toUpperCase()}`);
}

/** "FanDuel, bet365 and DraftKings" */
export function bookList(keys: string[]): string {
  const labels = keys.filter((k) => typeof k === "string" && k).map(bookLabel);
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** Books a card was priced at: card.targetBooks, else request.targetBooks, else request.targetBook (older jobs). */
export function cardBooks(card: { targetBooks?: unknown; request?: { targetBooks?: unknown; targetBook?: unknown } }): string[] {
  const pick = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
  const a = pick(card.targetBooks);
  if (a.length) return a;
  const b = pick(card.request?.targetBooks);
  if (b.length) return b;
  return typeof card.request?.targetBook === "string" && card.request.targetBook ? [card.request.targetBook] : [];
}

export function marketLabel(k?: string): string {
  return MARKETS.find((m) => m.key === k)?.label ?? str(k);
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
  const s = str(c.selection);
  return p ? `${s} ${p}`.trim() : s;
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
