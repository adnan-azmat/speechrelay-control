import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { pageTitle } from "@/lib/page-title";
import { listOrganizations } from "@/lib/dashboard/data";
import { listUsageKeys } from "@/lib/dashboard/usage";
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
  const organizations = await listOrganizations(user);
  const organization =
    organizations.find((org) => org.id === params.org) ?? organizations[0];
  if (!organization) throw new Error("Authenticated user has no organization");
  const usage = await listUsageKeys(user, organization.id);

  return (
    <>
      <Link href={`/dashboard?org=${encodeURIComponent(organization.id)}`}>
        Back to dashboard
      </Link>
      <nav aria-label="Organizations">
        <h2>Organization</h2>
        {organizations.map((org) => (
          <Link
            key={org.id}
            href={`/dashboard/usage?org=${encodeURIComponent(org.id)}`}
          >
            {org.name}
          </Link>
        ))}
      </nav>
      <UsageTable {...usage} />
    </>
  );
}
