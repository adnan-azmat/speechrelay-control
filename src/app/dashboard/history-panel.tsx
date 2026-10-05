"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { siteHref } from "@/design/sites";
import { durationLabel, retentionLabel } from "@/lib/dashboard/presentation";
import styles from "./dashboard.module.css";
import { DeleteSession } from "./delete-session";
import { DownloadLink } from "./download-link";
import { LocalTime } from "./local-time";
import {
  loadHistory,
  sessionsSignIn,
  singleFlight,
  type HistoryResult,
  type HistorySession,
  type SyncProgress,
} from "./requests";

type SyncStatus = "complete" | "unconfigured" | "failed";

/**
 * What the list can honestly say about stored sessions it has not shown. Only
 * a `complete` progress confirms a full check; a producer that sends only the
 * legacy `sync` field, or a progress this client cannot read, is unconfirmed.
 */
function syncNotice(
  sync: SyncStatus,
  progress: SyncProgress | null,
  hasRows: boolean,
): { text: string | null; confirmedEmpty: boolean } {
  if (progress?.status === "complete")
    return { text: null, confirmedEmpty: !hasRows };
  if (progress?.status === "partial" && progress.reason === "retry")
    return {
      text: "Some sessions could not be checked. Try again later.",
      confirmedEmpty: false,
    };
  if (progress?.status === "partial" || (!progress && sync === "complete"))
    return {
      text: hasRows
        ? "Showing sessions found so far. Check again to look for more."
        : "Session history is still being checked. Check again to look for more sessions.",
      confirmedEmpty: false,
    };
  return {
    text: "Stored sessions could not be checked just now, so recent sessions may be missing from this list.",
    confirmedEmpty: false,
  };
}

/** What a row holds, so a list called Recordings does not promise audio
    for a session that kept only its transcript. Null for an older response,
    which says nothing either way. */
function storedLabel(session: HistorySession): string | null {
  if (session.has_audio === undefined || session.has_transcript === undefined)
    return null;
  if (session.has_audio && session.has_transcript)
    return "Transcript and audio";
  if (session.has_transcript) return "Transcript only";
  if (session.has_audio) return "Audio only";
  return "Nothing to open";
}

function loadFailedText(listShown: boolean): string {
  return listShown
    ? "Could not refresh session history. Showing the last loaded list."
    : "Unable to load session history.";
}

