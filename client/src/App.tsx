import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getHealth, getJob, getWorkers, listJobs, MOCK_MODE, startBets, startHarvest, type Health, type JobSummary, type WorkerInfo } from "./api";
import type { BetAnalysisRequest } from "./betTypes";
import { BetCardView } from "./components/betlab/BetCardView";
import { BetLabForm } from "./components/betlab/BetLabForm";
import { OddsSourceBanner, ResponsibleFooter } from "./components/betlab/BetBits";
import { leagueLabel, bookList, cardBooks } from "./components/betlab/betUtil";
import { DossierView } from "./components/dossier/DossierView";
import { HarvestForm } from "./components/HarvestForm";
import { Header, type Section } from "./components/Header";
import { HistoryPanel } from "./components/HistoryPanel";
import { ResultDrawer } from "./components/ResultDrawer";
import { SwarmView } from "./components/SwarmView";
import { useHarvestStream, type WorkerState } from "./hooks/useHarvestStream";
import type { HarvestRequest, Job, WorkerResult } from "./types";

function errMsg(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

function initialSection(): Section {
  if (MOCK_MODE && new URLSearchParams(location.search).has("lab")) return "bets";
  try {
    return localStorage.getItem("section") === "bets" ? "bets" : "team";
  } catch {
    return "team";
  }
}

type OddsSource = NonNullable<BetAnalysisRequest["oddsSource"]>;

function readOddsSource(): OddsSource | null {
  try {
    const v = localStorage.getItem("oddsSource");
    return v === "auto" || v === "odds-api" || v === "chrome" || v === "espn" || v === "web" || v === "web-chrome" ? v : null;
  } catch {
    return null;
  }
}

type Meta = { team: string; sport: string; league?: string; model?: string; budget?: string };

function betMeta(req: BetAnalysisRequest | undefined, fallback?: string): Meta {
  const leagues = Array.isArray(req?.leagues) ? req.leagues.map(leagueLabel).join(", ") : "";
  const books = req ? bookList(cardBooks({ request: req })) : "";
  return {
    team: leagues ? `Bet Lab: ${leagues}` : fallback || "Bet Lab",
    sport: books ? `at ${books}` : "",
    model: req?.useClaude ? req.model : "quant only",
    budget: req ? req.budget ?? "medium" : undefined,
  };
}

function isBetJob(job: Job): boolean {
  return job.kind === "bets" || !!job.betRequest || !!job.betCard;
}

export default function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<WorkerInfo[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [view, setView] = useState<"form" | "job">("form");
  const [section, setSectionState] = useState<Section>(initialSection);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [openWorkerId, setOpenWorkerId] = useState<string | null>(null);
  const [loadingJob, setLoadingJob] = useState(false);
  // null = no saved choice yet; default depends on whether an Odds API key is configured.
  const [savedOddsSource, setSavedOddsSource] = useState<OddsSource | null>(readOddsSource);
  const oddsSource: OddsSource = savedOddsSource ?? (health?.hasOddsApiKey ? "odds-api" : "web");
  const chooseOddsSource = useCallback((s: OddsSource) => {
    try {
      localStorage.setItem("oddsSource", s);
    } catch {
      /* storage unavailable */
    }
    setSavedOddsSource(s);
  }, []);

  const { state, attach, loadJob, reset, setError } = useHarvestStream();
  const catalogRef = useRef<WorkerInfo[]>([]);
  catalogRef.current = catalog;

  const refreshHealth = useCallback(() => {
    getHealth()
      .then((h) => {
        setHealth(h);
        setHealthError(null);
      })
      .catch((e) => setHealthError(errMsg(e)));
  }, []);

  const refreshJobs = useCallback(() => {
    setJobsLoading(true);
    listJobs()
      .then((j) => {
        setJobs(j);
        setJobsError(null);
      })
      .catch((e) => setJobsError(errMsg(e)))
      .finally(() => setJobsLoading(false));
  }, []);

  useEffect(() => {
    refreshHealth();
    refreshJobs();
    getWorkers()
      .then((w) => {
        setCatalog(w);
        setCatalogError(null);
      })
      .catch((e) => setCatalogError(errMsg(e)));
    const t = window.setInterval(refreshHealth, 30000);
    return () => clearInterval(t);
  }, [refreshHealth, refreshJobs]);

  // Refresh history when a run finishes.
  useEffect(() => {
    if (state.status === "done" || state.status === "error") refreshJobs();
  }, [state.status, refreshJobs]);

  // The SSE "done" event carries no message: when a live run fails, fetch the job once to show why.
  useEffect(() => {
    if (state.status !== "error" || state.error || state.fromHistory || !state.jobId) return;
    let cancelled = false;
    getJob(state.jobId)
      .then((j) => {
        if (!cancelled && j.error) setError(j.error);
      })
      .catch(() => {
        /* keep the generic message */
      });
    return () => {
      cancelled = true;
    };
  }, [state.status, state.error, state.fromHistory, state.jobId, setError]);

  const openJob = useCallback(
    async (id: string) => {
      setHistoryOpen(false);
      setLoadingJob(true);
      setLaunchError(null);
      try {
        const job = await getJob(id);
        const bets = isBetJob(job);
        if (bets) {
          // Normalize kind so the stream hook treats it as a Bet Lab run.
          job.kind = "bets";
          setMeta(betMeta(job.betRequest ?? job.betCard?.request, job.req?.team));
        } else {
          setMeta({ team: job.req?.team ?? "Unknown team", sport: job.req?.sport ?? "", league: job.req?.league, model: job.req?.model, budget: job.req ? job.req.budget ?? "medium" : undefined });
        }
        setSectionState(bets ? "bets" : "team");
        if (job.status === "running") attach(job.id, bets ? "bets" : "team");
        else loadJob(job, catalogRef.current);
        setView("job");
        history.replaceState(null, "", `${location.search}#job=${encodeURIComponent(job.id)}`);
      } catch (e) {
        setLaunchError(`Could not load job ${id}: ${errMsg(e)}`);
      } finally {
        setLoadingJob(false);
      }
    },
    [attach, loadJob],
  );

  // Deep link: #job=<id>
  useEffect(() => {
    const m = /job=([^&]+)/.exec(location.hash);
    if (m) void openJob(decodeURIComponent(m[1]));
    // Dev mock: ?mock=1&lab=card opens the seeded Bet Lab card directly.
    else if (MOCK_MODE && new URLSearchParams(location.search).get("lab") === "card") void openJob("mock-bets-seed");
  }, [openJob]);

  const launch = async (req: HarvestRequest) => {
    setLaunching(true);
    setLaunchError(null);
    try {
      const { jobId } = await startHarvest(req);
      setMeta({ team: req.team, sport: req.sport, league: req.league, model: req.model, budget: req.budget ?? "medium" });
      attach(jobId);
      setView("job");
      history.replaceState(null, "", `${location.search}#job=${encodeURIComponent(jobId)}`);
      refreshJobs();
    } catch (e) {
      setLaunchError(`Launch failed: ${errMsg(e)}`);
    } finally {
      setLaunching(false);
    }
  };

  const launchBets = async (req: BetAnalysisRequest) => {
    setLaunching(true);
    setLaunchError(null);
    try {
      const { jobId } = await startBets(req);
      setMeta(betMeta(req));
      attach(jobId, "bets");
      setView("job");
      history.replaceState(null, "", `${location.search}#job=${encodeURIComponent(jobId)}`);
      refreshJobs();
    } catch (e) {
      setLaunchError(`Bet Lab launch failed: ${errMsg(e)}`);
    } finally {
      setLaunching(false);
    }
  };

  const newHarvest = () => {
    reset();
    setMeta(null);
    setView("form");
    setOpenWorkerId(null);
    history.replaceState(null, "", location.pathname + location.search);
  };

  const setSection = (s: Section) => {
    try {
      localStorage.setItem("section", s);
    } catch {
      /* storage unavailable */
    }
    setSectionState(s);
    // Leaving a job view returns to the chosen section's form (the job stays in History).
    if (view === "job" && s !== state.mode) newHarvest();
  };

  const results = useMemo(() => state.workers.map((w) => w.result).filter((r): r is WorkerResult => !!r), [state.workers]);
  const openWorker: WorkerState | null = openWorkerId ? (state.workers.find((w) => w.id === openWorkerId) ?? null) : null;
  const closeDrawer = useCallback(() => setOpenWorkerId(null), []);

  const subtitle = meta
    ? [meta.sport, meta.league?.toUpperCase(), meta.model, meta.budget ? `${meta.budget} budget` : null, state.fromHistory ? "loaded from history" : null].filter(Boolean).join(" · ")
    : undefined;

  return (
    <div className="app">
      <div className="bg-grid" aria-hidden />
      <Header
        section={section}
        onSection={setSection}
        health={health}
        healthError={healthError}
        onToggleHistory={() => setHistoryOpen((o) => !o)}
        onNew={newHarvest}
      />

      <main className="main">
        {launchError && (
          <div className="alert alert-error dismissable">
            <span>{launchError}</span>
            <button type="button" className="icon-btn" onClick={() => setLaunchError(null)} aria-label="Dismiss">
              ✕
            </button>
          </div>
        )}
        {loadingJob && (
          <div className="empty-state">
            <span className="spinner" /> Loading job...
          </div>
        )}

        {section === "bets" && health && health.hasOddsApiKey === false && oddsSource === "espn" && <OddsSourceBanner />}

        <div style={{ display: view === "form" && section === "bets" ? undefined : "none" }}>
          <BetLabForm
            hasApiKey={health?.hasApiKey}
            subscriptionReady={health?.subscription?.loggedIn}
            subscriptionError={health?.subscription?.error}
            hasOddsApiKey={health?.hasOddsApiKey}
            oddsSource={oddsSource}
            onOddsSourceChange={chooseOddsSource}
            busy={launching}
            onLaunch={launchBets}
          />
        </div>

        <div style={{ display: view === "form" && section === "team" ? undefined : "none" }}>
          <HarvestForm workers={catalog} workersError={catalogError} hasApiKey={health?.hasApiKey} subscriptionReady={health?.subscription?.loggedIn} subscriptionError={health?.subscription?.error} busy={launching} onLaunch={launch} />
        </div>

        {view === "job" && !loadingJob && state.mode === "bets" && (
          <>
            <div className="job-bar">
              <button type="button" className="btn btn-ghost" onClick={newHarvest}>
                ← New Bet Lab run
              </button>
              {state.jobId && <span className="muted small mono">job {state.jobId}</span>}
            </div>
            {!(state.fromHistory && state.workers.length === 0) && (
              <SwarmView
                state={state}
                title={meta?.team ?? "Bet Lab"}
                subtitle={subtitle}
                mergeLabel="analysis feeds the strategist"
                waitingLabel="Waiting for the Bet Lab pipeline to report in..."
                onOpen={(w) => setOpenWorkerId(w.id)}
              />
            )}
            {state.betCard ? (
              <BetCardView card={state.betCard} jobId={state.jobId} />
            ) : state.status === "running" ? (
              <div className="panel dossier-pending">
                <span className="spinner" />
                <div>
                  <div className="strong">Bet card pending</div>
                  <div className="muted small">Odds are pulled, priced by the quant engine, then checked by Claude analysts. The card appears when the pipeline finishes.</div>
                </div>
              </div>
            ) : (
              <div className="panel dossier-pending">
                <div className="muted">No bet card was produced for this run{state.error ? `: ${state.error}` : "."} Open the step cards above for their logs and raw results.</div>
              </div>
            )}
          </>
        )}

        {view === "job" && !loadingJob && state.mode === "team" && (
          <>
            <div className="job-bar">
              <button type="button" className="btn btn-ghost" onClick={newHarvest}>
                ← New harvest
              </button>
              {state.jobId && <span className="muted small mono">job {state.jobId}</span>}
            </div>
            <SwarmView
              state={state}
              title={meta?.team ? `${meta.team} swarm` : "Swarm"}
              subtitle={subtitle}
              onOpen={(w) => setOpenWorkerId(w.id)}
            />
            {state.dossier ? (
              <DossierView dossier={state.dossier} results={results} jobId={state.jobId} />
            ) : state.status === "running" ? (
              <div className="panel dossier-pending">
                <span className="spinner" />
                <div>
                  <div className="strong">Dossier pending</div>
                  <div className="muted small">The synthesizer will merge every worker's findings once the swarm finishes.</div>
                </div>
              </div>
            ) : (
              <div className="panel dossier-pending">
                <div className="muted">No dossier was produced for this job{state.error ? `: ${state.error}` : "."} Open the worker cards above for their raw results.</div>
              </div>
            )}
          </>
        )}
      </main>

      {section === "bets" && (
        <div className="rg-wrap">
          <ResponsibleFooter />
        </div>
      )}
      <footer className="footer muted small">Team Intel Swarm · data harvested from public sources; verify before acting.</footer>

      <HistoryPanel
        open={historyOpen}
        jobs={jobs}
        loading={jobsLoading}
        error={jobsError}
        activeId={state.jobId}
        onSelect={openJob}
        onRefresh={refreshJobs}
        onClose={() => setHistoryOpen(false)}
      />
      <ResultDrawer worker={openWorker} onClose={closeDrawer} />
    </div>
  );
}
