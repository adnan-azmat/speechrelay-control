import Link from "next/link";
import { siteHref } from "@/design/sites";
import { durationLabel, retentionLabel } from "@/lib/dashboard/presentation";
import type { PlaygroundAllowance } from "@/lib/playground-allowance";
import type { RetentionSeconds } from "@/lib/retention";
import styles from "./dashboard.module.css";
import { KeysPanel } from "./keys-panel";
import { ScopeSwitcher } from "./scope-switcher";

// The overview leads with what a free account can do today (#316): the
// playground, then the recordings it keeps. Both are plain server markup over
// values the page has already read, so tests render them directly.

/** One sentence about the free allowance, from the issuance arithmetic. */
export function allowanceSentence(allowance: PlaygroundAllowance): string {
  switch (allowance.status) {
    case "remaining":
      return allowance.remainingSeconds <= 0
        ? "You have used all of your free playground time. Signing in again will not add more."
        : `You have ${durationLabel(allowance.remainingSeconds)} of free playground time left, of ${durationLabel(allowance.lifetimeSeconds)}.`;
    case "unlimited":
      return "This account's playground time is not limited.";
    case "unlinked":
      return "The playground counts free time against a Google or GitHub account, and this account is not linked to one.";
    case "unavailable":
      return "The playground is not available from this deployment.";
    case "unknown":
      return "Your free playground time could not be read just now. The playground says how much is left before you start.";
  }
}

export function PlaygroundSummary({
  allowance,
  playgroundOrigin,
  primary = true,
}: {
  allowance: PlaygroundAllowance;
  playgroundOrigin: string | null;
  /** False when another section owns the view's primary action, as key
      issuance does once API access is open. */
  primary?: boolean;
}) {
  // A spent allowance would only be refused, so it offers no Start; an
  // unreadable one still does, because the playground checks again.
  const canStart =
    playgroundOrigin !== null &&
    allowance.status !== "unavailable" &&
    allowance.status !== "unlinked" &&
    !(allowance.status === "remaining" && allowance.remainingSeconds <= 0);
  return (
    <section aria-labelledby="playground-heading" className={styles.region}>
      <h2 id="playground-heading">Playground</h2>
      <p>{allowanceSentence(allowance)}</p>
      {allowance.status === "remaining" || allowance.status === "unlimited" ? (
        <p className={styles.regionLead}>Counted when this page loaded.</p>
      ) : null}
      {canStart ? (
        <p>
          <a
            className={primary ? styles.primaryAction : styles.openAction}
            href={playgroundOrigin}
          >
            Open the playground
          </a>
        </p>
      ) : null}
    </section>
  );
}

export function RecordingsSummary({
  storageLive,
  retentionSeconds,
}: {
  storageLive: boolean;
  /** The playground history setting; null when it could not be read. */
  retentionSeconds: RetentionSeconds | null;
}) {
  return (
    <section aria-labelledby="recordings-heading" className={styles.region}>
      <h2 id="recordings-heading">Recordings</h2>
      <p>
        {!storageLive
          ? "Recordings aren't available yet. Playground sessions are not kept today."
          : retentionSeconds === null
            ? "How long playground recordings are kept could not be read just now."
            : retentionSeconds === 0
              ? "Playground recordings are Off, so new playground sessions are not kept."
              : `New playground sessions are kept for ${retentionLabel(retentionSeconds)} and appear in Recordings a few minutes after they end.`}
      </p>
      <p className={styles.summaryLinks}>
        {storageLive ? (
          <Link className={styles.openAction} href="/dashboard/sessions">
            Open recordings
          </Link>
        ) : null}
        <Link href="/dashboard/settings">
          Change how long recordings are kept
        </Link>
      </p>
    </section>
  );
}

type Scope = { id: string; name: string };

/** The overview page's markup over what the page read (#316). */
export function DashboardOverview({
  title,
  allowance,
  playgroundOrigin,
  storageLive,
  retentionSeconds,
  apiAccess,
  organizations,
  organization,
  projects,
  project,
  keys,
}: {
  title: string;
  allowance: PlaygroundAllowance;
  playgroundOrigin: string | null;
  storageLive: boolean;
  retentionSeconds: RetentionSeconds | null;
  apiAccess: boolean;
  organizations: Scope[];
  organization: Scope;
  projects: Scope[];
  project: Scope;
  keys: Parameters<typeof KeysPanel>[0]["keys"];
}) {
  const orgQuery = `org=${encodeURIComponent(organization.id)}`;
  return (
    <>
      <div className={styles.intro}>
        <h1>{title}</h1>
        <p>Your free playground and the recordings it keeps.</p>
      </div>
      {/* Side by side once both fit; one column below that. */}
      <div className={styles.summaries}>
        <PlaygroundSummary
          allowance={allowance}
          playgroundOrigin={playgroundOrigin}
          primary={!apiAccess}
        />
        <RecordingsSummary
          storageLive={storageLive}
          retentionSeconds={retentionSeconds}
        />
      </div>
      {/* The API account is set up for every user, but until access opens it
          is not what this page is for, so it comes last. Its scopes, keys
          and old query links work as before (#316). */}
      <section aria-labelledby="api-heading" className={styles.region}>
        <h2 id="api-heading">API</h2>
        <p className={styles.regionLead}>
          {apiAccess ? (
            <>
              API access is open; the{" "}
              <a href={`${siteHref("docs")}/quickstart`}>Quickstart</a> takes
              you from a key to a first transcript.
            </>
          ) : (
            <>
              Your organization and project are ready for when API access opens.
            </>
          )}
        </p>
        <nav aria-label="Organization and project" className={styles.scopes}>
          <ScopeSwitcher
            label="Organization"
            currentId={organization.id}
            choices={organizations.map((org) => ({
              id: org.id,
              name: org.name,
              href: `/dashboard?org=${encodeURIComponent(org.id)}`,
            }))}
          />
          <ScopeSwitcher
            label="Project"
            currentId={project.id}
            choices={projects.map((item) => ({
              id: item.id,
              name: item.name,
              href: `/dashboard?${orgQuery}&project=${encodeURIComponent(item.id)}`,
            }))}
          />
        </nav>
        <p className={`${styles.regionLead} ${styles.keysLead}`}>
          Keys for the {project.name} project in {organization.name}.{" "}
          <Link href={`/dashboard/usage?${orgQuery}`}>
            View usage and quota
          </Link>
        </p>
        <KeysPanel projectId={project.id} keys={keys} apiAccess={apiAccess} />
      </section>
    </>
  );
}
