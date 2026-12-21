// Fetchability allow/block lists for research agents, derived from probe.ts
// (full evidence in probe-results.json). Re-run the probe and update these
// lists by hand when sites change.
//
// CAVEAT: the probe used plain Node fetch (browser UA, 15s timeout) from this
// machine. Claude's web_fetch runs on Anthropic's servers (datacenter IPs,
// different fingerprint), so results can differ somewhat - usually in the
// direction of MORE blocking. Plain-HTTP results are still a good proxy for
// bot-hostile sites: if it fails here it will almost certainly fail there.
//
// BLOCKED_SITES holds plain hostnames only (no paths, no wildcards) so they can
// go straight into web_fetch `blocked_domains` and Claude Code permission rules
// `WebFetch(domain:<host>)`.

export const SITES_GENERATED_AT = "2026-12-20";

/** Domains that returned real readable text, ordered by usefulness for betting research
 *  (injuries/lineups -> odds/lines -> stats -> news/analysis -> reference). */
export const PREFERRED_SITES: string[] = [
  // injuries, lineups, player news
  "cbssports.com",
  "nfl.com",
  "rotowire.com",
  "fantasypros.com",
  "foxsports.com",
  "sports.yahoo.com",
  "nbcsports.com",
  "dailyfaceoff.com",
  "mlb.com",
  "nhl.com",
  "nba.com",
  // odds, lines, betting analysis
  "covers.com",
  "actionnetwork.com",
  "vegasinsider.com",
  "sportsbookreview.com",
  "teamrankings.com",
  "sportsbook.draftkings.com",
  "pickswise.com",
  // stats
  "basketball-reference.com",
  "baseball-reference.com",
  "hockey-reference.com",
  "sports-reference.com",
  "baseballsavant.mlb.com",
  "naturalstattrick.com",
  "statmuse.com",
  // news / analysis
  "thescore.com",
  "sportingnews.com",
  "bleacherreport.com",
  "si.com",
  "nypost.com",
  "pff.com",
  "bbc.com",
  "skysports.com",
  "mlbtraderumors.com",
  "hoopsrumors.com",
  "rotoballer.com",
  "dknetwork.draftkings.com",
  "fanduel.com",
  "chiefs.com",
  // contracts / reference
  "overthecap.com",
  "transfermarkt.com",
  "wikipedia.org",
];

/** Domains where a fetch is wasted tokens: bot-blocked, JS-only, paywalled, or redirecting elsewhere. */
export const BLOCKED_SITES: string[] = [
  "espn.com",
  "apnews.com",
  "reuters.com",
  "usatoday.com",
  "nytimes.com",
  "theathletic.com",
  "pro-football-reference.com",
  "fbref.com",
  "fangraphs.com",
  "kenpom.com",
  "barttorvik.com",
  "spotrac.com",
  "oddschecker.com",
  "oddstrader.com",
  "oddsshark.com",
  "lineups.com",
  "profootballnetwork.com",
  "whoscored.com",
  "sofascore.com",
  "flashscore.com",
  "premierleague.com",
  "goal.com",
  "reddit.com",
  "x.com",
  "twitter.com",
];

