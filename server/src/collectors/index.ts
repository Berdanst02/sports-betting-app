import type { Worker } from "../types.js";
import { espnWorker } from "./espn.js";
import { googlenewsWorker } from "./googlenews.js";
import { oddsWorker } from "./odds.js";
import { wikipediaWorker } from "./wikipedia.js";

// Reddit (blocked: 403/429 on every run) and TheSportsDB (rate-limited ~50% of
// runs, duplicates ESPN) were removed after auditing real runs. Their files are
// kept in this folder in case they become usable again.
export const collectors: Worker[] = [espnWorker, wikipediaWorker, googlenewsWorker, oddsWorker];

export { espnWorker, wikipediaWorker, googlenewsWorker, oddsWorker };
