import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import { AccountBar } from "./account-bar";
import { DashboardNav } from "./dashboard-nav";
import styles from "./dashboard.module.css";

export default async function DashboardLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const user = await getSessionUserFromCookies();
  if (!user) redirect("/");
  const account = await resolvePlaygroundAccount(getDb(), user.id);
  return (
    <div className={styles.shell}>
      <div className={styles.bar}>
        <DashboardNav />
        <AccountBar name={user.name} provider={account?.provider ?? null} />
      </div>
      {children}
    </div>
  );
}
