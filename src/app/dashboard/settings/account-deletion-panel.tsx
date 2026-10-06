"use client";

import { useEffect, useRef, useState } from "react";
import styles from "../dashboard.module.css";
import {
  deleteAccount,
  singleFlight,
  settingsSignIn,
  uncertainRequest,
} from "../requests";

const CONFIRMATION = "DELETE";

export function AccountDeletionPanel() {
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [run] = useState(singleFlight);

  const [unknown, setUnknown] = useState(false);
  const [authentication, setAuthentication] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmationInput = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const restore = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (confirming) confirmationInput.current?.focus();
  }, [confirming]);
  useEffect(() => {
    if (!confirming && restore.current) {
      (failure ? alert.current : trigger.current)?.focus();
      restore.current = false;
    }
  }, [confirming, failure]);
  function cancel() {
    restore.current = true;
    setFailure("");
    setConfirming(false);
    setConfirmation("");
  }
  async function submit() {
    if (confirmation !== CONFIRMATION) return;
    await run("account-deletion", async () => {
      const signal = lifetime.current!.signal;
      setFailure("");
      setNotice("");
      setAuthentication(false);
      setPending(true);
      try {
        const result = await deleteAccount(confirmation, fetch, signal);
        if (signal.aborted) return;
        if (result.kind !== "success") {
          setUnknown(result.kind === "uncertain");
          setAuthentication(result.kind === "authentication-required");
          setFailure(
            result.kind === "uncertain"
              ? uncertainRequest
              : result.kind === "authentication-required"
                ? "Sign in to check your account. This does not confirm whether deletion completed."
                : "Account deletion was rejected. Check your confirmation and permissions before trying again.",
          );
          return;
        }
        setUnknown(false);
        if (result.value.status === "deleted") {
          window.location.assign(result.value.redirect_to);
        } else if (result.value.status === "blocked") {
          setFailure(result.value.message);
        } else {
          setNotice(result.value.message);
        }
      } finally {
        if (!signal.aborted) {
          setPending(false);
          setConfirmation("");
          restore.current = true;
          setConfirming(false);
        }
      }
    });
  }

  return (
    <section aria-labelledby="delete-account-heading">
      <h2 id="delete-account-heading">Delete account</h2>
      <p>
        This permanently removes the account and its sign-in link. It cannot be
        undone.
      </p>
      <ul>
        <li>
          Deleted: recordings (transcripts and audio) and keys issued to this
          account.
        </li>
        <li>
          Deleted: organizations you alone own, including their project content.
        </li>
        <li>
          Kept: the pseudonymous usage record that protects the free allowance
          from being reset by creating another account.
        </li>
        <li>
          Kept: API project content in an organization that remains shared with
          other members.
        </li>
      </ul>
      <p>
        If you own an organization with other members, deletion is refused so
        their content is not stranded.
      </p>
      <p>Choose Delete account, then type DELETE to confirm.</p>
      <p role="status" aria-live="polite">
        {notice}
      </p>
      {failure ? (
        <p ref={alert} role="alert" tabIndex={-1}>
          {failure}
        </p>
      ) : null}
      <div className={styles.actions}>
        {authentication ? (
          <a href={settingsSignIn}>Sign in to continue</a>
        ) : null}
        {unknown ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => window.location.reload()}
          >
            Reload to check account
          </button>
        ) : null}
        {confirming ? (
          <form
            className={styles.actions}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !pending) cancel();
            }}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label htmlFor="delete-account-confirmation">
              Type DELETE to confirm
            </label>{" "}
            <input
              ref={confirmationInput}
              id="delete-account-confirmation"
              name="confirmation"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              disabled={pending}
              autoComplete="off"
              spellCheck={false}
            />{" "}
            <button
              type="submit"
              disabled={pending || confirmation !== CONFIRMATION}
            >
              {pending ? "Deleting…" : "Delete account"}
            </button>{" "}
            <button type="button" disabled={pending} onClick={cancel}>
              Cancel
            </button>
          </form>
        ) : (
          <button
            ref={trigger}
            type="button"
            onClick={() => setConfirming(true)}
          >
            Delete account
          </button>
        )}
      </div>
    </section>
  );
}
