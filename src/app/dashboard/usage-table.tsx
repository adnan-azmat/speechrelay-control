import Link from "next/link";
import { durationLabel, scopeDescription } from "@/lib/dashboard/presentation";
import type { UsageKey, UsageProject } from "@/lib/dashboard/usage";
import styles from "./dashboard.module.css";
import { LocalTime } from "./local-time";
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

function availableLabel(available: Availability) {
  switch (available.kind) {
    case "none":
      return "nothing; no key here is active";
    case "unlimited":
      return "unlimited, on an active key";
    case "seconds":
      return `${durationLabel(available.remaining)} remaining on ${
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
      {durationLabel(summary.consumed)} consumed. Available now:{" "}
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
        {durationLabel(consumed)} consumed{active ? "" : "; had no limit"}
      </span>
    );
  }
  const overage = Math.max(consumed - quota, 0);
  const used =
    overage > 0
      ? `; over quota by ${durationLabel(overage)}`
      : quota === 0
        ? ""
        : ` (${((consumed / quota) * 100).toFixed(1)}% used)`;
  const rest = !active
    ? overage > 0 || consumed === quota
      ? ""
      : "; the rest can no longer be used"
    : `; ${durationLabel(Math.max(quota - consumed, 0))} remaining`;
  return (
    <span>
      {durationLabel(consumed)} of {durationLabel(quota)} consumed
      {rest}
      {used}
    </span>
  );
}

function keyStatus(key: UsageKey, now: Date) {
  if (key.revoked_at) return "Revoked";
  if (!isActive(key, now)) return "Expired";
  return "Active";
}

function KeyTable({
  keys,
  label,
  now,
}: {
  keys: UsageKey[];
  label: string;
  now: Date;
}) {
  return (
    <ScrollRegion className={styles.tableScroll} label={label}>
      <table>
        <thead>
          <tr>
            <th>Key</th>
            <th>Status</th>
            <th>Allows</th>
            <th>Quota</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key.key_id}>
              <td>{key.label}</td>
              <td>{keyStatus(key, now)}</td>
              <td>{scopeDescription(key.scopes)}</td>
              <td>
                <KeyQuota usageKey={key} now={now} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/* Every playground session has its own short-lived key, so an account that
   has used the playground for a while has dozens of ended grants (the test
   user's page was 13,745 px tall at 375 px). Active grants stay in view; the
   ended ones fold behind one native disclosure, which is keyboard-operable
   without script (#327). */
function PlaygroundKeys({
  keys,
  name,
  now,
}: {
  keys: UsageKey[];
  name: string;
  now: Date;
}) {
  const active = keys.filter((key) => isActive(key, now));
  const ended = keys.filter((key) => !isActive(key, now));
  return (
    <>
      {active.length > 0 ? (
        <KeyTable keys={active} label={`Active keys for ${name}`} now={now} />
      ) : null}
      {ended.length > 0 ? (
        <details className={styles.endedKeys}>
          <summary>
            {ended.length} ended playground session
            {ended.length === 1 ? "" : "s"}
          </summary>
          <KeyTable keys={ended} label={`Ended keys for ${name}`} now={now} />
        </details>
      ) : null}
    </>
  );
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
            <LocalTime value={now.toISOString()} />.
          </p>
          <p>
            Quota is soft: checked when a session starts and recorded when it
            ends, so concurrent or in-progress sessions can overrun it. Expired
            and revoked keys keep their usage here, but quota they did not use
            has ended and is not available. Each free playground session uses
            its own short-lived key; your remaining playground time is on the{" "}
            <Link href="/dashboard">Overview</Link>.
          </p>
          <h2>Total</h2>
          {/* No "available" total: it would add a playground grant's quota to
              an API key's, two allowances that cannot be spent on each other. */}
          <p>
            {durationLabel(summarizeQuota(keys, now).consumed)} consumed across
            all keys.
          </p>
          {visibleProjects.map((project) => {
            const projectKeys = keys.filter(
              (key) => key.project_id === project.id,
            );
            return (
              <section key={project.id ?? "unattributed"}>
                <h2>{project.name}</h2>
                <GroupSummary keys={projectKeys} now={now} />
                {project.playground ? (
                  <PlaygroundKeys
                    keys={projectKeys}
                    name={project.name}
                    now={now}
                  />
                ) : (
                  <KeyTable
                    keys={projectKeys}
                    label={`Key usage for ${project.name}`}
                    now={now}
                  />
                )}
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
