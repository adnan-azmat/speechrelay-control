"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { RetentionSeconds } from "@/lib/retention";
import styles from "./dashboard.module.css";
import {
  deleteStoredSession,
  erasePlaygroundHistory,
  loadHistory,
  loadTranscript,
  singleFlight,
  type HistorySession,
} from "./requests";

function retentionLabel(seconds: RetentionSeconds) {
  return seconds === 0 ? "Off" : `${seconds / 86400} days`;
}

type Transcript = {
  sessionId: string;
  state: "loading" | "failed" | "ready";
  text: string;
} | null;

export function HistoryPanel() {
  const [sessions, setSessions] = useState<HistorySession[] | null>(null);
  const [complete, setComplete] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [transcript, setTranscript] = useState<Transcript>(null);
  const [confirmingErasure, setConfirmingErasure] = useState(false);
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
      setComplete(result.complete);
      setNextCursor(result.nextCursor);
    }
  }, [run]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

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
    setComplete(result.complete);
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

  async function erase() {
    setConfirmingErasure(false);
    setFailure("");
    setNotice("Erasing playground history…");
    markPending("erasure", true);
    const status = await run("erasure", () => erasePlaygroundHistory());
    if (status === undefined || !mounted.current) return;
    markPending("erasure", false);
    if (status === null) {
      setNotice("");
      setFailure("Could not erase playground history. Nothing was changed.");
      return;
    }
    setNotice(
      status === "complete"
        ? "Playground history erased."
        : "Playground history is hidden. Stored files are still being deleted; this finishes once no late upload can arrive, up to a day after your last playground key expires.",
    );
    setTranscript(null);
    await refresh();
  }

  const emptyConfirmed = complete && sessions?.length === 0;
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
      {!loading && sessions && !complete ? (
        <p>
          Stored sessions could not be checked just now, so recent sessions may
          be missing from this list.
        </p>
      ) : null}
      {!loading && (loadFailed || (sessions && !complete)) ? (
        <button type="button" onClick={() => void refresh()}>
          Retry loading history
        </button>
      ) : null}
      {emptyConfirmed ? <p>No sessions stored yet.</p> : null}
      {sessions && sessions.length > 0 ? (
        <div className={styles.tableScroll}>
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
                      <td>{new Date(session.started_at).toLocaleString()}</td>
                      <td>{session.mode}</td>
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
        </div>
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
      <h3>Erase playground history</h3>
      <p>
        Removes every playground session stored for your account. Sessions
        recorded with API keys belong to your organization&apos;s projects and
        are not affected.
      </p>
      {confirmingErasure ? (
        <div role="group" aria-label="Confirm erasing playground history">
          <p>This cannot be undone.</p>
          <button type="button" onClick={() => void erase()}>
            Yes, erase playground history
          </button>{" "}
          <button type="button" onClick={() => setConfirmingErasure(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={pending.has("erasure")}
          onClick={() => setConfirmingErasure(true)}
        >
          {pending.has("erasure") ? "Erasing…" : "Erase playground history"}
        </button>
      )}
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
