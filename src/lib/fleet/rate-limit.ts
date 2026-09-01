// BEST-EFFORT ONLY — this is NOT a real rate limit. See issue #73.
//
// The tally below lives in this module's memory. On Vercel a route is a
// serverless function: many short-lived copies run at once, each with its own
// empty Map, and every cold start resets the count. The effective limit is
// therefore 30/hour PER INSTANCE per address, with the instance count set by
// traffic — not 30/hour per address.
//
// It matters here more than in the waitlist limiter: POST /api/playground/attempts
// takes NO authentication, deliberately, because a signed-out arrival at a dark
// playground is exactly the demand signal we want to count. So this is the only
// thing between an anonymous caller and unbounded rows in playground_attempts.
//
// The blast radius is bounded: that table stores no address, user agent or email,
// and the rows are tiny. The harm is a distorted demand count — and that count is
// the number the playground-first decision will be read against — plus database
// growth. Not data exposure.
//
// The owner accepted this on 2026-09-01 as the honest default until the playground
// has real traffic. The correct fix is a shared counter in Postgres, keyed on a
// hashed address; it is deferred because it trades away the attempts table's
// current "identifies nobody" property, and that trade should be made deliberately
// when there is traffic to protect. Do not read this function as a control that
// holds in production, and do not cite it as one.

const WINDOW_MS = 60 * 60 * 1000;
const MAX_REQUESTS = 30;
const MAX_CLIENTS = 10_000;

type Entry = { count: number; resetAt: number };
const entries = new Map<string, Entry>();

function prune(now: number) {
  for (const [key, entry] of entries) {
    if (entry.resetAt <= now) entries.delete(key);
  }
  while (entries.size >= MAX_CLIENTS) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

export function takeAttemptRateLimit(client: string, now = Date.now()) {
  prune(now);
  const existing = entries.get(client);
  if (existing) {
    if (existing.count >= MAX_REQUESTS) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil((existing.resetAt - now) / 1000),
      };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }
  entries.set(client, { count: 1, resetAt: now + WINDOW_MS });
  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetAttemptRateLimitForTests() {
  entries.clear();
}
