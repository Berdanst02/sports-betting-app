import type { Health } from "../api";
import { MOCK_MODE } from "../api";

export type Section = "team" | "bets";

interface Props {
  section: Section;
  onSection: (s: Section) => void;
  health: Health | null;
  healthError: string | null;
  onToggleHistory: () => void;
  onNew: () => void;
}

export function Header({ section, onSection, health, healthError, onToggleHistory, onNew }: Props) {
  let pill;
  if (healthError) {
    pill = (
      <div className="key-pill key-pill-bad" title={healthError}>
        <span className="dot dot-error" /> Server offline
        <span className="key-pill-hint">start the server on :8787</span>
      </div>
    );
  } else if (!health) {
    pill = (
      <div className="key-pill">
        <span className="dot dot-queued" /> Checking server...
      </div>
    );
  } else if (health.hasApiKey || health.subscription?.loggedIn) {
    const parts = [health.subscription?.loggedIn && "Claude subscription", health.hasApiKey && "API key"].filter(Boolean);
    pill = (
      <div className="key-pill key-pill-ok">
        <span className="dot dot-done" /> {parts.join(" + ")} ready
      </div>
    );
  } else {
    pill = (
      <div className="key-pill key-pill-warn" title="Web collectors still work without a key; Claude agents and the synthesizer will be skipped.">
        <span className="dot dot-warn" /> Claude not connected
        <span className="key-pill-hint">
          run <code>claude auth login</code> or add <code>ANTHROPIC_API_KEY</code> to <code>server/.env</code>
        </span>
      </div>
    );
  }

  return (
    <header className="app-header">
      <button type="button" className="brand" onClick={onNew} title="New harvest">
        <span className="brand-logo" aria-hidden>
          <svg viewBox="0 0 64 64" width="30" height="30">
            <defs>
              <linearGradient id="hg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#38f2c5" />
                <stop offset="1" stopColor="#5b8cff" />
              </linearGradient>
            </defs>
            <circle cx="32" cy="32" r="18" fill="none" stroke="url(#hg)" strokeWidth="4" />
            <circle cx="32" cy="32" r="6" fill="url(#hg)" />
            <circle cx="32" cy="10" r="4" fill="#38f2c5" />
            <circle cx="52" cy="40" r="4" fill="#5b8cff" />
            <circle cx="12" cy="40" r="4" fill="#9b7bff" />
          </svg>
        </span>
        <span className="brand-text">
          <span className="brand-name">Team Intel Swarm</span>
          <span className="brand-sub">parallel sports intelligence harvester</span>
        </span>
      </button>
      <nav className="section-tabs" aria-label="Sections">
        {(
          [
            { key: "team", label: "Team Intel" },
            { key: "bets", label: "Bet Lab" },
          ] as { key: Section; label: string }[]
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            className={`section-tab ${section === t.key ? "active" : ""}`}
            aria-current={section === t.key ? "page" : undefined}
            onClick={() => onSection(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <div className="header-right">
        {MOCK_MODE && <span className="chip chip-orange">MOCK MODE</span>}
        {pill}
        <button type="button" className="btn btn-ghost" onClick={onToggleHistory}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
            <path fill="currentColor" d="M13 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-2.05-4.95L15 10h7V3l-2.64 2.64A8.96 8.96 0 0 0 13 3Zm-1 5v5l4.25 2.52.77-1.28L13.5 12.2V8H12Z" />
          </svg>
          History
        </button>
      </div>
    </header>
  );
}
