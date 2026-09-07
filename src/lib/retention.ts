// The set is fixed rather than free-form for two reasons. The worker's reaper
// only honours windows it was built for, and these durations are published on
// live legal pages, so a per-account free-form value would make a public
// commitment that nothing enforces.
export const RETENTION_OFF = 0;
export const RETENTION_7_DAYS = 604800;
export const RETENTION_30_DAYS = 2592000;
export const RETENTION_90_DAYS = 7776000;

export const RETENTION_CHOICES = [
  RETENTION_OFF,
  RETENTION_7_DAYS,
  RETENTION_30_DAYS,
  RETENTION_90_DAYS,
] as const;

export type RetentionSeconds = (typeof RETENTION_CHOICES)[number];

export const PLAYGROUND_DEFAULT_RETENTION_SECONDS: RetentionSeconds =
  RETENTION_30_DAYS;
export const API_DEFAULT_RETENTION_SECONDS: RetentionSeconds = RETENTION_OFF;
export const MAX_RETENTION_SECONDS: RetentionSeconds = RETENTION_90_DAYS;

export function effectiveExpiresAt(
  startedAt: Date,
  storedExpiresAt: Date,
  currentRetentionSeconds: RetentionSeconds,
): Date {
  const currentExpiresAt = new Date(
    startedAt.getTime() + currentRetentionSeconds * 1000,
  );
  return currentExpiresAt < storedExpiresAt
    ? currentExpiresAt
    : storedExpiresAt;
}

export function isRetentionChoice(value: unknown): value is RetentionSeconds {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    RETENTION_CHOICES.some((choice) => choice === value)
  );
}

/** Returns the choice, or null for anything that is not exactly one of them. */
export function parseRetentionChoice(value: unknown): RetentionSeconds | null {
  if (isRetentionChoice(value)) return value;

  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) {
    return null;
  }

  const parsed = Number(value);
  return isRetentionChoice(parsed) ? parsed : null;
}
