import Link from "next/link";
import type { SessionDetailView } from "@/lib/dashboard/types";
import {
  durationLabel,
  modeLabel,
  retentionLabel,
} from "@/lib/dashboard/presentation";
import {
  clockLabel,
  conversationBlocks,
  OVERLAP_LABEL,
  speakerName,
  speakerSlot,
  turnsAreTimed,
  turnStart,
  type TranscriptTurn,
} from "@/lib/transcript";
import styles from "../../dashboard.module.css";
import { DownloadLink } from "../../download-link";
import { LocalTime } from "../../local-time";
import { DeletableSession } from "./deletable-session";
import { PlayFrom, SessionAudio } from "./session-audio";

const transcriptStatusLabel = {
  none: "No transcript was stored for this session.",
  empty: "A transcript was stored, but it has no completed speech.",
} as const;

// The playground's marks (play `SPEAKER_MARKS`): a shape as well as a colour,
// so no speaker is told apart by colour alone.
const SPEAKER_MARKS = ["●", "■", "▲", "◆", "○", "□", "△", "◇"];

function SpeakerMark({ speaker }: { speaker: string }) {
  const slot = speakerSlot(speaker);
  return (
    <span className={styles.speakerMark} aria-hidden="true">
      {slot === null ? "?" : SPEAKER_MARKS[slot]}
    </span>
  );
}

function Turn({
  turn,
  timed,
  playable,
}: {
  turn: TranscriptTurn;
  timed: boolean;
  playable: boolean;
}) {
  const name = speakerName(turn.speaker);
  return (
    <li
      className={styles.turn}
      data-speaker={speakerSlot(turn.speaker) ?? "none"}
    >
      <h3>
        <SpeakerMark speaker={turn.speaker} />
        {name}
        {timed && playable ? (
          <PlayFrom seconds={turnStart(turn)} speaker={name} />
        ) : timed ? (
          <span className={styles.turnTime}>
            <span className={styles.srOnly}>at </span>
            {clockLabel(turnStart(turn))}
          </span>
        ) : null}
      </h3>
      {/* Rendered as text, never as HTML. */}
      <p>{turn.text}</p>
    </li>
  );
}

/**
 * One stored session: audio, then the transcript as the playground showed it,
 * then its downloads, facts and deletion. Plain markup with no data fetching
 * so both the storage-live detail page and the tests can render it directly.
 */
export function SessionDetail({ session }: { session: SessionDetailView }) {
  const base = `/api/sessions/${encodeURIComponent(session.session_id)}/download`;
  const page = `/dashboard/sessions/${encodeURIComponent(session.session_id)}`;
  const speakers = [...new Set(session.turns.map((turn) => turn.speaker))];
  const timed = turnsAreTimed(session.turns);
  // Words nobody was matched to are not another person.
  const named = speakers.filter((speaker) => speakerSlot(speaker) !== null);
  const speakerCount =
    named.length > 0
      ? `, ${named.length} speaker${named.length === 1 ? "" : "s"}`
      : "";
  return (
    <DeletableSession sessionId={session.session_id}>
      <p>
        {/* Back to this recording's own row, not the top of the list. */}
        <Link
          href={`/dashboard/sessions#recording-${encodeURIComponent(session.session_id)}`}
        >
          Back to recordings
        </Link>
      </p>
      <h1>Recording</h1>
      <p className={styles.regionLead}>
        Recorded <LocalTime value={session.started_at} />.{" "}
        {durationLabel(session.audio_seconds)} of audio{speakerCount}.
      </p>
      {/* Listening and reading lead; keeping a copy and the session's facts
          sit beside them on a wide screen and after them on a narrow one,
          in the same order for the keyboard (#315). */}
      <div className={styles.recording}>
        <div className={styles.recordingMain}>
          <section
            aria-labelledby="session-audio-heading"
            className={styles.region}
          >
            <h2 id="session-audio-heading">Audio</h2>
            {session.has_audio ? (
              <SessionAudio src={`${base}?format=audio`} returnTo={page} />
            ) : (
              <p>
                No audio is stored for this session, so there is nothing to play
                or download.
              </p>
            )}
          </section>
          <section
            aria-labelledby="session-transcript-heading"
            className={styles.region}
          >
            <h2 id="session-transcript-heading">Transcript</h2>
            {session.transcript_status === "stored" ? (
              <>
                <ul className={styles.speakerKey} aria-label="Speakers">
                  {speakers.map((speaker) => (
                    <li
                      key={speaker}
                      data-speaker={speakerSlot(speaker) ?? "none"}
                    >
                      <SpeakerMark speaker={speaker} />
                      {speakerName(speaker)}
                    </li>
                  ))}
                </ul>
                {/* Focusable so a long transcript can be scrolled by keyboard. */}
                <div
                  className={styles.conversation}
                  role="region"
                  aria-label="Conversation"
                  tabIndex={0}
                >
                  <ol>
                    {conversationBlocks(session.turns).map((block, index) =>
                      block.overlap ? (
                        <li key={index} className={styles.overlap}>
                          <p className={styles.overlapLabel}>{OVERLAP_LABEL}</p>
                          <ul className={styles.lanes}>
                            {block.items.map((turn) => (
                              <Turn
                                key={turn.speaker}
                                turn={turn}
                                timed={timed}
                                playable={session.has_audio}
                              />
                            ))}
                          </ul>
                        </li>
                      ) : (
                        <Turn
                          key={index}
                          turn={block.items[0]!}
                          timed={timed}
                          playable={session.has_audio}
                        />
                      ),
                    )}
                  </ol>
                </div>
              </>
            ) : (
              <p>{transcriptStatusLabel[session.transcript_status]}</p>
            )}
          </section>
        </div>
        <div className={styles.recordingAside}>
          <section
            aria-labelledby="session-downloads-heading"
            className={styles.region}
          >
            <h2 id="session-downloads-heading">Keep a copy</h2>
            {/* When it stops being available sits with the ways to keep it
                (#312). The date is the server's; it says when the recording can
                no longer be opened here, not when storage erases it. */}
            <p>
              {session.expires_at ? (
                <>
                  Available until <LocalTime value={session.expires_at} />.
                  Download what you want to keep before then.
                </>
              ) : (
                <>
                  Kept for {retentionLabel(session.retention_seconds)} after it
                  ran.
                </>
              )}
            </p>
            {session.transcript_status === "none" && !session.has_audio ? (
              <p>Nothing is stored for this session to download.</p>
            ) : (
              <ul className={styles.downloads}>
                {session.transcript_status === "none" ? null : (
                  <>
                    <li>
                      <DownloadLink
                        href={base}
                        returnTo={page}
                        after=" — plain text, one block per speaker turn"
                      >
                        Transcript
                      </DownloadLink>
                    </li>
                    <li>
                      <DownloadLink
                        href={`${base}?format=json`}
                        returnTo={page}
                        after=" — the stored events as JSON lines, with timings"
                      >
                        Transcript data
                      </DownloadLink>
                    </li>
                  </>
                )}
                {session.has_audio ? (
                  <li>
                    <DownloadLink
                      href={`${base}?format=audio`}
                      returnTo={page}
                      after=" — WAV"
                    >
                      Audio
                    </DownloadLink>
                  </li>
                ) : null}
              </ul>
            )}
          </section>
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
            </dl>
          </section>
        </div>
      </div>
    </DeletableSession>
  );
}
