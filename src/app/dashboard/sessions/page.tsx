import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { contentStorageIsLive } from "@/lib/content-blob";
import { pageTitle } from "@/lib/page-title";
import { HistoryPanel } from "../history-panel";
import styles from "../dashboard.module.css";

export const metadata: Metadata = { title: pageTitle("Sessions") };

export default async function SessionsPage() {
  if (!(await getSessionUserFromCookies())) redirect("/");
  const storageLive = contentStorageIsLive();
  return (
    <>
      <h1>Sessions</h1>
      <div className={styles.region}>
        <HistoryPanel storageLive={storageLive} />
      </div>
    </>
  );
}
