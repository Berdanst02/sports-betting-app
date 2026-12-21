import { useState } from "react";
import type { Game, Injury, NewsItem, Player, SourceRef, TeamDossier, WorkerResult } from "../../types";
import { arr, copyText, downloadJson, formatDate, slug, str } from "../../util";
import { BettingTab } from "./BettingTab";
import { GamesTab } from "./GamesTab";
import { InjuriesTab } from "./InjuriesTab";
import { NewsTab } from "./NewsTab";
import { OverviewTab } from "./OverviewTab";
import { RosterTab } from "./RosterTab";
import { SourcesTab } from "./SourcesTab";

type TabKey = "overview" | "roster" | "injuries" | "games" | "news" | "betting" | "sources";

interface Props {
  dossier: TeamDossier;
  results: WorkerResult[];
  jobId: string | null;
}

/** Plain-text version of the summary for clipboard. */
function summaryText(d: TeamDossier): string {
  const lines: string[] = [];
  lines.push(`${str(d.team)}${d.league ? ` (${str(d.league).toUpperCase()})` : ""}`);
  const facts = [d.record && `Record: ${str(d.record)}`, d.standing && `Standing: ${str(d.standing)}`, d.coach && `Coach: ${str(d.coach)}`]
    .filter(Boolean)
    .join(" | ");
  if (facts) lines.push(facts);
  lines.push("");
  lines.push(str(d.summary).replace(/\*\*|__/g, "").trim());
  const insights = arr<string>(d.keyInsights).map(str).filter(Boolean);
  if (insights.length) {
    lines.push("", "Key insights:");
    insights.forEach((x) => lines.push(`- ${x}`));
  }
  const inj = arr<Injury>(d.injuries).filter(Boolean);
  if (inj.length) {
    lines.push("", "Injuries:");
    inj.forEach((x) => lines.push(`- ${str(x.player)}${x.position ? ` (${str(x.position)})` : ""}: ${str(x.status)}${x.injury ? `, ${str(x.injury)}` : ""}`));
  }
  return lines.join("\n");
}

export function DossierView({ dossier: d, results, jobId }: Props) {
  const [tab, setTab] = useState<TabKey>("overview");
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);

  const roster = arr<Player>(d.roster);
  const injuries = arr<Injury>(d.injuries);
  const recent = arr<Game>(d.recentGames);
  const upcoming = arr<Game>(d.upcomingGames);
  const news = arr<NewsItem>(d.news);
  const sources = arr<SourceRef>(d.sources);
  const lineCount = arr(d.betting?.lines).length;

  const tabs: { key: TabKey; label: string; count?: number }[] = [
    { key: "overview", label: "Overview" },
    { key: "roster", label: "Roster", count: roster.length },
    { key: "injuries", label: "Injuries", count: injuries.length },
    { key: "games", label: "Games", count: recent.length + upcoming.length },
    { key: "news", label: "News", count: news.length },
    { key: "betting", label: "Betting", count: lineCount },
    { key: "sources", label: "Sources", count: sources.length },
  ];

  const exportJson = () => {
    downloadJson(`${slug(str(d.team))}-dossier-${new Date().toISOString().slice(0, 10)}.json`, {
      jobId,
      exportedAt: new Date().toISOString(),
      dossier: d,
      results,
    });
  };

  const copy = async () => {
    const ok = await copyText(summaryText(d));
    setCopied(ok ? "ok" : "fail");
    setTimeout(() => setCopied(null), 1800);
  };

  return (
    <section className="panel dossier">
      <div className="dossier-hero">
        <div>
          <div className="eyebrow">Team dossier</div>
          <h2 className="dossier-team">{str(d.team) || "Unknown team"}</h2>
          <div className="dossier-sub">
            <span className="cap">{str(d.sport)}</span>
            {d.league && <span className="upper">{str(d.league)}</span>}
            {d.generatedAt && <span>generated {formatDate(str(d.generatedAt))}</span>}
          </div>
        </div>
        <div className="row-gap">
          <button type="button" className="btn btn-ghost" onClick={copy}>
            {copied === "ok" ? "Copied" : copied === "fail" ? "Copy failed" : "Copy summary"}
          </button>
          <button type="button" className="btn btn-primary" onClick={exportJson}>
            Export JSON
          </button>
        </div>
      </div>

      <nav className="tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`tab ${tab === t.key ? "active" : ""}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            {t.count !== undefined && <span className="tab-count">{t.count}</span>}
          </button>
        ))}
      </nav>

      <div className="tab-body" role="tabpanel">
        {tab === "overview" && <OverviewTab d={d} />}
        {tab === "roster" && <RosterTab roster={roster} />}
        {tab === "injuries" && <InjuriesTab injuries={injuries} />}
        {tab === "games" && <GamesTab recent={recent} upcoming={upcoming} />}
        {tab === "news" && <NewsTab news={news} />}
        {tab === "betting" && <BettingTab betting={d.betting} />}
        {tab === "sources" && <SourcesTab sources={sources} />}
      </div>
    </section>
  );
}
