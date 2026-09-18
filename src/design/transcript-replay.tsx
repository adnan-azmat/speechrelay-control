import type { CSSProperties } from "react";
import styles from "./transcript-replay.module.css";

export type TranscriptReplayTurn = {
  speaker: string;
  words: readonly string[];
  speakerTone: "one" | "two";
};

// This is one deliberately short, fictional exchange. It is shared with the
// playground so the two surfaces demonstrate the same kind of output without
// pretending that a visitor's microphone is already connected.
export const RECORDED_TRANSCRIPT: readonly TranscriptReplayTurn[] = [
  {
    speaker: "Mara",
    speakerTone: "one",
    words: ["The", "room", "is", "ready", "when", "you", "are."],
  },
  {
    speaker: "Jon",
    speakerTone: "two",
    words: ["Good.", "Let’s", "begin", "with", "the", "opening", "question."],
  },
];

export function RecordedTranscriptReplay({
  className,
}: {
  className?: string;
}) {
  return (
    <figure className={[styles.replay, className].filter(Boolean).join(" ")}>
      <figcaption className={styles.caption}>Recorded example</figcaption>
      <div className={styles.stage} aria-hidden="true">
        {RECORDED_TRANSCRIPT.map((turn, turnIndex) => (
          <div
            className={`${styles.turn} ${
              turn.speakerTone === "two" ? styles.turnSpeakerTwo : ""
            }`}
            key={turn.speaker}
          >
            <span className={styles.speaker}>{turn.speaker}</span>
            <p className={styles.text}>
              {turn.words.map((word, wordIndex) => (
                <span key={word}>
                  <span
                    className={styles.word}
                    style={
                      {
                        animationDelay: `${turnIndex * 1.4 + wordIndex * 0.18}s`,
                      } as CSSProperties
                    }
                  >
                    {word}
                  </span>{" "}
                </span>
              ))}
            </p>
          </div>
        ))}
      </div>
      <div className={styles.srOnly}>
        {RECORDED_TRANSCRIPT.map((turn) => (
          <p key={turn.speaker}>
            {turn.speaker}: {turn.words.join(" ")}
          </p>
        ))}
      </div>
    </figure>
  );
}
