// npx tsx --test src/betting/sources/web/merge.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameTeam, mergeGames } from "../webOdds.js";

test("sameTeam", () => {
  assert.ok(sameTeam("Iowa State Cyclones", "Iowa State"));
  assert.ok(sameTeam("Kansas City Chiefs", "Chiefs"));
  assert.ok(sameTeam("Miami (FL) Hurricanes", "Miami (FL)"));
  assert.ok(sameTeam("St. John's Red Storm", "St John's"));
  assert.ok(sameTeam("LA Clippers", "Los Angeles Clippers"));
  assert.ok(sameTeam("Michigan St. Spartans", "Michigan State"));
  assert.ok(!sameTeam("East Carolina Pirates", "Eastate Carolina"));
  assert.ok(!sameTeam("LA Clippers", "Los Angeles Lakers"));
  assert.ok(!sameTeam("Northern Arizona Lumberjacks", "Arizona"));
  assert.ok(!sameTeam("Northern Arizona Lumberjacks", "Arizona Wildcats"));
  assert.ok(!sameTeam("Iowa State Cyclones", "Iowa"));
  assert.ok(!sameTeam("Iowa Hawkeyes", "Iowa State Cyclones"));
});

test("mergeGames needs both teams and handles swaps", () => {
  const t = "2026-12-21T23:00:00Z";
  const g = (id: string, home: string, away: string, book: string, hp: number, ap: number) => ({
    id, league: "ncaab" as const, sport: "basketball" as const, commence: t, home, away,
    markets: [{ book, key: "h2h" as const, outcomes: [{ name: home, price: hp }, { name: away, price: ap }] }],
  });
  const base = [g("a", "Iowa State Cyclones", "Northern Arizona Lumberjacks", "fanduel", -20000, 3000)];
  // different game sharing a substring: must NOT merge
  mergeGames(base, [g("b", "Arizona Wildcats", "Northern Colorado", "betmgm", -130, 110)]);
  assert.equal(base.length, 2);
  assert.equal(base[0].markets.length, 1);
  // same game listed home/away swapped: merges with correct names
  mergeGames(base, [g("c", "Northern Arizona", "Iowa State", "draftkings", 2500, -15000)]);
  const dk = base[0].markets.find((m) => m.book === "draftkings")!;
  assert.deepEqual(dk.outcomes.find((o) => o.name === "Iowa State Cyclones")!.price, -15000);
});

import { dropOutliers } from "../webOdds.js";
test("dropOutliers removes a moneyline far from all other books", () => {
  const mk = (book: string, hp: number, ap: number) => ({ book, key: "h2h" as const, outcomes: [{ name: "H", price: hp }, { name: "A", price: ap }] });
  const g = { id: "x", league: "ncaab" as const, sport: "basketball" as const, commence: "2026-12-21T23:00:00Z", home: "H", away: "A",
    markets: [mk("a", -5000, 1800), mk("b", -6000, 2000), mk("c", -4000, 1500), mk("bad", 110, -130)] };
  const d = dropOutliers([g]);
  assert.equal(d.length, 1);
  assert.deepEqual(g.markets.map((m) => m.book), ["a", "b", "c"]);
});

test("mergeChromeResults: direct FanDuel replaces page FanDuel only when directWins", async () => {
  const { mergeChromeResults } = await import("../chrome.js");
  const base = () => [
    {
      id: "g1", league: "nba" as const, sport: "basketball" as const, commence: "2026-12-24T00:00:00Z",
      home: "Los Angeles Lakers", away: "Philadelphia 76ers",
      markets: [
        { key: "h2h" as const, book: "fanduel", lastUpdate: "", outcomes: [{ name: "Los Angeles Lakers", price: -150 }, { name: "Philadelphia 76ers", price: 130 }] },
        { key: "h2h" as const, book: "draftkings", lastUpdate: "", outcomes: [{ name: "Los Angeles Lakers", price: -145 }, { name: "Philadelphia 76ers", price: 125 }] },
      ],
    },
  ];
  const res = [{
    task: { id: "chrome-fanduel-nba", label: "FanDuel · NBA", kind: "fanduel" as const, league: "nba" as const },
    status: "ok",
    games: [{ away: "76ers", home: "Lakers", start: "2026-12-24T00:10:00Z", books: [{ book: "FanDuel", ml_away: 135, ml_home: -160 }] }],
  }] as any;
  const fd = (gs: any[]) => gs[0].markets.find((m: any) => m.book === "fanduel" && m.key === "h2h").outcomes.map((o: any) => o.price);
  const w: string[] = [];
  assert.deepEqual(fd(mergeChromeResults(base() as any, res, w, { directWins: true })), [-160, 135]);
  assert.ok(w.some((x) => /1 FanDuel market/.test(x)));
  assert.deepEqual(fd(mergeChromeResults(base() as any, res, [])), [-150, 130]);
});