export function HistoryPanel({
  storageLive = false,
  initialHistory,
}: {
  storageLive?: boolean;
  initialHistory?: HistoryResult;
}) {
  const initial = initialHistory?.ok ? initialHistory : null;
  const [sessions, setSessions] = useState<HistorySession[] | null>(
    initial?.sessions ?? null,
  );
  const [sync, setSync] = useState<SyncStatus>(initial?.sync ?? "unconfigured");
  const [syncProgress, setSyncProgress] = useState<SyncProgress | null>(
    initial?.syncProgress ?? null,
  );
  const [nextCursor, setNextCursor] = useState<string | null>(
    initial?.nextCursor ?? null,
  );
  const [loading, setLoading] = useState(initialHistory === undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(
    initialHistory !== undefined && !initialHistory.ok,
  );
  const [authenticationRequired, setAuthenticationRequired] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const run = useRef(singleFlight()).current;
  const mounted = useRef(true);
  // Sessions this view saw deleted. A read that started before the delete can
  // answer after it, and must not bring the row back (#292).
  const deleted = useRef(new Set<string>());

  const apply = useCallback((result: HistoryResult) => {
    // A failed reload keeps the list already on screen usable.
    setLoadFailed(!result.ok);
    setAuthenticationRequired(!result.ok && !!result.authenticationRequired);
    if (result.ok) {
      setSessions(
        result.sessions.filter((row) => !deleted.current.has(row.session_id)),
      );
      setSync(result.sync);
      setSyncProgress(result.syncProgress);
      setNextCursor(result.nextCursor);
    }
  }, []);

  const load = useCallback(async () => {
    const result = await run("history", () => loadHistory());
    if (!mounted.current || result === undefined) return;
    setLoading(false);
    apply(result);
  }, [run, apply]);

  useEffect(() => {
    mounted.current = true;
    if (initialHistory === undefined) void load();
    return () => {
      mounted.current = false;
    };
  }, [initialHistory, load]);

  // One explicit request per press, never a timer: the server bounds each
  // check, and a partial result asks the person to check again.
  async function checkAgain() {
    setChecking(true);
    setNotice("Checking for sessions…");
    const result = await run("history", () => loadHistory());
    // Undefined means a check is already running; that one finishes the state.
    if (result === undefined || !mounted.current) return;
    setChecking(false);
    apply(result);
    // A failed press is told once, in the status the press already speaks
    // through, and the alert below stays away rather than repeat it (#322). An
    // expired sign-in is left to the alert, which carries the sign-in link.
    setNotice(
      result.ok
        ? "Session history checked."
        : result.authenticationRequired
          ? ""
          : loadFailedText(!!sessions),
    );
  }

  async function loadMore() {
    if (nextCursor === null) return;
    setLoadingMore(true);
    const result = await run("history:more", () => loadHistory(nextCursor));
    if (!mounted.current || result === undefined) {
      setLoadingMore(false);
      return;
    }
    setLoadingMore(false);
    // A failed continuation keeps what is already shown; the button remains
    // so the same page can be requested again.
    if (!result.ok) {
      setLoadFailed(true);
      setAuthenticationRequired(!!result.authenticationRequired);
      // An earlier press's notice may hold the alert's sentence, which would
      // keep this failure's alert from showing.
      setNotice("");
      return;
    }
    // A page that loaded answers the earlier failure's alert.
    setLoadFailed(false);
    setAuthenticationRequired(false);
    setSessions((current) => [
      ...(current ?? []),
      ...result.sessions.filter((row) => !deleted.current.has(row.session_id)),
    ]);
    setSync(result.sync);
    setSyncProgress(result.syncProgress);
    setNextCursor(result.nextCursor);
  }

  // The row and its buttons are gone, so focus moves to the list's heading
  // rather than falling to the top of the page.
  function removed(sessionId: string, outcome: "deleted" | "gone") {
    deleted.current.add(sessionId);
    setNotice(
      outcome === "deleted"
        ? "Recording deleted."
        : "That recording had already been deleted.",
    );
    setSessions(
      (current) =>
        current?.filter((item) => item.session_id !== sessionId) ?? null,
    );
    headingRef.current?.focus();
  }

  // Back from a recording names its row in the hash (#315). Next's client
  // navigation sets no :target, so the list reads the hash itself, marks the
  // row and puts focus on its name. New hooks stay last: the panel's tests
  // mock hooks by call order.
  const [returnedTo, setReturnedTo] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active || typeof window === "undefined") return;
      const id = window.location.hash.slice(1);
      if (!id.startsWith("recording-")) return;
      setReturnedTo(id);
      document
        .getElementById(id)
        ?.querySelector<HTMLAnchorElement>("a")
        ?.focus();
    });
    return () => {
      active = false;
    };
  }, []);

  const hasRows = (sessions?.length ?? 0) > 0;
  const storageUnavailable = !storageLive;
  const { text: syncText, confirmedEmpty } = syncNotice(
    sync,
    syncProgress,
    hasRows,
  );
  const showSync = storageLive && !loading && !loadFailed;
  const failedText = loadFailedText(!!sessions);
  return (
    <section aria-labelledby="session-history-heading">
      <h2 id="session-history-heading" ref={headingRef} tabIndex={-1}>
        All recordings
      </h2>
      <p role="status" aria-live="polite">
        {loading ? "Loading session history…" : notice}
      </p>
      {authenticationRequired ? (
        <p role="alert">
          Your sign-in has expired. Sign in again to check session history.{" "}
          <a href={sessionsSignIn}>Sign in to continue</a>
        </p>
      ) : loadFailed && notice !== failedText ? (
        <p role="alert">{failedText}</p>
      ) : null}
      {storageUnavailable ? (
        <>
          <p>
            Session history isn&apos;t available yet. Playground sessions are
            not saved today.
          </p>
          <p>
            Download a transcript before you leave the playground — it is the
            only copy. <a href={siteHref("play")}>Open the playground</a>.
          </p>
        </>
      ) : null}
      {showSync && syncText ? <p>{syncText}</p> : null}
      {/* Only a confirmed empty check invites a first recording; every
          other state keeps its own facts (#311). Whether history is on is not
          read here, so the sentence says when a session would not appear. */}
      {showSync && confirmedEmpty ? (
        <div className={styles.firstRecording}>
          <p>No recordings saved yet.</p>
          <p>
            A playground session appears here a few minutes after it ends,
            unless playground history is set to Off in{" "}
            <Link href="/dashboard/settings">Settings</Link>.
          </p>
          <p>
            <a className={styles.openAction} href={siteHref("play")}>
              Open the playground
            </a>
          </p>
        </div>
      ) : null}
      {/* Stays mounted while its request runs so keyboard focus is kept;
          aria-disabled rather than disabled, which would drop focus. */}
      {!loading && (storageLive || loadFailed) ? (
        <p>
          <button
            type="button"
            aria-disabled={checking || loadingMore}
            onClick={() => {
              // A page being appended would land on the replaced first page.
              if (!checking && !loadingMore) void checkAgain();
            }}
          >
            {checking ? "Checking…" : "Check again"}
          </button>
        </p>
      ) : null}
      {sessions && sessions.length > 0 ? (
        // One rule-separated row per session, as in the key inventory (#173):
        // start time, facts, then actions, so nothing is squeezed into a
        // table column at 375px (#224). Reading the transcript and playing
        // the audio happen on the session's own page.
        <ul className={styles.sessionList}>
          {sessions.map((session) => {
            const id = session.session_id;
            const href = `/dashboard/sessions/${encodeURIComponent(id)}`;
            const download = `/api/sessions/${encodeURIComponent(id)}/download`;
            // Every row repeats the same action names; the start time says
            // which session each one acts on.
            const startedId = `started-${encodeURIComponent(id)}`;
            return (
              // The id lets the recording page's Back link return to this
              // row (#315).
              <li
                key={id}
                id={`recording-${encodeURIComponent(id)}`}
                className={
                  returnedTo === `recording-${encodeURIComponent(id)}`
                    ? `${styles.sessionRow} ${styles.returnedRow}`
                    : styles.sessionRow
                }
              >
                <Link href={href} className={styles.sessionLink}>
                  <LocalTime
                    id={startedId}
                    value={session.started_at}
                    compact
                  />
                </Link>
                <dl className={styles.keyFacts}>
                  <div>
                    <dt>Audio</dt>
                    <dd>{durationLabel(session.audio_seconds)}</dd>
                  </div>
                  {storedLabel(session) ? (
                    <div>
                      <dt>Kept</dt>
                      <dd>{storedLabel(session)}</dd>
                    </div>
                  ) : null}
                  <div>
                    {/* The server's effective deadline; an older response
                        without one keeps the period it was kept for (#312). */}
                    {session.expires_at ? (
                      <>
                        <dt>Available until</dt>
                        <dd>
                          <LocalTime value={session.expires_at} compact />
                        </dd>
                      </>
                    ) : (
                      <>
                        <dt>Kept for</dt>
                        <dd>{retentionLabel(session.retention_seconds)}</dd>
                      </>
                    )}
                  </div>
                </dl>
                <div className={styles.sessionActions}>
                  <Link
                    href={href}
                    className={styles.openAction}
                    aria-describedby={startedId}
                  >
                    {session.has_transcript === false
                      ? "Open recording"
                      : "Open transcript"}
                  </Link>
                  <div className={styles.rowSecondary}>
                    {session.has_transcript === false ? null : (
                      <DownloadLink
                        href={download}
                        returnTo="/dashboard/sessions"
                        aria-describedby={startedId}
                      >
                        Download transcript
                      </DownloadLink>
                    )}
                    {session.has_audio === false ? null : (
                      <DownloadLink
                        href={`${download}?format=audio`}
                        returnTo="/dashboard/sessions"
                        aria-describedby={startedId}
                      >
                        Download audio
                      </DownloadLink>
                    )}
                    <DeleteSession
                      sessionId={id}
                      describedBy={startedId}
                      onDeleted={(outcome) => removed(id, outcome)}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!loading && nextCursor !== null ? (
        // aria-disabled, as above: a disabled button drops keyboard focus,
        // and a failed page is retried from this same button.
        <button
          type="button"
          aria-disabled={loadingMore || checking}
          onClick={() => {
            if (!loadingMore && !checking) void loadMore();
          }}
        >
          {loadingMore ? "Loading older sessions…" : "Load older sessions"}
        </button>
      ) : null}
      <p>
        To erase all playground history at once, go to{" "}
        <Link href="/dashboard/settings">Settings</Link>.
      </p>
    </section>
  );
}
