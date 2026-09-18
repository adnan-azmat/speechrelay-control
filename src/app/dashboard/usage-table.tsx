import type { UsageKey, UsageProject } from "@/lib/dashboard/usage";
import styles from "./dashboard.module.css";

type UsageState = "ready" | "empty" | "failed";

type QuotaSummary = {
  consumed: number;
  quota: number | null;
  remaining: number | null;
  overage: number;
};

export function summarizeQuota(keys: UsageKey[]): QuotaSummary {
  const consumed = keys.reduce(
    (total, key) => total + key.consumed_audio_seconds,
    0,
  );
  if (keys.some((key) => key.quota_audio_seconds === null)) {
    return { consumed, quota: null, remaining: null, overage: 0 };
  }
  const quota = keys.reduce(
    (total, key) => total + (key.quota_audio_seconds ?? 0),
    0,
  );
  return {
    consumed,
    quota,
    remaining: Math.max(quota - consumed, 0),
    overage: Math.max(consumed - quota, 0),
  };
}

function QuotaBalance({ summary }: { summary: QuotaSummary }) {
  if (summary.quota === null) {
    return <span>Unlimited — {summary.consumed} seconds consumed</span>;
  }
  const percentage =
    summary.quota === 0
      ? summary.consumed === 0
        ? "0"
        : null
      : ((summary.consumed / summary.quota) * 100).toFixed(1);
  return (
    <span>
      {summary.consumed} of {summary.quota} seconds consumed;{" "}
      {summary.remaining} seconds remaining
      {percentage === null ? "; over quota" : ` (${percentage}% used)`}
      {summary.overage > 0 ? ` by ${summary.overage} seconds` : ""}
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
  if (key.expires_at && new Date(key.expires_at) < now) return "Expired";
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
  const visibleProjects = projects.filter(
    (project) =>
      project.id === null || keys.some((key) => key.project_id === project.id),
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
            ends, so concurrent or in-progress sessions can overrun it.
          </p>
          <h2>Total</h2>
          <QuotaBalance summary={summarizeQuota(keys)} />
          {visibleProjects.map((project) => {
            const projectKeys = keys.filter(
              (key) => key.project_id === project.id,
            );
            return (
              <section key={project.id ?? "unattributed"}>
                <h2>{project.name}</h2>
                <QuotaBalance summary={summarizeQuota(projectKeys)} />
                <div className={styles.tableScroll}>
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
                            <QuotaBalance summary={summarizeQuota([key])} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
