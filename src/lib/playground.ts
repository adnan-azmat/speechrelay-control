export type PlaygroundConfig = {
  origin: string;
  tokenTtlSeconds: number;
  audioSeconds: number;
  grantsPerDay: number;
  lifetimeAudioSeconds: number;
};

function positiveNumber(value: string | undefined, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
  return parsed;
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
  };
}

export function playgroundExpiresAt(now: Date, ttlSeconds: number): Date {
  return new Date(now.getTime() + ttlSeconds * 1000);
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
