import Link from "next/link";
import chrome from "@/design/site-chrome.module.css";
import styles from "./dashboard.module.css";

const MISSING = {
  organization: "the organization your account works in",
  project: "the project your account keeps its keys in",
  keys: "this project's keys",
} as const;

// Only a missing organization sends the page through provisioning again; the
// other two states re-read what is there, so their sentence does not promise
// a repair it cannot make.
const RECOVERY = {
  organization: "Reloading this page tries account setup again.",
  project: "Reloading this page checks again.",
  keys: "Reloading this page checks again.",
} as const;

/**
 * What an authenticated visitor sees when provisioning did not finish (#138).
 * It replaces a thrown server error: the page says which piece is missing and
 * offers a way forward, so a half-created account is never a dead end.
 */
export function AccountNotReady({
  missing,
}: {
  missing: keyof typeof MISSING;
}) {
  return (
    <section className={styles.region} aria-labelledby="account-not-ready">
      <h1 id="account-not-ready">Your account is not ready yet</h1>
      <p>
        Signing in worked, but {MISSING[missing]} could not be found. This
        usually means account setup stopped before it finished.
      </p>
      <p>
        {RECOVERY[missing]} If it keeps happening, email
        contact@speechrelay.online.
      </p>
      <p className={styles.actions}>
        <Link className={chrome.button} href="/dashboard">
          Try again
        </Link>
      </p>
    </section>
  );
}
