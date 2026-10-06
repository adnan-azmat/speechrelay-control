"use client";

import { useEffect, useRef, useState } from "react";
import styles from "../dashboard.module.css";
import {
  erasePlaygroundHistory,
  loadErasureStatus,
  settingsSignIn,
  singleFlight,
  uncertainRequest,
} from "../requests";

export function ErasurePanel({ storageLive }: { storageLive: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [run] = useState(singleFlight);

  const [checking, setChecking] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [authentication, setAuthentication] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (confirming) confirmButton.current?.focus();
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
  }
  async function check(signal: AbortSignal) {
    setChecking(true);
    setNotice("Checking deletion status…");
    const result = await loadErasureStatus(fetch, signal);
    if (signal.aborted) return;
    setChecking(false);
    if (result.kind === "success") {
      setAuthentication(false);
      setNotice(
        result.value === "pending"
          ? "Deletion is pending. Stored files may still be being removed."
          : "No erasure is currently pending. We could not confirm whether your earlier request completed.",
      );
    } else {
      setNotice("");
      setRecovery(true);
      setAuthentication(result.kind === "authentication-required");
      setFailure(uncertainRequest);
    }
  }
  async function perform(readOnly = false) {
    await run("erasure", async () => {
      const signal = lifetime.current!.signal;
      setFailure("");
      setAuthentication(false);
      setPending(true);
      try {
        if (readOnly) {
          await check(signal);
          return;
        }
        setNotice("Erasing playground recordings…");
        const result = await erasePlaygroundHistory(fetch, signal);
        if (signal.aborted) return;
        if (result.kind === "uncertain") {
          setRecovery(true);
          await check(signal);
          return;
        }
        if (result.kind !== "success") {
          setNotice("");
          setAuthentication(result.kind === "authentication-required");
          setFailure(
            result.kind === "authentication-required"
              ? "Sign in to check your recordings and try again."
              : "Erasure was rejected. Check your permissions before trying again.",
          );
          return;
        }

        setNotice(
          result.value === "complete"
            ? "Playground recordings erased."
            : "Playground recordings are hidden. Stored files are still being deleted; this finishes once no late upload can arrive, up to a day after your last playground key expires.",
        );
      } finally {
        if (!signal.aborted) {
          setPending(false);
          setChecking(false);
          restore.current = confirming;
          setConfirming(false);
        }
      }
    });
  }

  return (
    <section aria-labelledby="erasure-heading">
      <h2 id="erasure-heading">Erase playground recordings</h2>
      <p>
        Removes every playground recording kept for your account: transcripts
        and audio. Recordings made with API keys belong to your
        organization&apos;s projects and are not affected.
      </p>
      {!storageLive ? (
        <p>
          Existing recordings can still be erased while storage is unavailable.
          Physical deletion may remain pending.
        </p>
      ) : null}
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
        {recovery ? (
          <button
            type="button"
            aria-disabled={pending}
            onClick={() => {
              if (!pending) void perform(true);
            }}
          >
            Check current state
          </button>
        ) : null}
        {confirming ? (
          <div
            role="group"
            aria-label="Confirm erasing playground recordings"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !pending) cancel();
            }}
          >
            <p>This cannot be undone.</p>
            <button
              ref={confirmButton}
              type="button"
              disabled={pending}
              onClick={() => void perform()}
            >
              {checking
                ? "Checking…"
                : pending
                  ? "Erasing…"
                  : "Yes, erase playground recordings"}
            </button>{" "}
            <button type="button" disabled={pending} onClick={cancel}>
              Cancel
            </button>
          </div>
        ) : (
          <button
            ref={trigger}
            type="button"
            disabled={pending}
            onClick={() => setConfirming(true)}
          >
            {checking
              ? "Checking…"
              : pending
                ? "Erasing…"
                : "Erase playground recordings"}
          </button>
        )}
      </div>
    </section>
  );
}
