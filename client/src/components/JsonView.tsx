import { useState } from "react";

// Collapsible pretty JSON tree.

function Node({ name, value, depth }: { name?: string; value: unknown; depth: number }) {
  const isObj = value !== null && typeof value === "object";
  const [open, setOpen] = useState(depth < 1);

  const label = name !== undefined ? <span className="json-key">{name}: </span> : null;

  if (!isObj) {
    let cls = "json-null";
    let txt = "null";
    if (typeof value === "string") {
      cls = "json-str";
      txt = JSON.stringify(value);
    } else if (typeof value === "number") {
      cls = "json-num";
      txt = String(value);
    } else if (typeof value === "boolean") {
      cls = "json-bool";
      txt = String(value);
    } else if (value === undefined) {
      txt = "undefined";
    }
    return (
      <div className="json-row">
        {label}
        <span className={cls}>{txt}</span>
      </div>
    );
  }

  const isArr = Array.isArray(value);
  const entries = isArr ? (value as unknown[]).map((v, i) => [String(i), v] as const) : Object.entries(value as Record<string, unknown>);
  const summary = isArr ? `[${entries.length}]` : `{${entries.length}}`;

  return (
    <div className="json-row">
      <button type="button" className="json-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={`caret ${open ? "open" : ""}`}>▸</span>
        {label}
        <span className="json-summary">{summary}</span>
      </button>
      {open && (
        <div className="json-children">
          {entries.length === 0 ? (
            <div className="json-row json-null">empty</div>
          ) : (
            entries.map(([k, v]) => <Node key={k} name={k} value={v} depth={depth + 1} />)
          )}
        </div>
      )}
    </div>
  );
}

export function JsonView({ value }: { value: unknown }) {
  if (value === undefined || value === null) return <div className="muted">No structured data.</div>;
  return (
    <div className="json-view">
      <Node value={value} depth={0} />
    </div>
  );
}
