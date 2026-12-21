import type { BetCandidate } from "../../betTypes";
import { Chip } from "../Chip";
import { CONF_TONE, VERDICT_TONE } from "./betUtil";

export const RG_TEXT = "For information only. No method guarantees profit. Bet responsibly — 1-800-GAMBLER.";

export function ResponsibleFooter() {
  return (
    <div className="rg-footer" role="note">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
        <path fill="currentColor" d="M12 2 3 6v6c0 5 3.8 9.7 9 10 5.2-.3 9-5 9-10V6l-9-4Zm-1 6h2v6h-2V8Zm0 8h2v2h-2v-2Z" />
      </svg>
      <span>{RG_TEXT}</span>
    </div>
  );
}

export function OddsSourceBanner() {
  return (
    <div className="alert alert-info">
      Using ESPN odds (one sportsbook, model-based edges). For real FanDuel prices + multi-book consensus, get a free key at{" "}
      <a href="https://the-odds-api.com" target="_blank" rel="noreferrer noopener">
        the-odds-api.com
      </a>{" "}
      and add <code>ODDS_API_KEY</code> to <code>server/.env</code>
    </div>
  );
}

export function ConfidenceChip({ c }: { c: BetCandidate["confidence"] | undefined }) {
  if (!c) return <span className="muted">--</span>;
  return <Chip tone={CONF_TONE[c] ?? "gray"}>{c}</Chip>;
}

export function VerdictChip({ ai }: { ai: BetCandidate["ai"] }) {
  if (!ai) return <span className="muted small">--</span>;
  return (
    <Chip tone={VERDICT_TONE[ai.verdict] ?? "gray"} title={ai.reason}>
      {ai.verdict}
    </Chip>
  );
}
