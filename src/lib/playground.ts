import { siteHref } from "@/design/sites";

export type PlaygroundConfig = {
  origin: string;
  tokenTtlSeconds: number;
  audioSeconds: number;
  grantsPerDay: number;
  lifetimeAudioSeconds: number;
  unlimitedAccounts: Set<string>;
};

function positiveNumber(value: string | undefined, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
  return parsed;
}

function unlimitedAccounts(value: string | undefined): Set<string> {
  const accounts = new Set<string>();
  for (const entry of (value ?? "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(":");
    if (separator <= 0 || separator === trimmed.length - 1) {
      throw new Error(
        "PLAYGROUND_UNLIMITED_ACCOUNTS entries must be provider:providerAccountId",
      );
    }
    const provider = trimmed.slice(0, separator).trim().toLowerCase();
    const providerAccountId = trimmed.slice(separator + 1);
    if (!provider || !providerAccountId) {
      throw new Error(
        "PLAYGROUND_UNLIMITED_ACCOUNTS entries must be provider:providerAccountId",
      );
    }
    accounts.add(`${provider}:${providerAccountId}`);
  }
  return accounts;
}

export function getPlaygroundConfig(
  env: NodeJS.ProcessEnv = process.env,
): PlaygroundConfig | null {
  if (env.PLAYGROUND_ORIGIN === undefined) return null;
  // The numeric defaults below are values I chose, not product decisions the
  // owner has made. They keep the disabled-by-default configuration explicit.
  return {
    origin: env.PLAYGROUND_ORIGIN,
    tokenTtlSeconds: positiveNumber(
      env.PLAYGROUND_TOKEN_TTL_SECONDS ?? "600",
      "PLAYGROUND_TOKEN_TTL_SECONDS",
    ),
    audioSeconds: positiveNumber(
      env.PLAYGROUND_AUDIO_SECONDS ?? "300",
      "PLAYGROUND_AUDIO_SECONDS",
    ),
    grantsPerDay: positiveNumber(
      env.PLAYGROUND_GRANTS_PER_DAY ?? "5",
      "PLAYGROUND_GRANTS_PER_DAY",
    ),
    lifetimeAudioSeconds: positiveNumber(
      env.PLAYGROUND_LIFETIME_AUDIO_SECONDS ?? "3600",
      "PLAYGROUND_LIFETIME_AUDIO_SECONDS",
    ),
    unlimitedAccounts: unlimitedAccounts(env.PLAYGROUND_UNLIMITED_ACCOUNTS),
  };
}

export function playgroundExpiresAt(now: Date, ttlSeconds: number): Date {
  return new Date(now.getTime() + ttlSeconds * 1000);
}

/**
 * Auth.js `callbacks.redirect`: where sign-in and sign-out may send the browser.
 *
 * Auth.js's default allows only this app's origin. Two exact origins are added:
 * the configured playground, so signing out from the playground can return
 * there, and the marketing site, which is where signing out from the dashboard
 * lands (owner, 2026-09-18). Both are compared as whole origins, so a host that
 * merely begins with one of their names is not allowed, and anything else falls
 * back to this app.
 *
 * The marketing origin is a fixed constant from the shared site list, never
 * anything derived from the request, and it is deliberately not "any
 * speechrelay.online subdomain" — a wildcard here would admit every surface,
 * including ones this project does not control yet.
 */
export function allowedRedirect(
  url: string,
  baseUrl: string,
  playgroundOrigin: string | undefined,
): string {
  if (url.startsWith("/")) return `${baseUrl}${url}`;
  try {
    const target = new URL(url).origin;
    if (target === baseUrl) return url;
    if (playgroundOrigin && target === new URL(playgroundOrigin).origin)
      return url;
    if (target === new URL(siteHref("www")).origin) return url;
  } catch {
    // An unparseable URL or origin is not on the allowlist.
  }
  return baseUrl;
}

export function playgroundCorsHeaders(origin: string): Headers {
  return new Headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    Vary: "Origin",
  });
}
