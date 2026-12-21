import type { ReactNode } from "react";

export function Empty({ children }: { children?: ReactNode }) {
  return <div className="empty-state small">{children ?? "Nothing reported."}</div>;
}

export function Section({ title, children, count, tone }: { title: string; children: ReactNode; count?: number; tone?: string }) {
  return (
    <section className={`d-section ${tone ? `d-section-${tone}` : ""}`}>
      <h3>
        {title}
        {count !== undefined && <span className="count">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

export function BulletList({ items, empty }: { items: string[]; empty?: string }) {
  const clean = items.filter((x) => typeof x === "string" && x.trim());
  if (!clean.length) return <Empty>{empty}</Empty>;
  return (
    <ul className="d-bullets">
      {clean.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}
