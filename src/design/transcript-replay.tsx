"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import cues from "./transcript-cues.json";
import styles from "./transcript-replay.module.css";

const MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const subscribeReady = () => () => {};
function subscribeMotion(onChange: () => void) {
  const preference = window.matchMedia(MOTION_QUERY);
  preference.addEventListener("change", onChange);
  return () => preference.removeEventListener("change", onChange);
}

const SPEAKERS = { mara: "Mara", jon: "Jon", noor: "Noor" } as const;
type Turn = { id: string; speaker: keyof typeof SPEAKERS; text: string };
type Playback = "static" | "running" | "paused" | "complete";
export const CONVERSATION_TRANSCRIPT: readonly Turn[] = [
  { id: "question", speaker: "mara", text: "Where shall we meet?" },
  { id: "cafe", speaker: "jon", text: "The café has a table outside." },
  { id: "river", speaker: "noor", text: "By the river, if the weather holds." },
];

export function RecordedTranscriptReplay({
  className,
  variant = "marketing",
}: {
  className?: string;
  variant?: "marketing" | "playground";
}) {
  const [playback, setPlayback] = useState<Playback>("static");
  const [position, setPosition] = useState(0);
  const [run, setRun] = useState(0);
  const [sound, setSound] = useState(false);
  const ready = useSyncExternalStore(
    subscribeReady,
    () => true,
    () => false,
  );
  const reducedMotion = useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(MOTION_QUERY).matches,
    () => false,
  );
  const [audioError, setAudioError] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const figure = useRef<HTMLElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const positionRef = useRef(0);
  const request = useRef(0);
  const timing = cues[variant];

  useEffect(() => {
    const player = audio.current;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !preference.matches) {
          setPlayback((current) =>
            current === "static" ? "running" : current,
          );
          observer.disconnect();
        }
      },
      { threshold: 0.25 },
    );
    if (figure.current) observer.observe(figure.current);
    const updatePreference = () => {
      if (preference.matches && player?.muted) setPlayback("static");
      else if (!preference.matches && figure.current)
        observer.observe(figure.current);
    };
    const pauseForAnother = (event: Event) => {
      if (
        event.target instanceof HTMLAudioElement &&
        event.target !== player &&
        !event.target.muted &&
        player &&
        !player.muted
      ) {
        request.current += 1;
        player.pause();
        player.muted = true;
        setSound(false);
        setBuffering(false);
        setPlayback("paused");
      }
    };
    const pauseWhenHidden = () => {
      if (document.hidden && player && !player.paused) {
        request.current += 1;
        player.pause();
        setBuffering(false);
        setPlayback("paused");
      }
    };
    document.addEventListener("play", pauseForAnother, true);
    document.addEventListener("visibilitychange", pauseWhenHidden);
    preference.addEventListener("change", updatePreference);
    return () => {
      request.current += 1;
      player?.pause();
      document.removeEventListener("play", pauseForAnother, true);
      document.removeEventListener("visibilitychange", pauseWhenHidden);
      observer.disconnect();
      preference.removeEventListener("change", updatePreference);
    };
  }, []);

  useEffect(() => {
    if (playback !== "running") return;
    // Audible playback follows media time, so buffering cannot outrun the words.
    const anchor = performance.now() - positionRef.current * 1000;
    let frame = 0;
    const tick = (now: number) => {
      const time = sound
        ? (audio.current?.currentTime ?? positionRef.current)
        : Math.min(timing.duration, (now - anchor) / 1000);
      positionRef.current = time;
      setPosition((current) =>
        Math.abs(current - time) >= 0.04 ? time : current,
      );
      if (!sound && time >= timing.duration) {
        setPlayback("complete");
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playback, sound, timing.duration, run]);

  const failAudio = () => {
    request.current += 1;
    audio.current?.pause();
    if (audio.current) audio.current.muted = true;
    setSound(false);
    setBuffering(false);
    setAudioError(true);
    setPlayback("paused");
  };
  const start = (audible: boolean, restart = false) => {
    const player = audio.current;
    const id = ++request.current;
    const time =
      restart || playback === "complete" || playback === "static"
        ? 0
        : positionRef.current;
    positionRef.current = time;
    setPosition(time);
    setRun((value) => value + 1);
    setPlayback("running");
    setAudioError(false);
    if (!player) return;
    player.muted = !audible;
    if (!audible) {
      player.pause();
      setBuffering(false);
      return;
    }
    // Both seeking and play can fail before a broken media resource has metadata.
    try {
      if (player.error) player.load();
      player.currentTime = time;
      setBuffering(true);
      void player.play().catch(() => {
        if (id === request.current) failAudio();
      });
    } catch {
      if (id === request.current) failAudio();
    }
  };
  const pause = () => {
    request.current += 1;
    if (sound && audio.current) positionRef.current = audio.current.currentTime;
    audio.current?.pause();
    setBuffering(false);
    setPlayback("paused");
  };
  const showAll =
    playback === "static" || playback === "complete" || reducedMotion;
  const turns = CONVERSATION_TRANSCRIPT.map(
    (turn): Turn =>
      variant === "playground" && turn.id === "river"
        ? { ...turn, speaker: "mara" }
        : turn,
  );
  const renderTurn = (turn: Turn, index: number) => {
    const cue = timing.turns[index]!;
    const speaking =
      playback === "running" && position >= cue.start && position < cue.end;
    return (
      <div
        className={styles.turn}
        data-speaker={turn.speaker}
        data-turn={turn.id}
        data-speaking={speaking}
        key={turn.id}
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
          {turn.text.split(" ").map((word, index, words) => (
            <span
              className={styles.word}
              data-visible={showAll || position >= cue.words[index]!}
              key={index}
            >
              {word}
              {index < words.length - 1 ? " " : ""}
            </span>
          ))}
        </p>
      </div>
    );
  };
  return (
    <figure
      ref={figure}
      className={[styles.replay, className].filter(Boolean).join(" ")}
      aria-label="Illustrative conversation with synthetic voices"
      data-playback={playback}
      data-ready={ready}
      data-sound={sound}
    >
      <div className={styles.controls}>
        <button
          type="button"
          className={styles.control}
          aria-label={sound ? "Mute example" : "Turn sound on"}
          title={sound ? "Mute example" : "Turn sound on"}
          onClick={() => {
            if (sound) {
              request.current += 1;
              if (audio.current) {
                positionRef.current = audio.current.currentTime;
                audio.current.muted = true;
                audio.current.pause();
              }
              setSound(false);
              setBuffering(false);
            } else {
              setSound(true);
              start(true);
            }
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
            <path d="m11 5-6 4H2v6h3l6 4Z" />
            {sound ? (
              <path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
            ) : (
              <path d="m16 9 6 6m0-6-6 6" />
            )}
          </svg>
        </button>
        <button
          type="button"
          className={styles.control}
          aria-label={playback === "running" ? "Pause example" : "Play example"}
          title={playback === "running" ? "Pause example" : "Play example"}
          onClick={() => (playback === "running" ? pause() : start(sound))}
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
            ) : (
              <path d="m9 5 10 7-10 7Z" />
            )}
          </svg>
        </button>
        <button
          type="button"
          className={styles.control}
          aria-label="Replay example"
          title="Replay example"
          onClick={() => start(sound, true)}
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
            <path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" />
          </svg>
        </button>
      </div>
      <audio
        ref={audio}
        src={`/audio/conversation-cafe-${variant}.mp3`}
        preload="auto"
        muted={!sound}
        onPlaying={() => setBuffering(false)}
        onWaiting={() => {
          if (sound) setBuffering(true);
        }}
        onEnded={() => {
          setBuffering(false);
          setPosition(timing.duration);
          positionRef.current = timing.duration;
          setPlayback("complete");
        }}
        onError={() => {
          if (sound) failAudio();
        }}
      />
      <div className={styles.stage}>
        {renderTurn(turns[0]!, 0)}
        <div className={styles.overlap}>
          <div className={styles.overlapTurns}>
            {turns.slice(1).map((turn, index) => renderTurn(turn, index + 1))}
          </div>
        </div>
      </div>
      {(audioError || buffering) && (
        <p className={styles.audioStatus} role="status">
          {audioError
            ? "Audio couldn’t play. Try sound again."
            : "Loading audio…"}
        </p>
      )}
    </figure>
  );
}
