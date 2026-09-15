"use client";

import { useEffect, useState } from "react";
import { RETENTION_CHOICES, type RetentionSeconds } from "@/lib/retention";

type HistorySession = {
  session_id: string;
  mode: string;
  started_at: string;
  audio_seconds: number;
  retention_seconds: RetentionSeconds;
};

function retentionLabel(seconds: RetentionSeconds) {
  return seconds === 0 ? "Off" : `${seconds / 86400} days`;
}

export function HistoryPanel() {
  const [sessions, setSessions] = useState<HistorySession[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // State is set from the request's callback rather than in the effect body,
  // and the flag drops a response that lands after unmount.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/sessions")
      .then(async (response) => ({
        ok: response.ok,
        body: (await response.json()) as unknown,
      }))
      .then(({ ok, body }) => {
        if (cancelled) return;
        if (!ok) {
          setError("Unable to load session history");
          return;
        }
        setSessions((body as { sessions: HistorySession[] }).sessions);
      })
      .catch(() => {
        if (!cancelled) setError("Unable to load session history");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function remove(sessionId: string) {
    setError(null);
    const response = await fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: "DELETE",
      },
    );
    if (!response.ok) {
      setError("Unable to delete session");
      return;
    }
    setSessions(
      (current) =>
        current?.filter((item) => item.session_id !== sessionId) ?? null,
    );
  }

  return (
    <section aria-labelledby="session-history-heading">
      <h2 id="session-history-heading">Session history</h2>
      {error ? <p role="alert">{error}</p> : null}
      {sessions?.length === 0 ? <p>No sessions stored yet.</p> : null}
      {sessions && sessions.length > 0 ? (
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
            {sessions.map((session) => (
              <tr key={session.session_id}>
                <td>{new Date(session.started_at).toLocaleString()}</td>
                <td>{session.mode}</td>
                <td>{session.audio_seconds} seconds</td>
                <td>{retentionLabel(session.retention_seconds)}</td>
                <td>
                  <a
                    href={`/api/sessions/${encodeURIComponent(session.session_id)}/download`}
                  >
                    Download text transcript
                  </a>{" "}
                  <a
                    href={`/api/sessions/${encodeURIComponent(session.session_id)}/download?format=json`}
                  >
                    Download JSON transcript
                  </a>{" "}
                  <a
                    href={`/api/sessions/${encodeURIComponent(session.session_id)}/download?format=audio`}
                  >
                    Download audio
                  </a>{" "}
                  <button
                    type="button"
                    onClick={() => remove(session.session_id)}
                  >
                    Delete session
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
