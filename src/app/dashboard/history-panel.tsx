"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { modeLabel } from "@/lib/dashboard/presentation";
import type { RetentionSeconds } from "@/lib/retention";
import styles from "./dashboard.module.css";
import {
  deleteStoredSession,
  loadHistory,
  loadTranscript,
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

function localDateTime(value: string | Date) {
  const date = new Date(value);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const label = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
  return `${label} (${timeZone})`;
}

function retentionLabel(seconds: RetentionSeconds) {
  return seconds === 0 ? "Off" : `${seconds / 86400} days`;
}

type Transcript = {
  sessionId: string;
  state: "loading" | "failed" | "ready";
  text: string;
} | null;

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
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [transcript, setTranscript] = useState<Transcript>(null);
  const run = useRef(singleFlight()).current;
  const mounted = useRef(true);

  const apply = useCallback((result: HistoryResult) => {
    // A failed reload keeps the list already on screen usable.
    setLoadFailed(!result.ok);
    setAuthenticationRequired(!result.ok && !!result.authenticationRequired);
    if (result.ok) {
      setSessions(result.sessions);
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
    setNotice(
      result.ok
        ? "Session history checked."
        : "Could not check session history.",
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
      return;
    }
    setSessions((current) => [...(current ?? []), ...result.sessions]);
    setSync(result.sync);
    setSyncProgress(result.syncProgress);
    setNextCursor(result.nextCursor);
  }

  function markPending(key: string, on: boolean) {
    setPending((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function remove(sessionId: string) {
    setFailure("");
    setNotice("Deleting session…");
    markPending(sessionId, true);
    const deleted = await run(`delete:${sessionId}`, () =>
      deleteStoredSession(sessionId),
    );
    if (deleted === undefined || !mounted.current) return;
    markPending(sessionId, false);
    if (!deleted) {
      setNotice("");
      setFailure(
        "Could not delete the session. It is still stored; try again.",
      );
      return;
    }
    setNotice("Session deleted.");
    setSessions(
      (current) =>
        current?.filter((item) => item.session_id !== sessionId) ?? null,
    );
    if (transcript?.sessionId === sessionId) setTranscript(null);
  }

  async function toggleTranscript(sessionId: string) {
    if (transcript?.sessionId === sessionId) {
      setTranscript(null);
      return;
    }
    setTranscript({ sessionId, state: "loading", text: "" });
    const text = await run(`transcript:${sessionId}`, () =>
      loadTranscript(sessionId),
    );
    if (text === undefined || !mounted.current) return;
    setTranscript((current) =>
      current?.sessionId === sessionId
        ? {
            sessionId,
            state: text === null ? "failed" : "ready",
            text: text ?? "",
          }
        : current,
    );
  }

  const hasRows = (sessions?.length ?? 0) > 0;
  const storageUnavailable = !storageLive;
  const { text: syncText, confirmedEmpty } = syncNotice(
    sync,
    syncProgress,
    hasRows,
  );
  const showSync = storageLive && !loading && !loadFailed;
  return (
    <section aria-labelledby="session-history-heading">
      <h2 id="session-history-heading">Session history</h2>
      <p role="status" aria-live="polite">
        {loading ? "Loading session history…" : notice}
      </p>
      {failure ? <p role="alert">{failure}</p> : null}
      {authenticationRequired ? (
        <p role="alert">
          Your sign-in has expired. Sign in again to check session history.{" "}
          <a href={sessionsSignIn}>Sign in to continue</a>
        </p>
      ) : loadFailed ? (
        <p role="alert">
          {sessions
            ? "Could not refresh session history. Showing the last loaded list."
            : "Unable to load session history."}
        </p>
      ) : null}
      {storageUnavailable ? (
        <>
          <p>
            Session history isn&apos;t available yet. Playground sessions are
            not saved today.
          </p>
          <p>
            Download a transcript before you leave the playground — it is the
            only copy.{" "}
            <Link href="https://play.speechrelay.online">
              Open the playground
            </Link>
            .
          </p>
        </>
      ) : null}
      {showSync && syncText ? <p>{syncText}</p> : null}
      {showSync && confirmedEmpty ? <p>No sessions stored yet.</p> : null}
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
        // table column at 375px (#224).
        <ul className={styles.sessionList}>
          {sessions.map((session) => {
            const id = session.session_id;
            const download = `/api/sessions/${encodeURIComponent(id)}/download`;
            const open = transcript?.sessionId === id;
            const panelId = `transcript-${encodeURIComponent(id)}`;
            // Every row repeats the same action names; the start time says
            // which session each one acts on.
            const startedId = `started-${encodeURIComponent(id)}`;
            return (
              <li key={id} className={styles.sessionRow}>
                <Link
                  href={`/dashboard/sessions/${encodeURIComponent(id)}`}
                  className={styles.sessionLink}
                >
                  <time id={startedId} dateTime={session.started_at}>
                    {localDateTime(session.started_at)}
                  </time>
                </Link>
                <dl className={styles.keyFacts}>
                  <div>
                    <dt>Mode</dt>
                    <dd>{modeLabel(session.mode)}</dd>
                  </div>
                  <div>
                    <dt>Audio</dt>
                    <dd>{session.audio_seconds} seconds</dd>
                  </div>
                  <div>
                    <dt>Retention</dt>
                    <dd>{retentionLabel(session.retention_seconds)}</dd>
                  </div>
                </dl>
                <div className={styles.sessionActions}>
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={open ? panelId : undefined}
                    aria-describedby={startedId}
                    onClick={() => void toggleTranscript(id)}
                  >
                    {open ? "Hide transcript" : "Show transcript"}
                  </button>
                  <a href={download} aria-describedby={startedId}>
                    Download text transcript
                  </a>
                  <a
                    href={`${download}?format=json`}
                    aria-describedby={startedId}
                  >
                    Download JSON transcript
                  </a>
                  <a
                    href={`${download}?format=audio`}
                    aria-describedby={startedId}
                  >
                    Download audio
                  </a>
                  <button
                    type="button"
                    disabled={pending.has(id)}
                    aria-describedby={startedId}
                    onClick={() => void remove(id)}
                  >
                    {pending.has(id) ? "Deleting…" : "Delete session"}
                  </button>
                </div>
                {open ? (
                  <TranscriptView id={panelId} transcript={transcript} />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {!loading && nextCursor !== null ? (
        <button
          type="button"
          disabled={loadingMore || checking}
          onClick={() => void loadMore()}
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

function TranscriptView({
  id,
  transcript,
}: {
  id: string;
  transcript: NonNullable<Transcript>;
}) {
  if (transcript.state === "loading") {
    return (
      <p id={id} role="status">
        Loading transcript…
      </p>
    );
  }
  if (transcript.state === "failed") {
    return (
      <p id={id} role="alert">
        Could not load the transcript.
      </p>
    );
  }
  // Rendered as text, never as HTML. Focusable so a long transcript can be
  // scrolled with the keyboard.
  return (
    <pre
      id={id}
      tabIndex={0}
      aria-label="Transcript"
      className={styles.transcript}
    >
      {transcript.text || "No transcript text was stored for this session."}
    </pre>
  );
}
