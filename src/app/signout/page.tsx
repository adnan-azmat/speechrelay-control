import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { accountLabel } from "@/lib/auth/providers";
import { pageTitle } from "@/lib/page-title";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import styles from "../signin/signin.module.css";
import { SIGNED_OUT_PAGE } from "@/lib/auth/pages";
import { signOutToCallback } from "./actions";

export const metadata: Metadata = { title: pageTitle("Sign out") };

export default async function SignOutPage() {
  const user = await getSessionUserFromCookies();
  if (!user) redirect(SIGNED_OUT_PAGE);
  const account = await resolvePlaygroundAccount(getDb(), user.id);
  return (
    <div className={styles.page}>
      <section className={styles.panel} aria-labelledby="signout-title">
        <h1 id="signout-title" className={styles.title}>
          Sign out of SpeechRelay?
        </h1>
        <p className={styles.lead}>
          {accountLabel(user.name, account?.provider ?? null)} Signing out ends
          your session on the dashboard and the playground.
        </p>
        <form action={signOutToCallback} className={styles.providers}>
          <button type="submit" className={styles.provider}>
            Sign out
          </button>
        </form>
        <p className={styles.small}>
          <Link href="/dashboard">Stay signed in and go to the dashboard</Link>
        </p>
      </section>
    </div>
  );
}
