import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { pageTitle } from "@/lib/page-title";
import { ensureOrganizations } from "@/lib/dashboard/data";
import { listUsageKeys } from "@/lib/dashboard/usage";
import { AccountNotReady } from "../account-not-ready";
import { ScopeSwitcher } from "../scope-switcher";
import styles from "../dashboard.module.css";
import { UsageTable } from "../usage-table";

export const metadata: Metadata = { title: pageTitle("Usage") };

export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string }>;
}) {
  const user = await getSessionUserFromCookies();
  if (!user) redirect("/");
  const params = await searchParams;
  const organizations = await ensureOrganizations(user);
  const organization =
    organizations.find((org) => org.id === params.org) ?? organizations[0];
  if (!organization) return <AccountNotReady missing="organization" />;
  let usage: Awaited<ReturnType<typeof listUsageKeys>> | null;
  try {
    usage = await listUsageKeys(user, organization.id);
  } catch {
    usage = null;
  }

  return (
    <>
      {usage ? (
        <UsageTable
          {...usage}
          state={
            usage.keys.some((key) => key.consumed_audio_seconds > 0)
              ? "ready"
              : "empty"
          }
        />
      ) : (
        <UsageTable projects={[]} keys={[]} state="failed" />
      )}
      <nav aria-label="Organization" className={styles.scopes}>
        <ScopeSwitcher
          label="Organization"
          currentId={organization.id}
          choices={organizations.map((org) => ({
            id: org.id,
            name: org.name,
            href: `/dashboard/usage?org=${encodeURIComponent(org.id)}`,
          }))}
        />
      </nav>
    </>
  );
}
