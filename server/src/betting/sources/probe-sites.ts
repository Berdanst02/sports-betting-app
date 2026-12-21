// Probe public odds-comparison pages with plain HTTP (no keys, no private APIs, no bot/geo workarounds).
//   npx tsx src/betting/sources/probe-sites.ts            NFL x3 (consistency) + NBA + NHL for every site
//   npx tsx src/betting/sources/probe-sites.ts --quick    one request per site/league
// Prints one row per (site, league): HTTP status, where the odds live in the HTML, books, markets, consistency.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const DELAY_MS = 1500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Lg = "nfl" | "nba" | "nhl";
interface Site {
  name: string;
  url: (l: Lg) => string;
}
const SITES: Site[] = [
  { name: "ActionNetwork", url: (l) => `https://www.actionnetwork.com/${l}/odds` },
  {
    name: "SportsbookReview",
    url: (l) => `https://www.sportsbookreview.com/betting-odds/${{ nfl: "nfl-football", nba: "nba-basketball", nhl: "nhl-hockey" }[l]}/`,
  },
  { name: "VegasInsider", url: (l) => `https://www.vegasinsider.com/${l}/odds/las-vegas/` },
  {
    name: "Covers",
    url: (l) => `https://www.covers.com/sport/${{ nfl: "football/nfl", nba: "basketball/nba", nhl: "hockey/nhl" }[l]}/odds`,
  },
  { name: "OddsShark", url: (l) => `https://www.oddsshark.com/${l}/odds` },
  {
    name: "Oddschecker",
    url: (l) => `https://www.oddschecker.com/us/${{ nfl: "football/nfl", nba: "basketball/nba", nhl: "ice-hockey/nhl" }[l]}`,
  },
];

const BOOKS: [string, RegExp][] = [
  ["fanduel", /fanduel/i],
  ["draftkings", /draftkings/i],
  ["betmgm", /betmgm/i],
  ["caesars", /caesars/i],
  ["bet365", /bet365/i],
  ["betrivers", /betrivers/i],
  ["fanatics", /fanatics/i],
  ["espnbet", /espn ?bet/i],
  ["hardrock", /hard ?rock/i],
  ["pinnacle", /pinnacle/i],
];

interface Probe {
  status: number | string;
  finalUrl: string;
  bytes: number;
  where: string; // how odds are embedded
  books: string[]; // books that actually carry prices (structured) or are mentioned (text scan)
  markets: string[];
  games: number;
  fingerprint: string; // for consistency comparison
  note: string;
}

function nextData(html: string): any | undefined {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]);
  } catch {
    return undefined;
  }
}

