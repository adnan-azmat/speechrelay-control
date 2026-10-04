import type { UsageKey, UsageProject } from "@/lib/dashboard/usage";
import styles from "./dashboard.module.css";
import { ScrollRegion } from "./scroll-region";

type UsageState = "ready" | "empty" | "failed";

/* Only an active key's unused quota can still be spent. An expired or revoked
   key keeps its consumption here, but its unused quota is gone, and adding it
   up read as account credit: an expired 300-second playground grant showed
   "270 seconds remaining", and one revoked unlimited key made the total
   "Unlimited" (#305). */
export type Availability =
  | { kind: "none" }
  | { kind: "unlimited" }
  | { kind: "seconds"; remaining: number; activeKeys: number };

export function isActive(key: UsageKey, now: Date) {
  return !key.revoked_at && !(key.expires_at && new Date(key.expires_at) < now);
}

export function summarizeQuota(
  keys: UsageKey[],
  now: Date,
): { consumed: number; available: Availability } {
  const consumed = keys.reduce(
    (total, key) => total + key.consumed_audio_seconds,
    0,
  );
  const active = keys.filter((key) => isActive(key, now));
  if (active.length === 0) return { consumed, available: { kind: "none" } };
  if (active.some((key) => key.quota_audio_seconds === null)) {
    return { consumed, available: { kind: "unlimited" } };
  }
  const remaining = active.reduce(
    (total, key) =>
      total +
      Math.max((key.quota_audio_seconds ?? 0) - key.consumed_audio_seconds, 0),
    0,
  );
  return {
    consumed,
    available: { kind: "seconds", remaining, activeKeys: active.length },
  };
}

/**
 * Audio seconds as a person reads them. The stored value is a float, so an
 * unformatted sum shows binary noise like `127.05375000000001`; one decimal is
 * more precision than the measurement has and keeps the line readable.
 */
function seconds(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function availableLabel(available: Availability) {
  switch (available.kind) {
    case "none":
      return "nothing; no key here is active";
    case "unlimited":
      return "unlimited, on an active key";
    case "seconds":
      return `${seconds(available.remaining)} seconds remaining on ${
        available.activeKeys === 1
          ? "the active key"
          : `${available.activeKeys} active keys`
      }`;
  }
}

function GroupSummary({ keys, now }: { keys: UsageKey[]; now: Date }) {
  const summary = summarizeQuota(keys, now);
  return (
    <p>
      {seconds(summary.consumed)} seconds consumed. Available now:{" "}
      {availableLabel(summary.available)}.
    </p>
  );
}

function KeyQuota({ usageKey: key, now }: { usageKey: UsageKey; now: Date }) {
  const consumed = key.consumed_audio_seconds;
  const quota = key.quota_audio_seconds;
  const active = isActive(key, now);
  if (quota === null) {
    return (
      <span>
        {active ? "Unlimited — " : ""}
        {seconds(consumed)} seconds consumed{active ? "" : "; had no limit"}
      </span>
    );
  }
  const overage = Math.max(consumed - quota, 0);
  const used =
    overage > 0
      ? `; over quota by ${seconds(overage)} seconds`
      : quota === 0
        ? ""
        : ` (${((consumed / quota) * 100).toFixed(1)}% used)`;
  const rest = !active
    ? overage > 0 || consumed === quota
      ? ""
      : "; the rest can no longer be used"
    : `; ${seconds(Math.max(quota - consumed, 0))} seconds remaining`;
  return (
    <span>
      {seconds(consumed)} of {seconds(quota)} seconds consumed
      {rest}
      {used}
    </span>
  );
}

function scopeLabel(scopes: string) {
  if (!scopes.trim()) return "Unrestricted";
  return scopes
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean)
    .join(", ");
}

function keyStatus(key: UsageKey, now: Date) {
  if (key.revoked_at) return "Revoked";
  if (!isActive(key, now)) return "Expired";
  return "Active";
}

function localDateTime(value: Date) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const label = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(value);
  return { label: `${label} (${timeZone})`, timeZone };
}

export function UsageTable({
  projects,
  keys,
  now = new Date(),
  state = keys.some((key) => key.consumed_audio_seconds > 0)
    ? "ready"
    : "empty",
}: {
  projects: UsageProject[];
  keys: UsageKey[];
  now?: Date;
  state?: UsageState;
}) {
  const asOf = localDateTime(now);
  // A group with no keys is not rendered. The Unattributed group used to be
  // shown unconditionally, so an organization with every key in a project saw
  // "0 of 0 seconds consumed (0% used)" for a group that held nothing — the
  // zero percentage an empty usage view must not show (#191).
  const visibleProjects = projects.filter((project) =>
    project.id === null
      ? keys.some((key) => key.project_id === null)
      : keys.some((key) => key.project_id === project.id),
  );
  return (
    <section aria-labelledby="usage-quota-heading">
      <h1 id="usage-quota-heading">Usage and quota</h1>
      {state === "failed" ? (
        <p role="alert">
          Usage reporting could not be loaded. No usage or quota was changed;
          try again later.
        </p>
      ) : state === "empty" ? (
        <p>
          Usage reporting will appear here when this organization has a key with
          a session. Quota is checked when a session starts and usage is
          recorded when it ends, so no usage period has started yet.
        </p>
      ) : (
        <>
          <p>
            Period: since each key was issued. As of{" "}
            <time dateTime={now.toISOString()}>{asOf.label}</time>.
          </p>
          <p>
            Quota is soft: checked when a session starts and recorded when it
            ends, so concurrent or in-progress sessions can overrun it. Expired
            and revoked keys keep their usage here, but quota they did not use
            has ended and is not available. Each free playground session uses
            its own short-lived key; your remaining playground time is shown in
            the playground.
          </p>
          <h2>Total</h2>
          {/* No "available" total: it would add a playground grant's quota to
              an API key's, two allowances that cannot be spent on each other. */}
          <p>
            {seconds(summarizeQuota(keys, now).consumed)} seconds consumed
            across all keys.
          </p>
          {visibleProjects.map((project) => {
            const projectKeys = keys.filter(
              (key) => key.project_id === project.id,
            );
            return (
              <section key={project.id ?? "unattributed"}>
                <h2>{project.name}</h2>
                <GroupSummary keys={projectKeys} now={now} />
                <ScrollRegion
                  className={styles.tableScroll}
                  label={`Key usage for ${project.name}`}
                >
                  <table>
                    <thead>
                      <tr>
                        <th>Key</th>
                        <th>Status</th>
                        <th>Scopes</th>
                        <th>Quota</th>
                      </tr>
                    </thead>
                    <tbody>
                      {projectKeys.map((key) => (
                        <tr key={key.key_id}>
                          <td>{key.label}</td>
                          <td>{keyStatus(key, now)}</td>
                          <td>{scopeLabel(key.scopes)}</td>
                          <td>
                            <KeyQuota usageKey={key} now={now} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollRegion>
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
