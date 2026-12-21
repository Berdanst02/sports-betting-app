import type { NewsItem } from "../../types";
import { formatDay, hostOf, isSafeUrl, str } from "../../util";
import { Chip } from "../Chip";
import { Empty } from "./common";

const TONE = { positive: "green", negative: "red", neutral: "gray" } as const;

export function NewsTab({ news }: { news: NewsItem[] }) {
  const items = news.filter((n) => n && (n.title || n.summary));
  if (!items.length) return <Empty>No news items collected.</Empty>;
  return (
    <div className="news-grid">
      {items.map((n, i) => {
        const safe = isSafeUrl(n.url);
        const sentiment = n.sentiment && TONE[n.sentiment] ? n.sentiment : undefined;
        return (
          <article key={i} className={`news-card ${sentiment ? `news-${sentiment}` : ""}`}>
            <div className="news-meta">
              <span>{str(n.source) || (safe ? hostOf(n.url!) : "")}</span>
              {n.published && <span>{formatDay(str(n.published))}</span>}
              {sentiment && <Chip tone={TONE[sentiment]}>{sentiment}</Chip>}
            </div>
            <h4>
              {safe ? (
                <a href={n.url} target="_blank" rel="noreferrer noopener">
                  {str(n.title) || n.url}
                </a>
              ) : (
                str(n.title)
              )}
            </h4>
            {n.summary && <p>{str(n.summary)}</p>}
          </article>
        );
      })}
    </div>
  );
}
