// BEST-EFFORT ONLY — this is NOT a real rate limit. See issue #73.
//
// The tally below lives in this module's memory. On Vercel a route is a
// serverless function: many short-lived copies run at once, each with its own
// empty Map, and every cold start resets the count. The effective limit is
// therefore 5/hour PER INSTANCE per address, with the instance count set by
// traffic — not 5/hour per address.
//
// The owner accepted this on 2026-09-01 as the honest default until the waitlist
// has real traffic. The correct fix is a shared counter in Postgres, keyed on a
// hashed address. Do not read this function as a control that holds in production,
// and do not cite it as one.

const WINDOW_MS = 60 * 60 * 1000;
const MAX_REQUESTS = 5;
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

export function takeWaitlistRateLimit(client: string, now = Date.now()) {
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

export function resetWaitlistRateLimitForTests() {
  entries.clear();
}
