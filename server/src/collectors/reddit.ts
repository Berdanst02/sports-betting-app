// Reddit: recent posts mentioning the team + hot posts from the team
// subreddit. Reddit frequently blocks unauthenticated clients (403/429);
// we try JSON first, then Atom RSS, and fail gracefully.

import { XMLParser } from "fast-xml-parser";
import { fetchJson, fetchText, nowIso } from "../http.js";
import type { SourceRef, Worker } from "../types.js";
import { errMsg, norm } from "./espnShared.js";

const HEADERS = { "User-Agent": "TeamIntelHarvester/1.0 (personal research tool)" };
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text" });

export interface RedditPost {
  title: string;
  url: string;
  subreddit?: string;
  score?: number;
  numComments?: number;
  created?: string;
  selftext?: string;
}

const trim = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t ? (t.length > n ? t.slice(0, n) + "..." : t) : undefined;
};
const stripHtml = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");

function fromJson(j: any): RedditPost[] {
  return ((j?.data?.children ?? []) as any[])
    .map((c) => c.data)
    .filter(Boolean)
    .map((d) => ({
      title: d.title,
      url: `https://www.reddit.com${d.permalink}`,
      subreddit: d.subreddit,
      score: d.score,
      numComments: d.num_comments,
      created: d.created_utc ? new Date(d.created_utc * 1000).toISOString() : undefined,
      selftext: trim(d.selftext, 300),
    }));
}

function fromAtom(text: string): RedditPost[] {
  const doc = xml.parse(text);
  let entries = doc?.feed?.entry ?? [];
  if (!Array.isArray(entries)) entries = [entries];
  return entries.map((e: any) => {
    const content = typeof e.content === "object" ? e.content["#text"] : e.content;
    return {
      title: typeof e.title === "object" ? e.title["#text"] : e.title,
      url: e.link?.["@_href"] ?? "",
      subreddit: e.category?.["@_term"],
      created: e.published ?? e.updated,
      selftext: content ? trim(stripHtml(String(content)), 300) : undefined,
    };
  });
}

export const redditWorker: Worker = {
  id: "reddit",
  kind: "collector",
  label: "Reddit",
  description: "Recent Reddit posts about the team and hot posts from the team subreddit",
  async run(ctx) {
    const { req, signal, log } = ctx;
    const sources: SourceRef[] = [];
    const errors: string[] = [];
    const q = encodeURIComponent(req.team);

    const tryJson = async (u: string, label: string) => {
      try {
        const j = await fetchJson(u, { signal, headers: HEADERS, retries: 0, timeoutMs: 10000 });
        sources.push({ title: `Reddit ${label}`, url: u, fetchedAt: nowIso() });
        return j;
      } catch (e) {
        errors.push(`${label}: ${errMsg(e).replace(/ for https?:\S+/, "")}`);
        return undefined;
      }
    };
    const tryRss = async (u: string, label: string) => {
      try {
        const t = await fetchText(u, { signal, headers: HEADERS, retries: 0, timeoutMs: 10000 });
        sources.push({ title: `Reddit ${label}`, url: u, fetchedAt: nowIso() });
        return fromAtom(t);
      } catch (e) {
        errors.push(`${label} (rss): ${errMsg(e).replace(/ for https?:\S+/, "")}`);
        return undefined;
      }
    };

    // 1) Site-wide search.
    log("Searching Reddit (past week)...");
    let searchPosts: RedditPost[] | undefined;
    const sj = await tryJson(`https://www.reddit.com/search.json?q=${q}&sort=new&t=week&limit=25`, "search");
    if (sj) searchPosts = fromJson(sj);
    else searchPosts = await tryRss(`https://www.reddit.com/search.rss?q=${q}&sort=new&t=week&limit=25`, "search");

    // 2) Team subreddit: discover via subreddit search, else guess names.
    let subreddit: string | undefined;
    const subj: any = await tryJson(`https://www.reddit.com/subreddits/search.json?q=${q}&limit=10`, "subreddit search");
    if (subj) {
      const subs: any[] = (subj?.data?.children ?? []).map((c: any) => c.data).filter((d: any) => d && !d.over18);
      const qn = norm(req.team).replace(/ /g, "");
      subreddit = (subs.find((s) => norm(s.display_name).replace(/ /g, "") === qn) ?? subs.sort((a, b) => (b.subscribers ?? 0) - (a.subscribers ?? 0))[0])?.display_name;
    }
    const guesses = subreddit
      ? [subreddit]
      : [req.team.replace(/[^A-Za-z0-9]/g, ""), req.team.trim().split(/\s+/).pop() ?? ""].filter((s, i, a) => s.length >= 3 && a.indexOf(s) === i);

    let hotPosts: RedditPost[] | undefined;
    for (const sub of guesses) {
      log(`Fetching r/${sub} hot posts...`);
      const hj = await tryJson(`https://www.reddit.com/r/${sub}/hot.json?limit=25`, `r/${sub}`);
      hotPosts = hj ? fromJson(hj) : await tryRss(`https://www.reddit.com/r/${sub}/hot.rss?limit=25`, `r/${sub}`);
      if (hotPosts?.length) {
        subreddit = sub;
        break;
      }
    }

    const posts = [...(searchPosts ?? []), ...(hotPosts ?? [])];
    const seen = new Set<string>();
    const unique = posts.filter((p) => p.url && !seen.has(p.url) && seen.add(p.url));
    log(`Reddit: ${searchPosts?.length ?? 0} search posts, ${hotPosts?.length ?? 0} hot posts${subreddit ? ` (r/${subreddit})` : ""}`);
    if (!unique.length) {
      return {
        ok: false,
        error: `Reddit unavailable (likely blocking unauthenticated requests): ${errors.slice(0, 4).join("; ") || "no posts found"}`,
        data: { posts: [], subreddit, errors },
        sources,
      };
    }
    return {
      ok: true,
      data: { subreddit, searchPosts: searchPosts ?? [], hotPosts: hotPosts ?? [], posts: unique, errors: errors.length ? errors : undefined },
      sources,
    };
  },
};

export default redditWorker;
