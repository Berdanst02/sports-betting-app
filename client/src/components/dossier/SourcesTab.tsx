import type { SourceRef } from "../../types";
import { formatDate, hostOf, isSafeUrl, str } from "../../util";
import { Empty } from "./common";

export function SourcesTab({ sources }: { sources: SourceRef[] }) {
  const seen = new Set<string>();
  const list = sources.filter((s) => {
    if (!s || !isSafeUrl(s.url) || seen.has(s.url)) return false;
    seen.add(s.url);
    return true;
  });
  if (!list.length) return <Empty>No sources listed.</Empty>;
  return (
    <ol className="source-list numbered">
      {list.map((s, i) => (
        <li key={i}>
          <a href={s.url} target="_blank" rel="noreferrer noopener">
            {str(s.title) || s.url}
          </a>
          <span className="muted small">
            {hostOf(s.url)}
            {s.fetchedAt ? ` · fetched ${formatDate(s.fetchedAt)}` : ""}
          </span>
        </li>
      ))}
    </ol>
  );
}