function analyze(site: string, html: string): Omit<Probe, "status" | "finalUrl" | "bytes"> {
  const nd = nextData(html);
  const pp = nd?.props?.pageProps;
  // Action Network: pageProps.scoreboardResponse.games[].markets[bookId].event.{moneyline,spread,total}
  if (pp?.scoreboardResponse?.games) {
    const all = pp.allBooks ?? {};
    const games: any[] = pp.scoreboardResponse.games;
    const books = new Set<string>();
    const markets = new Set<string>();
    let priced = 0;
    for (const g of games)
      for (const [id, m] of Object.entries<any>(g.markets ?? {})) {
        const ev = m?.event ?? {};
        for (const k of ["moneyline", "spread", "total"])
          if (ev[k]?.some((o: any) => typeof o?.odds === "number")) {
            markets.add(k);
            books.add(String(all[id]?.display_name ?? id));
            priced++;
          }
      }
    const upcoming = games.filter((g) => g.status === "scheduled").length;
    return {
      where: "__NEXT_DATA__ scoreboardResponse (JSON)",
      books: [...books],
      markets: [...markets],
      games: games.length,
      fingerprint: `${games.length}g/${upcoming}up/${priced}mk`,
      note: `${upcoming} scheduled; all 3 markets per book in one page`,
    };
  }
  // SportsbookReview: pageProps.oddsTables[].oddsTableModel.{sportsbooks,gameRows[].oddsViews[]}
  if (pp?.oddsTables) {
    const books = new Set<string>();
    let games = 0;
    let priced = 0;
    for (const t of pp.oddsTables) {
      for (const b of t?.oddsTableModel?.sportsbooks ?? []) books.add(b.machineName);
      for (const r of t?.oddsTableModel?.gameRows ?? []) {
        games++;
        priced += (r.oddsViews ?? []).filter((v: any) => v?.currentLine).length;
      }
    }
    return {
      where: "__NEXT_DATA__ oddsTables (JSON)",
      books: [...books],
      markets: ["spread (this page; ML/totals are separate pages)"],
      games,
      fingerprint: `${games}g/${priced}views`,
      note: `region=${pp.regionCode ?? "?"}/${pp.countryCode ?? "?"} (book list is geo-dependent)`,
    };
  }
  // Server-rendered tables: book mentions + priced cells
  const priceCells = (html.match(/>\s*[+-]\d{3,4}\s*</g) ?? []).length;
  const dataBooks = [...new Set([...html.matchAll(/data-book="([^"]+)"/g)].map((m) => m[1]))];
  const books = dataBooks.length ? dataBooks : BOOKS.filter(([, re]) => re.test(html)).map(([k]) => k);
  const markets = ["moneyline", "spread", "total"].filter((k) => new RegExp(k, "i").test(html));
  const blocked = /captcha|access denied|cloudflare|just a moment|are you a robot/i.test(html) && priceCells < 5;
  return {
    where: blocked ? "BLOCKED (bot page)" : priceCells ? "server-rendered HTML table" : "no prices in HTML (client-rendered?)",
    books: priceCells ? books : [],
    markets: priceCells ? markets : [],
    games: 0,
    fingerprint: `${priceCells}cells`,
    note: dataBooks.length ? "data-book attrs" : priceCells ? "book list = text mentions (unverified)" : "",
  };
}

async function probe(url: string): Promise<Probe> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" },
      redirect: "follow",
      signal: AbortSignal.timeout(20000),
    });
    const html = await res.text();
    const base = { status: res.status, finalUrl: res.url, bytes: html.length };
    if (!res.ok)
      return { ...base, where: res.status === 403 ? "BLOCKED (403)" : `HTTP ${res.status}`, books: [], markets: [], games: 0, fingerprint: "-", note: "" };
    return { ...base, ...analyze(url, html) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { status: "ERR", finalUrl: url, bytes: 0, where: msg, books: [], markets: [], games: 0, fingerprint: "-", note: "" };
  }
}

async function main() {
  const quick = process.argv.includes("--quick");
  const rows: string[][] = [];
  for (const site of SITES) {
    for (const lg of ["nfl", "nba", "nhl"] as Lg[]) {
      const n = lg === "nfl" && !quick ? 3 : 1;
      const runs: Probe[] = [];
      for (let i = 0; i < n; i++) {
        if (i) await sleep(3000);
        runs.push(await probe(site.url(lg)));
      }
      await sleep(DELAY_MS);
      const p = runs[0];
      const fps = runs.map((r) => r.fingerprint);
      const consistency = n === 1 ? "-" : new Set(fps).size === 1 ? `same x${n}` : fps.join(" | ");
      const redirect = p.finalUrl.replace(/#.*/, "") !== site.url(lg) ? ` -> ${p.finalUrl}` : "";
      const works = p.status === 200 && p.books.length > 0 && !p.where.startsWith("BLOCKED");
      rows.push([
        site.name,
        lg,
        String(p.status),
        works ? "YES" : "no",
        p.books.some((b) => /fanduel/i.test(b)) ? "yes" : "no",
        p.where,
        p.books.slice(0, 14).join(",") + (p.books.length > 14 ? `,+${p.books.length - 14}` : ""),
        p.markets.join(","),
        consistency,
        (p.note + redirect).trim(),
      ]);
      console.error(`probed ${site.name} ${lg}: ${p.status} ${p.where}`);
    }
  }
  const head = ["site", "lg", "http", "works", "FanDuel", "where", "books", "markets", "consistency(3x)", "notes"];
  const all = [head, ...rows];
  const w = head.map((_, i) => Math.min(60, Math.max(...all.map((r) => r[i].length))));
  for (const r of all) console.log(r.map((c, i) => (c.length > w[i] ? c.slice(0, w[i] - 1) + "~" : c.padEnd(w[i]))).join(" | "));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
