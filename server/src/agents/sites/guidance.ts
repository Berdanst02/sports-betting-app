// Prompt text + lists derived from the site probe (see lists.ts / probe-results.json).
import { BLOCKED_SITES, PREFERRED_SITES } from "./lists.js";

export { BLOCKED_SITES, PREFERRED_SITES };

export const SITE_GUIDANCE = `Site guidance (from a fetchability test — fetching blocked sites wastes your budget):
- Fetch pages from these sites, which return readable content: ${PREFERRED_SITES.slice(0, 30).join(", ")}.
- Do NOT fetch these (bot-blocked, JS-only or paywalled; their search snippets are fine): ${BLOCKED_SITES.join(", ")}.`;
