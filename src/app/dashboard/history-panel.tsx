"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { modeLabel } from "@/lib/dashboard/presentation";
import type { RetentionSeconds } from "@/lib/retention";
import styles from "./dashboard.module.css";
import { ScrollRegion } from "./scroll-region";
import {
  deleteStoredSession,
  loadHistory,
  loadTranscript,
  singleFlight,
  type HistoryResult,
  type HistorySession,
} from "./requests";

type SyncStatus = "complete" | "unconfigured" | "failed";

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
  const [nextCursor, setNextCursor] = useState<string | null>(
    initial?.nextCursor ?? null,
  );
  const [loading, setLoading] = useState(initialHistory === undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(
    initialHistory !== undefined && !initialHistory.ok,
  );
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [transcript, setTranscript] = useState<Transcript>(null);
  const run = useRef(singleFlight()).current;
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const result = await run("history", () => loadHistory());
    if (!mounted.current || result === undefined) return;
    setLoading(false);
    // A failed reload keeps the list already on screen usable.
    setLoadFailed(!result.ok);
    if (result.ok) {
      setSessions(result.sessions);
      setSync(result.sync);
      setNextCursor(result.nextCursor);
    }
  }, [run]);

  useEffect(() => {
    mounted.current = true;
    if (initialHistory === undefined) void load();
    return () => {
      mounted.current = false;
    };
  }, [initialHistory, load]);

  function refresh() {
    setLoading(true);
    return load();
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
      return;
    }
    setSessions((current) => [...(current ?? []), ...result.sessions]);
    setSync(result.sync);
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

  const emptyConfirmed =
    storageLive && sync === "complete" && sessions?.length === 0;
  const storageUnavailable = !storageLive;
  const syncUnavailable = storageLive && !loadFailed && sync !== "complete";
  return (
    <section aria-labelledby="session-history-heading">
      <h2 id="session-history-heading">Session history</h2>
      <p role="status" aria-live="polite">
        {loading ? "Loading session history…" : notice}
      </p>
      {failure ? <p role="alert">{failure}</p> : null}
      {loadFailed ? (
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
      {!loading && syncUnavailable ? (
        <p>
          Stored sessions could not be checked just now, so recent sessions may
          be missing from this list.
        </p>
      ) : null}
      {!loading && (loadFailed || syncUnavailable) ? (
        <button type="button" onClick={() => void refresh()}>
          Retry loading history
        </button>
      ) : null}
      {emptyConfirmed ? <p>No sessions stored yet.</p> : null}
      {sessions && sessions.length > 0 ? (
        <ScrollRegion className={styles.tableScroll} label="Session history">
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>Mode</th>
                <th>Audio</th>
                <th>Retention</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => {
                const id = session.session_id;
                const download = `/api/sessions/${encodeURIComponent(id)}/download`;
                const open = transcript?.sessionId === id;
                const panelId = `transcript-${encodeURIComponent(id)}`;
                return (
                  <Fragment key={id}>
                    <tr>
                      <td>
                        <Link
                          href={`/dashboard/sessions/${encodeURIComponent(id)}`}
                        >
                          <time dateTime={session.started_at}>
                            {localDateTime(session.started_at)}
                          </time>
                        </Link>
                      </td>
                      <td>{modeLabel(session.mode)}</td>
                      <td>{session.audio_seconds} seconds</td>
                      <td>{retentionLabel(session.retention_seconds)}</td>
                      <td className={styles.actions}>
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-controls={open ? panelId : undefined}
                          onClick={() => void toggleTranscript(id)}
                        >
                          {open ? "Hide transcript" : "Show transcript"}
                        </button>
                        <a href={download}>Download text transcript</a>
                        <a href={`${download}?format=json`}>
                          Download JSON transcript
                        </a>
                        <a href={`${download}?format=audio`}>Download audio</a>
                        <button
                          type="button"
                          disabled={pending.has(id)}
                          onClick={() => void remove(id)}
                        >
                          {pending.has(id) ? "Deleting…" : "Delete session"}
                        </button>
                      </td>
                    </tr>
                    {open ? (
                      <tr>
                        <td colSpan={5}>
                          <TranscriptView
                            id={panelId}
                            transcript={transcript}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </ScrollRegion>
      ) : null}
      {!loading && nextCursor !== null ? (
        <button
          type="button"
          disabled={loadingMore}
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
