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
  { id: "question", speaker: "mara", text: "Where shall we meet?" },
  { id: "cafe", speaker: "jon", text: "The café?", overlapGroup: "answers" },
  {
    id: "river",
    speaker: "noor",
    text: "By the river.",
    overlapGroup: "answers",
  },
];

const STARTS: Record<string, number> = {
  question: 500,
  cafe: 2800,
  river: 2800,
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
          "--turn-duration": `${words.length * 300 + 700}ms`,
        } as CSSProperties
      }
    >
      <div className={styles.voice}>
        <span className={styles.speaker}>{SPEAKERS[turn.speaker]}</span>
        <span className={styles.signal} aria-hidden="true">
          {[35, 65, 45, 90, 55, 100, 70, 40, 80, 50, 65, 30].map(
            (height, index) => (
              <i
                key={index}
                style={
                  {
                    "--bar-height": `${height}%`,
                    "--bar-delay": `${index * -70}ms`,
                  } as CSSProperties
                }
              />
            ),
          )}
        </span>
      </div>
      <p className={styles.text}>
        {words.map((word, index) => (
          <span
            className={styles.word}
            key={index}
            style={
              {
                "--word-start": `${start + 500 + index * 300}ms`,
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
      variant === "playground" && turn.id === "river"
        ? { ...turn, speaker: "mara" }
        : turn,
  );
  return (
    <figure
      ref={figure}
      className={[styles.replay, className].filter(Boolean).join(" ")}
      data-playback={playback}
    >
      <figcaption className={styles.caption}>
        <span>
          <span>Speech to text</span> <span className={styles.demo}>Demo</span>
        </span>
        <button
          type="button"
          className={styles.control}
          aria-label={
            playback === "running"
              ? "Pause example"
              : playback === "paused"
                ? "Resume example"
                : "Replay example"
          }
          onClick={() => {
            if (playback === "complete") {
              setRun((value) => value + 1);
              setPlayback("running");
            } else setPlayback(playback === "running" ? "paused" : "running");
          }}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            {playback === "running" ? (
              <path d="M9 5v14M15 5v14" />
            ) : playback === "paused" ? (
              <path d="m9 5 10 7-10 7Z" />
            ) : (
              <>
                <path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" />
              </>
            )}
          </svg>
        </button>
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
              <p className={styles.overlapLabel}>Together</p>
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
      {variant === "marketing" && (
        <p className={styles.note}>Free playground: two speakers</p>
      )}
    </figure>
  );
}
