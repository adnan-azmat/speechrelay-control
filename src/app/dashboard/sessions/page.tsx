import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { pageTitle } from "@/lib/page-title";
import { HistoryPanel } from "../history-panel";
import styles from "../dashboard.module.css";

export const metadata: Metadata = { title: pageTitle("Sessions") };

export default async function SessionsPage() {
  if (!(await getSessionUserFromCookies())) redirect("/");
  return (
    <>
      <h1>Sessions</h1>
      {/* The truthful state of the product today, not a placeholder. Playground
          sessions are not written anywhere: the storage path is #99 and its
          release is #107, and until that ships this page can only ever be
          empty. Saying so here is the difference between "nothing yet" and
          "something is broken" — the panel below cannot tell a reader which,
          because an unbuilt feature and a failed read look identical to it
          (#191). Remove this notice in #107's release, with the playground's
          matching sentence. */}
      <section className={styles.region} aria-labelledby="not-saved">
        <h2 id="not-saved">Playground sessions are not saved yet</h2>
        <p>
          Nothing you record in the playground is stored today, so there is
          nothing to list here. Download a transcript before you leave the
          playground — it is the only copy.
        </p>
        <p>
          <Link href="https://play.speechrelay.online">
            Open the playground
          </Link>
        </p>
      </section>
      <div className={styles.region}>
        <HistoryPanel />
      </div>
    </>
  );
}
