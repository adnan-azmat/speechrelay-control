import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { DashboardNav } from "./dashboard-nav";
import styles from "./dashboard.module.css";

export default async function DashboardLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  if (!(await getSessionUserFromCookies())) redirect("/");
  return (
    <div className={styles.shell}>
      {/* Sub-navigation only. Who you are is in the shared header, the same
          place as on the other three sites (#185); this used to render a
          second account bar directly beneath it. */}
      <div className={styles.bar}>
        <DashboardNav />
      </div>
      {children}
    </div>
  );
}
