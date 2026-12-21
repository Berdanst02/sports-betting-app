import type { ReactNode } from "react";
import type { WorkerKind, WorkerStatus } from "../types";

export type Tone = "red" | "orange" | "yellow" | "blue" | "green" | "gray" | "purple" | "teal";

export function Chip({ tone = "gray", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`chip chip-${tone}`} title={title}>
      {children}
    </span>
  );
}

const KIND_LABEL: Record<WorkerKind, string> = {
  collector: "Collector",
  "claude-agent": "Claude agent",
  synthesizer: "Synthesizer",
};
const KIND_TONE: Record<WorkerKind, Tone> = {
  collector: "teal",
  "claude-agent": "purple",
  synthesizer: "blue",
};

export function KindBadge({ kind }: { kind: WorkerKind }) {
  return <Chip tone={KIND_TONE[kind] ?? "gray"}>{KIND_LABEL[kind] ?? kind}</Chip>;
}

const STATUS_TONE: Record<WorkerStatus, Tone> = {
  queued: "gray",
  running: "blue",
  done: "green",
  error: "red",
  skipped: "gray",
};

export function StatusPill({ status }: { status: WorkerStatus }) {
  return (
    <span className={`status-pill chip chip-${STATUS_TONE[status] ?? "gray"}`}>
      {status === "running" ? <span className="pulse-dot" /> : <span className={`dot dot-${status}`} />}
      {status}
    </span>
  );
}
