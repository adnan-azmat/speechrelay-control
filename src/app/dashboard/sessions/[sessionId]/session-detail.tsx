import Link from "next/link";
import type { SessionDetailView } from "@/lib/dashboard/types";
import {
  durationLabel,
  modeLabel,
  retentionLabel,
} from "@/lib/dashboard/presentation";
import styles from "../../dashboard.module.css";
import { LocalTime } from "../../local-time";

const transcriptStatusLabel = {
  none: "No transcript was stored for this session.",
  empty: "A transcript was stored, but it has no completed speech.",
  stored: "A transcript is stored for this session.",
} as const;

/**
 * One stored session. Plain markup with no data fetching so both the
 * storage-live detail page and the tests can render it directly.
 */
export function SessionDetail({ session }: { session: SessionDetailView }) {
  const base = `/api/sessions/${encodeURIComponent(session.session_id)}/download`;
  return (
    <>
      <p>
        <Link href="/dashboard/sessions">Back to session history</Link>
      </p>
      <h1>Session</h1>
      <p className={styles.regionLead}>
        Recorded <LocalTime value={session.started_at} /> in {session.source}.
      </p>
      <section
        aria-labelledby="session-details-heading"
        className={styles.region}
      >
        <h2 id="session-details-heading">Details</h2>
        <dl className={styles.details}>
          <dt>Source</dt>
          <dd>{session.source}</dd>
          <dt>Mode</dt>
          <dd>{modeLabel(session.mode)}</dd>
          <dt>Duration</dt>
          <dd>{durationLabel(session.audio_seconds)} of audio</dd>
          <dt>Started</dt>
          <dd>
            <LocalTime value={session.started_at} />
          </dd>
          <dt>Ended</dt>
          <dd>
            <LocalTime value={session.ended_at} />
          </dd>
          <dt>Retention</dt>
          <dd>{retentionLabel(session.retention_seconds)} after it ran</dd>
          <dt>Transcript</dt>
          <dd>{transcriptStatusLabel[session.transcript_status]}</dd>
        </dl>
      </section>
      <section
        aria-labelledby="session-audio-heading"
        className={styles.region}
      >
        <h2 id="session-audio-heading">Audio</h2>
        {session.has_audio ? (
          <>
            <audio
              controls
              preload="none"
              src={`${base}?format=audio`}
              aria-label="Session audio"
            >
              Your browser cannot play this audio.{" "}
              <a href={`${base}?format=audio`}>Download the audio</a> instead.
            </audio>
            <p>
              <a href={`${base}?format=audio`}>Download audio</a>
            </p>
          </>
        ) : (
          <p>
            No audio is stored for this session, so there is nothing to play or
            download.
          </p>
        )}
      </section>
      <section
        aria-labelledby="session-transcript-heading"
        className={styles.region}
      >
        <h2 id="session-transcript-heading">Transcript</h2>
        <p>{transcriptStatusLabel[session.transcript_status]}</p>
        {session.transcript_status === "none" ? null : (
          <p>
            <a href={base}>Download text transcript</a>{" "}
            <a href={`${base}?format=json`}>Download JSON transcript</a>
          </p>
        )}
      </section>
    </>
  );
}
