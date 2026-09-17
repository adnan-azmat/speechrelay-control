import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import chrome from "@/design/site-chrome.module.css";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { pageTitle } from "@/lib/page-title";
import {
  listKeys,
  listOrganizations,
  listProjects,
} from "@/lib/dashboard/data";
import styles from "./dashboard.module.css";
import { KeysPanel } from "./keys-panel";
import { KeyTable } from "./key-table";
import { HistoryPanel } from "./history-panel";
import { RetentionPanel } from "./retention-panel";
import { ScopeSwitcher } from "./scope-switcher";

const TITLE = "Dashboard";

export const metadata: Metadata = { title: pageTitle(TITLE) };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string; project?: string }>;
}) {
  const user = await getSessionUserFromCookies();
  if (!user) redirect("/");
  const params = await searchParams;
  const organizations = await listOrganizations(user);
  const organization =
    organizations.find((org) => org.id === params.org) ?? organizations[0];
  if (!organization) throw new Error("Authenticated user has no organization");
  const projects = await listProjects(user, organization.id);
  const project =
    projects.find((item) => item.id === params.project) ?? projects[0];
  if (!project) throw new Error("Authenticated user has no project");
  const keys = await listKeys(user, project.id);
  if (!keys) throw new Error("Project membership could not be verified");
  const orgQuery = `org=${encodeURIComponent(organization.id)}`;

  return (
    <>
      <div className={styles.intro}>
        <h1>{TITLE}</h1>
        {process.env.PLAYGROUND_ORIGIN ? (
          <p>
            Your account also unlocks the free playground.{" "}
            <a className={chrome.button} href={process.env.PLAYGROUND_ORIGIN}>
              Open the playground
            </a>
          </p>
        ) : null}
      </div>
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
      <section aria-labelledby="keys-heading" className={styles.region}>
        <h2 id="keys-heading">API keys</h2>
        <p className={styles.regionLead}>
          Keys for the {project.name} project in {organization.name}.{" "}
          <Link href={`/dashboard/usage?${orgQuery}`}>
            View usage and quota
          </Link>
        </p>
        {keys.length > 0 ? (
          <div className={styles.tableScroll}>
            <KeyTable keys={keys} />
          </div>
        ) : (
          <p>No keys in this project yet.</p>
        )}
        <KeysPanel projectId={project.id} keys={keys} />
      </section>
      <div className={styles.region}>
        <HistoryPanel />
      </div>
      <div className={styles.region}>
        <RetentionPanel projects={projects} />
      </div>
    </>
  );
}