export const SITE_NOTES: Record<string, string> = {
  // preferred
  "cbssports.com": "Full league injury pages (~49k chars) and articles render server-side; best single injury source.",
  "nfl.com": "Official injury report with practice/game status (~24k chars) and full articles.",
  "rotowire.com": "NBA lineups page renders (confirmed/questionable starters); NFL injury-report table is AJAX-loaded (empty).",
  "fantasypros.com": "injury-news.php and player news items render; stats tables (e.g. /nfl/stats/qb.php) are JS-only.",
  "foxsports.com": "Team injury pages (status by week) and long articles render.",
  "sports.yahoo.com": "Team injury pages and articles render.",
  "nbcsports.com": "PFT news + Rotoworld player news render.",
  "dailyfaceoff.com": "NHL starting goalies and line combinations render (~30k chars).",
  "mlb.com": "Injury report and news articles render.",
  "nhl.com": "News/recaps render; standings page is JS-only.",
  "nba.com": "News articles render; lineups page and team sites (nba.com/lakers etc.) are JS shells.",
  "covers.com": "Odds tables (very large, ~145k chars - fetch specific pages) and articles render; oddsshark.com redirects here.",
  "actionnetwork.com": "Odds tables and ATS standings render.",
  "vegasinsider.com": "Odds and matchup pages render.",
  "sportsbookreview.com": "Odds grids and picks/prediction articles render.",
  "teamrankings.com": "Team stat rankings and ATS trend tables render.",
  "sportsbook.draftkings.com": "League page rendered lines/props text in plain HTTP (DK Akamai may be stricter from datacenter IPs).",
  "pickswise.com": "Picks hub renders with full text.",
  "basketball-reference.com": "Team/season pages render fully.",
  "baseball-reference.com": "Team/season pages render fully.",
  "hockey-reference.com": "Team/season pages render fully.",
  "sports-reference.com": "College (CBB) season pages render.",
  "baseballsavant.mlb.com": "Statcast player pages render (~76k chars).",
  "naturalstattrick.com": "NHL advanced team tables render.",
  "statmuse.com": "Natural-language stat answer pages render.",
  "thescore.com": "Short injury/news items render.",
  "sportingnews.com": "Power rankings / articles render.",
  "bleacherreport.com": "Articles render (short).",
  "si.com": "Articles render.",
  "nypost.com": "Sports articles render.",
  "pff.com": "News/fantasy articles render (premium grades not tested).",
  "bbc.com": "Football tables and articles render.",
  "skysports.com": "Football tables and news render.",
  "mlbtraderumors.com": "Transactions/rumor articles render.",
  "hoopsrumors.com": "NBA transaction/injury news renders.",
  "rotoballer.com": "Depth charts/news render (pages can be huge).",
  "dknetwork.draftkings.com": "DK Network fantasy/betting articles render.",
  "fanduel.com": "/research articles render.",
  "chiefs.com": "Team-site news renders (NFL team sites share this platform).",
  "overthecap.com": "Team cap tables render.",
  "transfermarkt.com": "Squad/market value tables render.",
  "wikipedia.org": "Season pages render fully; good for schedules/results context.",
  // blocked
  "espn.com": "Empty HTTP 202 from CloudFront bot filter on injuries, lines and hub pages.",
  "apnews.com": "403 Cloudflare challenge.",
  "reuters.com": "401 DataDome bot wall.",
  "usatoday.com": "402 'Access Restricted' bot wall.",
  "nytimes.com": "The Athletic articles: 403 DataDome captcha.",
  "theathletic.com": "Redirects to nytimes.com/athletic, whose articles are DataDome-blocked.",
  "pro-football-reference.com": "403 Cloudflare challenge (other sports-reference sites are fine).",
  "fbref.com": "403 Cloudflare challenge.",
  "fangraphs.com": "403 Cloudflare challenge.",
  "kenpom.com": "403 Cloudflare challenge (and paywalled).",
  "barttorvik.com": "'Verifying your browser' interstitial (intermittent; first run succeeded, later runs blocked).",
  "spotrac.com": "403.",
  "oddschecker.com": "403 Cloudflare 'Attention Required'.",
  "oddstrader.com": "403 Cloudflare challenge.",
  "oddsshark.com": "Redirects to covers.com - fetch covers.com directly.",
  "lineups.com": "403 Cloudflare 'Attention Required'.",
  "profootballnetwork.com": "403 Cloudflare challenge.",
  "whoscored.com": "403 Cloudflare 'Attention Required'.",
  "sofascore.com": "403.",
  "flashscore.com": "JS-rendered; only gambling-disclaimer boilerplate in HTML.",
  "premierleague.com": "JS shell (tables and news have no server-rendered text).",
  "goal.com": "Article links from its own news hub return 404 + age gate to bots.",
  "reddit.com": "www is a JS shell; old.reddit returns a Cloudflare challenge.",
  "x.com": "JS shell, no text.",
  "twitter.com": "JS shell, no text.",
};
