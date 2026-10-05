"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./dashboard.module.css";
import {
  deleteStoredSession,
  sessionsSignIn,
  singleFlight,
  type DeleteOutcome,
} from "./requests";

type Phase = "idle" | "confirming" | "deleting";

const FAILURE: Partial<Record<DeleteOutcome, string>> = {
  rejected: "The recording could not be deleted. It is still stored.",
  uncertain:
    "Could not confirm the deletion. Check Recordings to see whether the recording is still there before trying again.",
};

/**
 * Deleting a session removes its audio and transcript for good, so the first
 * press only asks; the second one deletes. Used by each history row and by
 * the session page, which pass what to do once the session is gone.
 */
export function DeleteSession({
  sessionId,
  describedBy,
  onDeleted,
}: {
  sessionId: string;
  /** The element naming which session this acts on (its start time). */
  describedBy?: string;
  onDeleted: (outcome: "deleted" | "gone") => void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [failure, setFailure] = useState<DeleteOutcome | null>(null);
  const run = useRef(singleFlight()).current;
  const confirmRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (phase === "confirming") confirmRef.current?.focus();
    if (phase === "idle" && returnFocus.current) {
      returnFocus.current = false;
      startRef.current?.focus();
    }
  }, [phase]);

  async function confirm() {
    setPhase("deleting");
    const outcome = await run(`delete:${sessionId}`, () =>
      deleteStoredSession(sessionId),
    );
    if (outcome === undefined) return;
    if (outcome === "deleted" || outcome === "gone") {
      onDeleted(outcome);
      return;
    }
    // The confirm button is about to go; keep focus on the one that returns.
    returnFocus.current = true;
    setFailure(outcome);
    setPhase("idle");
  }

  const promptId = `delete-prompt-${encodeURIComponent(sessionId)}`;
  return (
    <div className={styles.deleteSession}>
      {phase === "idle" ? (
        <button
          ref={startRef}
          type="button"
          aria-describedby={describedBy}
          onClick={() => {
            setFailure(null);
            setPhase("confirming");
          }}
        >
          Delete recording
        </button>
      ) : (
        <div
          className={styles.deleteConfirm}
          role="group"
          aria-labelledby={promptId}
          onKeyDown={(event) => {
            if (event.key === "Escape" && phase === "confirming") {
              returnFocus.current = true;
              setPhase("idle");
            }
          }}
        >
          <p id={promptId}>
            Delete this recording&apos;s audio and transcript? This cannot be
            undone.
          </p>
          <button
            ref={confirmRef}
            type="button"
            className={styles.danger}
            aria-disabled={phase === "deleting"}
            onClick={() => {
              if (phase === "confirming") void confirm();
            }}
          >
            {phase === "deleting" ? "Deleting…" : "Delete permanently"}
          </button>
          <button
            type="button"
            disabled={phase === "deleting"}
            onClick={() => {
              returnFocus.current = true;
              setPhase("idle");
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {failure === "authentication-required" ? (
        <p role="alert">
          Your sign-in has expired, so the recording was not deleted.{" "}
          <a href={sessionsSignIn}>Sign in again</a>
        </p>
      ) : failure && FAILURE[failure] ? (
        <p role="alert">{FAILURE[failure]}</p>
      ) : null}
    </div>
  );
}
