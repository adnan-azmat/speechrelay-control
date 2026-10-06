import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { apiAccessForPlan } from "@/lib/api-access";
import { contentStorageIsLive } from "@/lib/content-blob";
import { pageTitle } from "@/lib/page-title";
import {
  playgroundAllowance,
  type PlaygroundAllowance,
} from "@/lib/playground-allowance";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import { getPlaygroundRetention } from "@/lib/settings";
import {
  ensureOrganizations,
  listKeys,
  listApiProjects,
} from "@/lib/dashboard/data";
import { AccountNotReady } from "./account-not-ready";
import { DashboardOverview } from "./overview";

const TITLE = "Dashboard";

export const metadata: Metadata = { title: pageTitle(TITLE) };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string; project?: string }>;
}) {
  const user = await getSessionUserFromCookies();
  if (!user) redirect("/");
  // The free product's two summaries read alongside the account: the
  // allowance from the issuance arithmetic, and the history setting. Neither
  // writes, and neither starts a history sync (#316).
  const [params, organizations, allowance, retentionSeconds] =
    await Promise.all([
      searchParams,
      ensureOrganizations(user),
      // A failed lookup is an unknown allowance, not a failed page.
      resolvePlaygroundAccount(getDb(), user.id)
        .then((account) => playgroundAllowance(account))
        .catch((): PlaygroundAllowance => ({ status: "unknown" })),
      getPlaygroundRetention(user.id).catch(() => null),
    ]);
  const organization =
    organizations.find((org) => org.id === params.org) ?? organizations[0];
  if (!organization) return <AccountNotReady missing="organization" />;
  const projects = await listApiProjects(user, organization.id);
  const project =
    projects.find((item) => item.id === params.project) ?? projects[0];
  if (!project) return <AccountNotReady missing="project" />;
  const keys = await listKeys(user, project.id);
  if (!keys) return <AccountNotReady missing="keys" />;
  const apiAccess = apiAccessForPlan(organization.plan_code);

  return (
    <DashboardOverview
      title={TITLE}
      allowance={allowance}
      playgroundOrigin={process.env.PLAYGROUND_ORIGIN ?? null}
      storageLive={contentStorageIsLive()}
      retentionSeconds={retentionSeconds}
      apiAccess={apiAccess}
      organizations={organizations}
      organization={organization}
      projects={projects}
      project={project}
      keys={keys}
    />
  );
}
