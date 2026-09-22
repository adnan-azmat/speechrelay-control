"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import styles from "./transcript-replay.module.css";

const SPEAKERS = { mara: "Mara", jon: "Jon", noor: "Noor" } as const;

type Turn = {
  id: string;
  speaker: keyof typeof SPEAKERS;
  text: string;
  overlapGroup?: string;
};

export const CONVERSATION_TRANSCRIPT: readonly Turn[] = [
  {
    id: "question",
    speaker: "mara",
    text: "Can we move the interview to Thursday?",
  },
  { id: "room", speaker: "jon", text: "Thursday works. I can book the room." },
  { id: "lunch", speaker: "mara", text: "After lunch?", overlapGroup: "time" },
  { id: "time", speaker: "jon", text: "Around two?", overlapGroup: "time" },
  {
    id: "invite",
    speaker: "noor",
    text: "Two works for me. I’ll send the invite.",
  },
  { id: "goodbye", speaker: "jon", text: "Great, see you then." },
];

const STARTS: Record<string, number> = {
  question: 400,
  room: 2900,
  lunch: 5600,
  time: 5600,
  invite: 7800,
  goodbye: 10600,
};

function Utterance({ turn }: { turn: Turn }) {
  const words = turn.text.split(" ");
  const start = STARTS[turn.id] ?? 0;
  return (
    <div
      className={styles.turn}
      data-speaker={turn.speaker}
      data-turn={turn.id}
      style={
        {
          "--turn-start": `${start}ms`,
          "--turn-duration": `${words.length * 240 + 500}ms`,
        } as CSSProperties
      }
    >
      <span className={styles.speaker}>
        <span className={styles.signal} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        {SPEAKERS[turn.speaker]}
      </span>
      <p className={styles.text}>
        {words.map((word, index) => (
          <span
            className={styles.word}
            key={index}
            style={
              {
                "--word-start": `${start + index * 240}ms`,
              } as CSSProperties
            }
          >
            {word}
            {index < words.length - 1 ? " " : ""}
          </span>
        ))}
      </p>
    </div>
  );
}

export function RecordedTranscriptReplay({
  className,
  variant = "marketing",
}: {
  className?: string;
  variant?: "marketing" | "playground";
}) {
  const [playback, setPlayback] = useState<
    "static" | "running" | "paused" | "complete"
  >("static");
  const [run, setRun] = useState(0);
  const figure = useRef<HTMLElement>(null);
  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    // Start only when the example is visible; the server document stays readable.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !preference.matches) {
          setPlayback("running");
          observer.disconnect();
        }
      },
      { threshold: 0.25 },
    );
    if (figure.current) observer.observe(figure.current);
    const updatePreference = () => {
      if (preference.matches) {
        setPlayback("static");
      } else if (figure.current) {
        observer.disconnect();
        observer.observe(figure.current);
      }
    };
    preference.addEventListener("change", updatePreference);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", updatePreference);
    };
  }, []);
  const turns = CONVERSATION_TRANSCRIPT.map(
    (turn): Turn =>
      variant === "playground" && turn.id === "invite"
        ? { ...turn, speaker: "mara", text: "Two works. I’ll send the invite." }
        : turn,
  );
  return (
    <figure
      ref={figure}
      className={[styles.replay, className].filter(Boolean).join(" ")}
      data-playback={playback}
    >
      <figcaption className={styles.caption}>
        <span>Conversation transcript</span>
        <span className={styles.status}>
          {playback === "running"
            ? "Words arriving"
            : playback === "paused"
              ? "Example paused"
              : "Illustrative example"}
        </span>
      </figcaption>
      <div
        className={styles.stage}
        key={run}
        onAnimationEnd={(event) => {
          if ((event.target as HTMLElement).dataset.finish === "true")
            setPlayback("complete");
        }}
      >
        <span className={styles.clock} data-finish="true" aria-hidden="true" />
        {turns.map((turn, index) => {
          if (!turn.overlapGroup)
            return <Utterance key={turn.id} turn={turn} />;
          if (turns[index - 1]?.overlapGroup === turn.overlapGroup) return null;
          return (
            <div className={styles.overlap} key={turn.overlapGroup}>
              <p className={styles.overlapLabel}>Speaking at the same time</p>
              <div className={styles.overlapTurns}>
                {turns
                  .filter((other) => other.overlapGroup === turn.overlapGroup)
                  .map((other) => (
                    <Utterance key={other.id} turn={other} />
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className={styles.controls}>
        <button
          type="button"
          className={styles.control}
          onClick={() => {
            if (playback === "complete") {
              setRun((value) => value + 1);
              setPlayback("running");
            } else setPlayback(playback === "running" ? "paused" : "running");
          }}
        >
          {playback === "running"
            ? "Pause example"
            : playback === "paused"
              ? "Resume example"
              : "Replay example"}
        </button>
        <span className={styles.controlNote}>
          No audio. Follow each speaker.
        </span>
      </div>
      <p className={styles.note}>
        {variant === "marketing"
          ? "Illustrative conversation. The free playground supports two speakers."
          : "Illustrative conversation."}
      </p>
    </figure>
  );
}
