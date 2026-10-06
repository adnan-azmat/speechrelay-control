import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { accountLabel } from "@/lib/auth/providers";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { listApiProjects, listOrganizations } from "@/lib/dashboard/data";
import { contentStorageIsLive } from "@/lib/content-blob";
import { pageTitle } from "@/lib/page-title";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import { getRetentionSettings } from "@/lib/settings";
import { signOutToSignIn } from "../../signout/actions";
import styles from "../dashboard.module.css";
import { RetentionPanel } from "../retention-panel";
import { AccountDeletionPanel } from "./account-deletion-panel";
import { ErasurePanel } from "./erasure-panel";

const TITLE = "Settings";

export const metadata: Metadata = { title: pageTitle(TITLE) };

export default async function SettingsPage() {
  const user = await getSessionUserFromCookies();
  if (!user) redirect("/");
  const storageLive = contentStorageIsLive();
  const [account, organizations, initialSettings] = await Promise.all([
    resolvePlaygroundAccount(getDb(), user.id),
    listOrganizations(user),
    getRetentionSettings(user.id).catch(() => undefined),
  ]);
  const organizationsWithProjects = await Promise.all(
    organizations.map(async (org) => ({
      ...org,
      projects: await listApiProjects(user, org.id),
    })),
  );
  // Retention is set per API project; every one the user can see is listed,
  // named with its organization only when there is more than one.
  const projects = organizationsWithProjects.flatMap((org) =>
    org.projects.map((item) => ({
      ...item,
      name:
        organizationsWithProjects.length > 1
          ? `${item.name} (${org.name})`
          : item.name,
    })),
  );

  return (
    <>
      <div className={styles.intro}>
        <h1>{TITLE}</h1>
      </div>
      <section aria-labelledby="account-heading" className={styles.region}>
        <h2 id="account-heading">Account</h2>
        <p>{accountLabel(user.name, account?.provider ?? null)}</p>
        <form action={signOutToSignIn}>
          <button type="submit">Sign out</button>
        </form>
      </section>
      <section
        aria-labelledby="organizations-heading"
        className={styles.region}
      >
        <h2 id="organizations-heading">Organizations and projects</h2>
        <p className={styles.regionLead}>
          Renaming organizations, creating projects and inviting members are not
          available yet.
        </p>
        <ul>
          {organizationsWithProjects.map((org) => (
            <li key={org.id}>
              {org.name}: {org.projects.map((item) => item.name).join(", ")}
            </li>
          ))}
        </ul>
      </section>
      <div className={styles.region}>
        <RetentionPanel
          storageLive={storageLive}
          projects={projects}
          initialSettings={initialSettings}
        />
      </div>
      <div className={styles.region}>
        <ErasurePanel storageLive={storageLive} />
      </div>
      <div className={styles.region}>
        <AccountDeletionPanel />
      </div>
    </>
  );
}
