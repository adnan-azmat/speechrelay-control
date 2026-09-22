"use client";

import Link from "next/link";
import { useEffect } from "react";
import chrome from "@/design/site-chrome.module.css";
import styles from "./dashboard.module.css";

// The dashboard's own boundary (#167). The account-not-ready states replaced
// the three bare throws this issue named (#138), so this catches what is left:
// an unexpected failure while the organization, project or key data loads.
// Retry re-renders the segment; the link is the way out if it fails again.
export default function DashboardError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <section className={styles.region} aria-labelledby="dashboard-error">
      <h1 id="dashboard-error">Your dashboard could not be shown</h1>
      <p>
        The page stopped while it was loading your account data. Trying again
        often works. If it keeps happening, email contact@speechrelay.online.
      </p>
      <p className={chrome.actions}>
        <button className={chrome.button} type="button" onClick={() => retry()}>
          Try again
        </button>
        <Link className={chrome.buttonSecondary} href="/dashboard">
          Reload the dashboard
        </Link>
      </p>
    </section>
  );
}
