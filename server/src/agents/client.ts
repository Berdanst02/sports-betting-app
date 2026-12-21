// Shared Anthropic client + helpers for the Claude research swarm.
// `new Anthropic()` reads ANTHROPIC_API_KEY from the environment (the server
// entry loads dotenv first). The client is created lazily so importing this
// module never fails, even when no key is configured.

import Anthropic from "@anthropic-ai/sdk";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_EFFORT = "medium" as const;
/** Beta header enabling server-side refusal fallbacks (`fallbacks: "default"`). */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

let _client: Anthropic | null = null;

export function getClient(): Anthropic {
  if (!_client) _client = new Anthropic({ maxRetries: 3 });
  return _client;
}

export function hasApiKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim() || process.env.ANTHROPIC_AUTH_TOKEN?.trim());
}

/** Turn any SDK / runtime error into a short, actionable message. Most specific first. */
export function describeError(e: unknown): string {
  if (e instanceof Anthropic.APIUserAbortError) return "Aborted.";
  if (e instanceof Anthropic.AuthenticationError)
    return "Authentication failed (401): ANTHROPIC_API_KEY is missing or invalid. Set it in server/.env and restart.";
  if (e instanceof Anthropic.PermissionDeniedError)
    return `Permission denied (403): this API key cannot use the requested model/feature. ${e.message}`;
  if (e instanceof Anthropic.RateLimitError) return "Rate limited by the Anthropic API (429) - retry in a minute or lower concurrency.";
  if (e instanceof Anthropic.BadRequestError) return `Bad request (400): ${e.message}`;
  if (e instanceof Anthropic.NotFoundError) return `Not found (404) - check the model id: ${e.message}`;
  if (e instanceof Anthropic.APIConnectionTimeoutError) return "Timed out connecting to the Anthropic API.";
  if (e instanceof Anthropic.APIConnectionError) return `Could not reach the Anthropic API (network error): ${e.message}`;
  if (e instanceof Anthropic.APIError) {
    const status = e.status ?? "?";
    if (status === 529) return "Anthropic API is overloaded (529) - try again shortly.";
    return `Anthropic API error ${status}: ${e.message}`;
  }
  if (e instanceof Anthropic.CredentialsError)
    return "No Anthropic credentials found: set ANTHROPIC_API_KEY in server/.env and restart.";
  if (e instanceof Error) return e.message;
  return String(e);
}
