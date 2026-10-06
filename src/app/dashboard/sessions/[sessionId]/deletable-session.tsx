"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DeleteSession } from "../../delete-session";
import styles from "../../dashboard.module.css";

/**
 * The session page's content until it is deleted; then a plain statement of
 * what happened and the way back, with focus moved to it so a keyboard or
 * screen-reader user is not left on a button that no longer exists.
 */
export function DeletableSession({
  sessionId,
  children,
}: {
  sessionId: string;
  children: ReactNode;
}) {
  const [outcome, setOutcome] = useState<"deleted" | "gone" | null>(null);
  const messageRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (outcome) messageRef.current?.focus();
  }, [outcome]);

  if (outcome) {
    return (
      <>
        <h1 ref={messageRef} tabIndex={-1}>
          {outcome === "deleted"
            ? "Recording deleted"
            : "Recording already deleted"}
        </h1>
        <p>Its audio and transcript have been removed from your account.</p>
        <p>
          <Link href="/dashboard/sessions">Back to recordings</Link>
        </p>
      </>
    );
  }
  return (
    <>
      {children}
      <section
        aria-labelledby="session-delete-heading"
        className={styles.region}
      >
        <h2 id="session-delete-heading">Delete</h2>
        <p>
          Deleting removes this recording&apos;s audio and transcript from your
          account without waiting for the time it is kept for to end.
        </p>
        <DeleteSession sessionId={sessionId} onDeleted={setOutcome} />
      </section>
    </>
  );
}
