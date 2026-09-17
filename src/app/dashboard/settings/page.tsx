import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { accountLabel } from "@/lib/auth/providers";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { listOrganizations, listProjects } from "@/lib/dashboard/data";
import { pageTitle } from "@/lib/page-title";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import { signOutToSignIn } from "../../signout/actions";
import styles from "../dashboard.module.css";
import { RetentionPanel } from "../retention-panel";
import { ErasurePanel } from "./erasure-panel";

const TITLE = "Settings";

export const metadata: Metadata = { title: pageTitle(TITLE) };

export default async function SettingsPage() {
  const user = await getSessionUserFromCookies();
  if (!user) redirect("/");
  const account = await resolvePlaygroundAccount(getDb(), user.id);
  const organizations = await Promise.all(
    (await listOrganizations(user)).map(async (org) => ({
      ...org,
      projects: await listProjects(user, org.id),
    })),
  );
  // Retention is set per project; every project the user can see is listed.
  const projects = organizations.flatMap((org) =>
    org.projects.map((item) => ({
      ...item,
      name: `${org.name}, ${item.name}`,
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
          {organizations.map((org) => (
            <li key={org.id}>
              {org.name}: {org.projects.map((item) => item.name).join(", ")}
            </li>
          ))}
        </ul>
      </section>
      <div className={styles.region}>
        <RetentionPanel projects={projects} />
      </div>
      <div className={styles.region}>
        <ErasurePanel />
      </div>
      <section aria-labelledby="deletion-heading" className={styles.region}>
        <h2 id="deletion-heading">Delete account</h2>
        <p>
          Deleting your whole account is not available here yet. Erasing
          playground history removes your stored playground sessions only; API
          project content stays with your organization.
        </p>
      </section>
    </>
  );
}