test("sameTeam: school qualifiers, aliases and spelling variants", () => {
  // different schools / clubs that share words
  assert.ok(!sameTeam("Western Kentucky", "Kentucky"));
  assert.ok(!sameTeam("West Virginia", "Virginia"));
  assert.ok(!sameTeam("Central Michigan", "Michigan"));
  assert.ok(!sameTeam("Texas", "Texas Tech Red Raiders"));
  assert.ok(!sameTeam("Texas", "Texas A&M Aggies"));
  assert.ok(!sameTeam("Miami", "Miami (OH) RedHawks"));
  assert.ok(!sameTeam("Florida", "Florida Atlantic Owls"));
  assert.ok(!sameTeam("Southern", "Southern Miss"));
  assert.ok(!sameTeam("Northwestern", "Northwestern State Demons"));
  assert.ok(!sameTeam("Northwestern", "Northwestern State"));
  assert.ok(!sameTeam("Manchester", "Manchester City"));
  assert.ok(!sameTeam("Milan", "Inter Milan"));
  assert.ok(!sameTeam("Penn", "Penn State"));
  // same team, different spelling
  assert.ok(sameTeam("Michigan St.", "Michigan State Spartans"));
  assert.ok(sameTeam("Northwestern", "Northwestern Wildcats")); // ScoresAndOdds vs VegasInsider (was listed twice)
  assert.ok(sameTeam("Northeastern", "Northeastern Huskies"));
  assert.ok(sameTeam("UConn Huskies", "Connecticut Huskies"));
  assert.ok(sameTeam("SE Louisiana", "Southeastern Louisiana Lions"));
  assert.ok(sameTeam("St. John's", "Saint John's Red Storm"));
  assert.ok(sameTeam("St. Johns Red Storm", "St. John's"));
  assert.ok(sameTeam("Saint Joseph S Hawks", "Saint Joseph's Hawks"));
  assert.ok(sameTeam("Mount St. Mary's", "Mount Saint Mary's Mountaineers"));
  assert.ok(sameTeam("St. Louis Blues", "St Louis Blues"));
  assert.ok(sameTeam("Man Utd", "Manchester United"));
  assert.ok(sameTeam("Brighton & Hove Albion", "Brighton and Hove Albion"));
  assert.ok(sameTeam("Atlético Madrid", "Atletico Madrid"));
  assert.ok(sameTeam("Bayern München", "Bayern Munich"));
  assert.ok(sameTeam("Inter", "Inter Milan"));
  assert.ok(sameTeam("Tottenham", "Tottenham Hotspur"));
});

test("mergeGames: soccer kickoff listed hours off still merges; basketball doesn't", () => {
  const g = (id: string, league: any, sport: any, t: string, home: string, away: string, book: string) => ({
    id, league, sport, commence: t, home, away,
    markets: [{ book, key: "h2h" as const, outcomes: [{ name: home, price: -120 }, { name: away, price: 300 }, { name: "Draw", price: 300 }] }],
  });
  const base = [g("an", "epl", "soccer", "2026-12-26T20:00:00Z", "Newcastle United", "Manchester City", "fanduel")];
  mergeGames(base, [g("cv", "epl", "soccer", "2026-12-26T15:00:00Z", "Newcastle", "Manchester City", "bet99")]);
  assert.equal(base.length, 1);
  assert.deepEqual(base[0].markets.map((m) => m.book), ["fanduel", "bet99"]);
  assert.ok(base[0].markets[1].outcomes.some((o) => o.name === "Newcastle United"));
  const nba = [g("a", "nba", "basketball", "2026-12-26T20:00:00Z", "Boston Celtics", "Miami Heat", "fanduel")];
  mergeGames(nba, [g("b", "nba", "basketball", "2026-12-26T15:00:00Z", "Boston Celtics", "Miami Heat", "betmgm")]);
  assert.equal(nba.length, 2);
});

