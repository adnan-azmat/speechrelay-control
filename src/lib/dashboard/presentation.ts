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
