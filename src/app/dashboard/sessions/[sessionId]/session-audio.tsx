"use client";

import { useRef, useState } from "react";
import styles from "../../dashboard.module.css";

/**
 * The session's audio player. Its source answers with a 303 to a signed URL
 * that expires 60 seconds after it is issued (#105), and the browser keeps
 * requesting that redirected URL for every seek and resume: after a pause of
 * more than a minute, playback failed with a network error (seen live,
 * #267). On such an error the player asks for its source again, which signs
 * a fresh URL, and returns to the same position, playing if it was playing.
 * One retry per failure, so audio that is really gone ends in a message.
 */
export function SessionAudio({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const retrying = useRef(false);
  const lastPlay = useRef(0);
  const resuming = useRef(false);
  const [failed, setFailed] = useState(false);

  function recover() {
    const audio = ref.current;
    if (!audio) return;
    if (retrying.current) {
      setFailed(true);
      return;
    }
    retrying.current = true;
    const position = audio.currentTime;
    // A failed resume or seek pauses the element, so "was playing" is a play
    // request in the last few seconds, not the current state.
    const resume = !audio.paused || Date.now() - lastPlay.current < 5000;
    audio.addEventListener(
      "loadedmetadata",
      () => {
        audio.currentTime = position;
        if (resume) {
          resuming.current = true;
          void audio.play().catch(() => {});
        }
      },
      { once: true },
    );
    audio.src = `${src}&signed=${Date.now()}`;
    audio.load();
  }

  return (
    <>
      <audio
        ref={ref}
        className={styles.player}
        controls
        preload="none"
        src={src}
        aria-label="Session audio"
        onPlay={() => {
          lastPlay.current = Date.now();
          // The reader's own press earns a fresh retry; the player's own
          // resume does not, so a source that keeps failing cannot loop.
          if (resuming.current) resuming.current = false;
          else retrying.current = false;
        }}
        onPlaying={() => {
          retrying.current = false;
          setFailed(false);
        }}
        onError={recover}
      >
        Your browser cannot play this audio.{" "}
        <a href={src}>Download the audio</a> instead.
      </audio>
      {failed ? (
        <p role="alert">
          The audio could not be loaded. Reload the page to try again, or{" "}
          <a href={src}>download the audio</a>.
        </p>
      ) : null}
    </>
  );
}
