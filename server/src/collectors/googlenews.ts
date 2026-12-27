// Google News RSS: last-7-days headlines for the team plus an injury query.

import { XMLParser } from "fast-xml-parser";
import { fetchText, nowIso } from "../http.js";
import type { SourceRef, Worker } from "../types.js";

const rssUrl = (q: string) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text" });

const text = (v: any): string => (v == null ? "" : typeof v === "object" ? String(v["#text"] ?? "") : String(v));

export interface GNewsItem {
  title: string;
  url: string;
  source?: string;
  published?: string;
  query: string;
}

function parseFeed(xml: string, query: string): GNewsItem[] {
  const doc = parser.parse(xml);
  let items = doc?.rss?.channel?.item ?? [];
  if (!Array.isArray(items)) items = [items];
  return items.map((it: any) => {
    const source = text(it.source) || undefined;
    let title = text(it.title);
    // Google appends " - Source Name" to titles; strip it when it matches.
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const d = Date.parse(text(it.pubDate));
    return { title, url: text(it.link), source, published: Number.isFinite(d) ? new Date(d).toISOString() : text(it.pubDate) || undefined, query };
  });
}

export const googlenewsWorker: Worker = {
  id: "googlenews",
  kind: "collector",
  label: "Google News",
  description: "Last 7 days of headlines (general + injury query) from Google News RSS",
  async run(ctx) {
    const { req, signal, log } = ctx;
    // One-word names ("Duke", "Rangers", "Miami") and college programs pull in
    // other sports/teams; pin the sport keyword for those. Soccer is skipped
    // (UK outlets say "football").
    const sportWord: Record<string, string> = { football: "football", basketball: "basketball", baseball: "baseball", hockey: "hockey" };
    const word = sportWord[req.sport];
    const ambiguous = req.team.trim().split(/\s+/).length <= 1 || /college|ncaa|cfb|cbb/i.test(req.league ?? "");
    const pin = word && ambiguous && !new RegExp(`\\b${word}\\b`, "i").test(req.team) ? ` ${word}` : "";
    const queries = [`"${req.team}"${pin} when:7d`, `"${req.team}"${pin} injury OR injuries when:7d`];
    const sources: SourceRef[] = [];
    const errors: string[] = [];
    const results = await Promise.all(
      queries.map(async (q) => {
        const u = rssUrl(q);
        try {
          log(`Google News: ${q}`);
          const xml = await fetchText(u, { signal });
          sources.push({ title: `Google News: ${q}`, url: u, fetchedAt: nowIso() });
          return parseFeed(xml, q);
        } catch (e) {
          errors.push(`${q}: ${(e as Error).message}`);
          return [] as GNewsItem[];
        }
      }),
    );
    const seen = new Set<string>();
    const items: GNewsItem[] = [];
    for (const it of results.flat()) {
      const key = it.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(it);
    }
    items.sort((a, b) => (Date.parse(b.published ?? "") || 0) - (Date.parse(a.published ?? "") || 0));
    const out = items.slice(0, 40);
    log(`Google News: ${out.length} unique items`);
    if (!out.length) return { ok: false, error: errors.length ? errors.join("; ") : "No Google News results in the last 7 days", data: { items: [] }, sources };
    return { ok: true, data: { items: out, injuryItems: out.filter((i) => i.query.includes("injur")).length }, sources };
  },
};

export default googlenewsWorker;
