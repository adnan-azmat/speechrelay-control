import type { ReactNode } from "react";
import { DashboardNav } from "./dashboard-nav";
import styles from "./dashboard.module.css";

export default function DashboardLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <div className={styles.shell}>
      <div className={styles.bar}>
        <DashboardNav />
      </div>
      {children}
    </div>
  );
}