test("dropOutliers: stale moneyline with many books, alternate / stale spread and total lines", () => {
  const H = "Knicks", A = "Spurs";
  const ml = (book: string, hp: number, ap: number) => ({ book, key: "h2h" as const, outcomes: [{ name: H, price: hp }, { name: A, price: ap }] });
  const sp = (book: string, hpt: number, hp = -110, ap = -110) => ({ book, key: "spreads" as const, outcomes: [{ name: H, price: hp, point: hpt }, { name: A, price: ap, point: -hpt }] });
  const tot = (book: string, pt: number) => ({ book, key: "totals" as const, outcomes: [{ name: "Over", price: -110, point: pt }, { name: "Under", price: -110, point: pt }] });
  const g = { id: "x", league: "nba" as const, sport: "basketball" as const, commence: "2026-12-25T17:00:00Z", home: H, away: A,
    markets: [
      ml("a", 137, -162), ml("b", 142, -168), ml("c", 133, -158), ml("d", 130, -155), ml("e", 145, -175), ml("stale", -110, -110),
      sp("a", 3.5), sp("b", 3.5), sp("c", 4), sp("d", 3.5), sp("alt", 13.5, 310, -450), sp("e", 2.5),
      tot("a", 214.5), tot("b", 215.5), tot("c", 214.5), tot("stale", 228.5),
    ] };
  const d = dropOutliers([g]);
  assert.deepEqual(d.sort(), ["Spurs @ Knicks alt spreads", "Spurs @ Knicks stale h2h", "Spurs @ Knicks stale totals"]);
  assert.equal(g.markets.length, 13);
});

