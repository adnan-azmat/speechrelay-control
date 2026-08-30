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
