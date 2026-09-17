import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { pageTitle } from "@/lib/page-title";
import {
  listKeys,
  listOrganizations,
  listProjects,
} from "@/lib/dashboard/data";
import { KeysPanel } from "./keys-panel";
import { KeyTable } from "./key-table";
import { HistoryPanel } from "./history-panel";
import { RetentionPanel } from "./retention-panel";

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

  return (
    <>
      <h1>{TITLE}</h1>
      {process.env.PLAYGROUND_ORIGIN ? (
        <p>
          Your account also unlocks the free playground.{" "}
          <a href={process.env.PLAYGROUND_ORIGIN}>Open the playground</a>
        </p>
      ) : null}
      <nav aria-label="Organizations">
        <h2>Organization</h2>
        {organizations.map((org) => (
          <Link
            key={org.id}
            href={`/dashboard?org=${encodeURIComponent(org.id)}`}
          >
            {org.name}
          </Link>
        ))}
      </nav>
      <nav aria-label="Projects">
        <h2>Project</h2>
        {projects.map((item) => (
          <Link
            key={item.id}
            href={`/dashboard?org=${encodeURIComponent(organization.id)}&project=${encodeURIComponent(item.id)}`}
          >
            {item.name}
          </Link>
        ))}
      </nav>
      <h2>{project.name} keys</h2>
      <Link
        href={`/dashboard/usage?org=${encodeURIComponent(organization.id)}`}
      >
        View usage and quota
      </Link>
      <KeyTable keys={keys} />
      <KeysPanel projectId={project.id} keys={keys} />
      <HistoryPanel />
      <RetentionPanel projects={projects} />
    </>
  );
}