test("parseActionNetwork: drops spreads whose two sides have different lines, totals with different points", async () => {
  const { parseActionNetwork } = await import("../webOdds.js");
  const pp = {
    league: "ncaab", allBooks: { "15": { display_name: "BetRivers NJ" } },
    scoreboardResponse: { games: [{
      id: 1, start_time: "2026-12-23T20:30:00Z", status: "scheduled", league_name: "ncaab", home_team_id: 10, away_team_id: 20,
      teams: [{ id: 10, full_name: "New Mexico Lobos" }, { id: 20, full_name: "Boise State Broncos" }],
      markets: { "15": { event: {
        moneyline: [{ side: "home", odds: -160 }, { side: "away", odds: 135 }],
        spread: [{ side: "home", odds: -112, value: -3.5 }, { side: "away", odds: -109, value: 2.5 }],
        total: [{ side: "over", odds: -110, value: 150.5 }, { side: "under", odds: -110, value: 151.5 }],
      } } },
    }] },
  };
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: pp } })}</script>`;
  const [g] = parseActionNetwork(html, ["ncaab"], ["h2h", "spreads", "totals"]);
  assert.deepEqual(g.markets.map((m) => `${m.book}|${m.key}`), ["betrivers|h2h"]);
});

test("teamScore: nickname-only matches are not trusted for college / soccer", async () => {
  const { teamScore } = await import("../chrome.js");
  assert.equal(teamScore("Lakers", "Los Angeles Lakers"), 3);
  assert.equal(teamScore("NY Rangers", "New York Rangers"), 2);
  assert.equal(teamScore("Mich St Spartans", "Michigan State Spartans", true), 3);
  assert.ok(teamScore("Arizona Wildcats", "Kentucky Wildcats", true) < 2);
  assert.ok(teamScore("Manchester City", "Leicester City", true) < 2);
  assert.ok(teamScore("Michigan", "Michigan State Spartans", true) < 2);
  assert.ok(teamScore("Western Kentucky", "Kentucky") < 2);
  assert.ok(teamScore("Iowa State", "Iowa Hawkeyes") < 2);
});

test("mergeChromeResults: matching, compare never overrides, only FanDuel-direct replaces, misreads rejected", async () => {
  const { mergeChromeResults } = await import("../chrome.js");
  const t = "2026-12-24T00:00:00Z";
  const ml = (book: string, home: string, away: string, hp: number, ap: number) =>
    ({ key: "h2h" as const, book, lastUpdate: "", outcomes: [{ name: home, price: hp }, { name: away, price: ap }] });
  const game = (id: string, home: string, away: string, books: [string, number, number][]) => ({
    id, league: "ncaab" as const, sport: "basketball" as const, commence: t, home, away,
    markets: books.map(([b, hp, ap]) => ml(b, home, away, hp, ap)),
  });
  const base = () => [
    game("ky", "Kentucky Wildcats", "Memphis Tigers", [["fanduel", -200, 170], ["draftkings", -205, 172], ["betmgm", -210, 175]]),
    game("az", "Arizona Wildcats", "Auburn Tigers", [["fanduel", 120, -140], ["draftkings", 118, -138], ["betmgm", 122, -142]]),
  ];
  const task = (kind: "fanduel" | "compare") => ({ id: `chrome-${kind}-ncaab`, label: kind, kind, league: "ncaab" as const });
  const res = (kind: "fanduel" | "compare", games: any[]) => ({ task: task(kind), status: "ok", games });
  const price = (gs: any[], id: string, book: string) => gs.find((g) => g.id === id).markets.find((m: any) => m.book === book && m.key === "h2h").outcomes.map((o: any) => o.price);

  // 1) "Arizona Wildcats @ ..." must land on Arizona's game even though Kentucky's (same nicknames) comes first
  let w: string[] = [];
  let gs = mergeChromeResults(base() as any, [res("fanduel", [{ home: "Arizona Wildcats", away: "Auburn Tigers", start: t, books: [{ book: "FanDuel", ml_home: 125, ml_away: -145 }] }])], w, { directWins: true });
  assert.deepEqual(price(gs, "az", "fanduel"), [125, -145]);
  assert.deepEqual(price(gs, "ky", "fanduel"), [-200, 170]);

  // 2) a game only sharing nicknames with a listed one is NOT merged into it (becomes its own game)
  w = [];
  gs = mergeChromeResults(base() as any, [res("fanduel", [{ home: "Villanova Wildcats", away: "Clemson Tigers", start: t, books: [{ book: "FanDuel", ml_home: -300, ml_away: 240 }] }])], w, { directWins: true });
  assert.equal(gs.length, 3);
  assert.deepEqual(price(gs, "ky", "fanduel"), [-200, 170]);

  // 3) comparison agents never override page prices, even with directWins; a non-FanDuel book in the FanDuel task doesn't either
  gs = mergeChromeResults(base() as any, [
    res("compare", [{ home: "Kentucky Wildcats", away: "Memphis Tigers", start: t, books: [{ book: "FanDuel", ml_home: -190, ml_away: 160 }, { book: "Caesars", ml_home: -198, ml_away: 168 }] }]),
    res("fanduel", [{ home: "Kentucky", away: "Memphis", start: t, books: [{ book: "DraftKings", ml_home: -150, ml_away: 130 }] }]),
  ], [], { directWins: true });
  assert.deepEqual(price(gs, "ky", "fanduel"), [-200, 170]);
  assert.deepEqual(price(gs, "ky", "draftkings"), [-205, 172]);
  assert.deepEqual(price(gs, "ky", "caesars"), [-198, 168]); // fills the gap

  // 4) swapped home/away from the agent is mapped back to the right teams
  gs = mergeChromeResults(base() as any, [res("fanduel", [{ home: "Memphis Tigers", away: "Kentucky Wildcats", start: t, books: [{ book: "FanDuel", ml_home: 165, ml_away: -195 }] }])], [], { directWins: true });
  const fdKy = gs.find((g: any) => g.id === "ky")!.markets.find((m: any) => m.book === "fanduel")!.outcomes;
  assert.equal(fdKy.find((o: any) => o.name === "Kentucky Wildcats")!.price, -195);
  assert.equal(fdKy.find((o: any) => o.name === "Memphis Tigers")!.price, 165);

  // 5) a direct read on the wrong side of every other book is rejected, page price kept
  w = [];
  gs = mergeChromeResults(base() as any, [res("fanduel", [{ home: "Kentucky Wildcats", away: "Memphis Tigers", start: t, books: [{ book: "FanDuel", ml_home: 170, ml_away: -200 }] }])], w, { directWins: true });
  assert.deepEqual(price(gs, "ky", "fanduel"), [-200, 170]);
  assert.ok(w.some((x) => /ignored/.test(x)));
});

test("mergeChromeResults: allowNewGames=false only fills books on listed games", async () => {
  const { mergeChromeResults } = await import("../chrome.js");
  const t = "2026-12-24T00:00:00Z";
  const ml = (book: string, hp: number, ap: number) =>
    ({ key: "h2h" as const, book, lastUpdate: "", outcomes: [{ name: "Los Angeles Lakers", price: hp }, { name: "Philadelphia 76ers", price: ap }] });
  const base = () => [{
    id: "g1", league: "nba" as const, sport: "basketball" as const, commence: t, home: "Los Angeles Lakers", away: "Philadelphia 76ers",
    markets: [ml("fanduel", -150, 130), ml("draftkings", -145, 125), ml("betmgm", -148, 128)],
  }];
  const res = [{
    task: { id: "chrome-compare-nba", label: "Odds comparison · NBA", kind: "compare" as const, league: "nba" as const },
    status: "ok",
    games: [
      // listed game: new book + new market fill in; FanDuel already listed -> not replaced
      { away: "76ers", home: "Lakers", start: t, books: [
        { book: "Caesars", ml_away: 127, ml_home: -147 },
        { book: "FanDuel", ml_away: 140, ml_home: -170, total_point: 228.5, over_price: -110, under_price: -110 },
      ] },
      // not on the slate (or a naming mismatch / out-of-window game): ignored
      { away: "Boston Celtics", home: "New York Knicks", start: t, books: [{ book: "FanDuel", ml_away: 110, ml_home: -130 }] },
    ],
  }] as any;
  const w: string[] = [];
  const gs = mergeChromeResults(base() as any, res, w, { allowNewGames: false, baseName: "the odds pages" });
  assert.equal(gs.length, 1);
  const g = gs[0];
  assert.deepEqual(g.markets.find((m: any) => m.book === "caesars" && m.key === "h2h")!.outcomes.map((o: any) => o.price), [-147, 127]);
  assert.deepEqual(g.markets.find((m: any) => m.book === "fanduel" && m.key === "h2h")!.outcomes.map((o: any) => o.price), [-150, 130]);
  assert.ok(g.markets.some((m: any) => m.book === "fanduel" && m.key === "totals"));
  assert.ok(w.some((x) => /1 browser-read game\(s\) not on the odds pages's slate ignored/.test(x)));
  assert.ok(!w.some((x) => /found only by browser agents/.test(x)));
  // default (plain chrome mode) still creates the unlisted game
  const w2: string[] = [];
  assert.equal(mergeChromeResults(base() as any, res, w2).length, 2);
  assert.ok(w2.some((x) => /1 game\(s\) found only by browser agents/.test(x)));
});

test("chrome tasks: no sportsbook-direct agents; extension-blocked hosts are skipped", async () => {
  const { chromeTasks, blockedHosts, compareUrls } = await import("../chrome.js");
  const tasks = chromeTasks(["nfl", "epl"]);
  assert.deepEqual(tasks.map((t) => t.id), ["chrome-compare-nfl", "chrome-compare-epl"]);
  assert.ok(tasks.every((t) => t.kind === "compare"));
  assert.ok(compareUrls("nfl").every((u) => !/fanduel|draftkings/.test(u)));
  // from the structured field
  assert.deepEqual(blockedHosts({ blockedSites: ["www.vegasinsider.com", "https://sportsbook.fanduel.com/nba"] }), ["vegasinsider.com", "sportsbook.fanduel.com"]);
  // from the message (as the FanDuel agents reported it)
  assert.deepEqual(
    blockedHosts({ message: 'The Chrome extension refused to open sportsbook.fanduel.com: "Claude cannot access this site." It also said not to retry.' }),
    ["sportsbook.fanduel.com"],
  );
  assert.deepEqual(
    blockedHosts({ message: "Tried vegasinsider.com first; it had no rows. The browser extension wouldn't open oddschecker.com. It returned \"Claude cannot access this site\" and said not to retry." }),
    ["oddschecker.com"],
  );
  // a site merely mentioned (no block phrase) is not treated as blocked
  assert.deepEqual(blockedHosts({ message: "vegasinsider.com loaded fine; actionnetwork.com was not needed." }), []);
  // blocked hosts drop out of the URL list; all blocked -> none left
  assert.ok(!compareUrls("nfl", ["vegasinsider.com"]).some((u) => u.includes("vegasinsider")));
  assert.equal(compareUrls("nfl", ["vegasinsider.com", "actionnetwork.com"]).length, 0);
});

test("getPage: after a 403/429 the host is not asked again for a while", async () => {
  const { getPage } = await import("../webOdds.js");
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => (calls++, new Response("slow down", { status: 429 }))) as typeof fetch;
  try {
    const sig = new AbortController().signal;
    await assert.rejects(getPage("https://rate-limited.example/a", sig), /HTTP 429/);
    await assert.rejects(getPage("https://rate-limited.example/b", sig), /not asking again/);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = real;
  }
});
