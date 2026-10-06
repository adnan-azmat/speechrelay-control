import type { RetentionSeconds } from "@/lib/retention";

// The worker's mode names are wire vocabulary. A reader should see what the
// session did, not the token the worker used to record it.
const MODE_LABELS: Record<string, string> = {
  mt_asr: "Overlapping speech",
};

export function modeLabel(mode: string): string {
  return MODE_LABELS[mode] ?? "Speech";
}

export function retentionLabel(seconds: RetentionSeconds): string {
  return seconds === 0 ? "Off" : `${seconds / 86400} days`;
}

export function durationLabel(seconds: number): string {
  const total = Math.round(seconds);
  if (total < 60) return `${total} second${total === 1 ? "" : "s"}`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  const minutePart = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return rest === 0
    ? minutePart
    : `${minutePart} ${rest} second${rest === 1 ? "" : "s"}`;
}

/**
 * A list row's start time: to the minute and without the zone, so it fits one
 * line at 375px; the session's own page gives the full time and zone.
 */
export function compactDateTime(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/**
 * A timestamp in the reader's own zone, with the zone named. Only safe on the
 * client, where the zone is the reader's rather than the server's.
 */
export function localDateTime(
  value: string | Date,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const date = typeof value === "string" ? new Date(value) : value;
  const format = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
    timeZone,
  });
  const label = format.format(date);
  // "GMT+8 (Asia/Singapore)" names the zone; "UTC (UTC)" only repeats it.
  const short = format
    .formatToParts(date)
    .find((part) => part.type === "timeZoneName")?.value;
  return short === timeZone ? label : `${label} (${timeZone})`;
}

/**
 * What a key may do, in words. Scope names are the worker's wire vocabulary
 * (`speakers_8`, `surface_playground`), so the dashboard never prints one; a
 * scope this list does not know is summarised rather than shown (#327).
 */
export function scopeDescription(scopes: string): string {
  const names = scopes
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
  if (names.length === 0) return "Unrestricted";
  const parts: string[] = [];
  if (names.includes("surface_playground")) parts.push("playground sessions");
  else if (names.includes("asr")) parts.push("transcription");
  if (names.includes("admin")) parts.push("administration");
  if (names.includes("mode_mt")) parts.push("overlapping speech");
  if (names.includes("mode_ts")) parts.push("one target speaker");
  const speakers = names
    .map((scope) => /^speakers_(\d+)$/.exec(scope)?.[1])
    .filter((count): count is string => count !== undefined)
    .map(Number);
  if (speakers.length > 0) {
    const most = Math.min(...speakers);
    parts.push(`up to ${most} speaker${most === 1 ? "" : "s"}`);
  }
  parts.push(
    names.includes("store_content")
      ? "keeps recordings"
      : "keeps no recordings",
  );
  const known =
    /^(asr|admin|mode_mt|mode_ts|speakers_\d+|store_content|surface_playground)$/;
  if (names.some((scope) => !known.test(scope))) parts.push("other limits");
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
