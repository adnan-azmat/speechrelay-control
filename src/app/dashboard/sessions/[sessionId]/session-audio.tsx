"use client";

import { useRef, useState } from "react";
import { clockLabel } from "@/lib/transcript";
import styles from "../../dashboard.module.css";
import { DownloadLink } from "../../download-link";

const PLAYER_ID = "session-audio";

// HEAT4's word start times trail the audio: live (2026-09-30, #272) a turn's
// first word began 0.14 to 0.51 s before its stored start. Starting this much
// earlier plays the whole first word instead of clipping it.
const SEEK_LEAD_S = 0.3;

// The source's signed URL is valid for 60 seconds (#105); refresh a little
// before that so a request never races the expiry.
const LINK_LIFETIME_MS = 50_000;

/**
 * The session's audio player. Its source answers with a 303 to a signed URL
 * that expires 60 seconds after it is issued (#105), and the browser keeps
 * requesting that redirected URL for every seek and resume. Live (#267), a
 * seek after a 75-second pause hung for about 38 seconds and failed with a
 * network error. So before a play or seek that needs audio not yet buffered,
 * once the link is old, the player asks for its source again (signing a
 * fresh URL) and returns to the same position, playing if it was asked to.
 * An error takes the same path once; a second failure without progress ends
 * in a message, so audio that is really gone cannot loop.
 */
export function SessionAudio({
  src,
  returnTo,
}: {
  src: string;
  returnTo: string;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  const signedAt = useRef(0);
  const retried = useRef(false);
  // A play asked for while a fresh link loads (load() cancels it) is kept.
  const resigning = useRef(false);
  const playAsked = useRef(false);
  const [failed, setFailed] = useState(false);

  const buffered = (audio: HTMLAudioElement) => {
    for (let i = 0; i < audio.buffered.length; i++)
      if (
        audio.buffered.start(i) <= audio.currentTime &&
        audio.currentTime < audio.buffered.end(i) - 1
      )
        return true;
    return false;
  };

  function resign(audio: HTMLAudioElement, play: boolean) {
    const position = audio.currentTime;
    resigning.current = true;
    playAsked.current = play;
    audio.addEventListener(
      "loadedmetadata",
      () => {
        resigning.current = false;
        audio.currentTime = position;
        if (playAsked.current) void audio.play().catch(() => {});
      },
      { once: true },
    );
    audio.src = `${src}&signed=${Date.now()}`;
    audio.load();
  }

  // Before the browser reuses an expired link, not after it hangs on one.
  function beforeFetch(play: boolean) {
    const audio = ref.current;
    if (!audio) return;
    if (resigning.current) {
      playAsked.current ||= play;
      return;
    }
    // Before the first fetch there is no link yet: the browser signs one now.
    if (signedAt.current === 0 || buffered(audio)) return;
    if (Date.now() - signedAt.current > LINK_LIFETIME_MS) resign(audio, play);
  }

  return (
    <>
      <audio
        ref={ref}
        id={PLAYER_ID}
        className={styles.player}
        controls
        preload="none"
        src={src}
        aria-label="Session audio"
        // The link is signed when the source is fetched, just before its
        // metadata arrives. Not loadstart: with preload="none" that fires
        // before hydration, so React never saw it (live, #267).
        onLoadedMetadata={() => {
          signedAt.current = Date.now();
        }}
        onPlay={() => beforeFetch(true)}
        onSeeking={() => beforeFetch(!ref.current?.paused)}
        onPlaying={() => {
          retried.current = false;
          setFailed(false);
        }}
        onError={() => {
          const audio = ref.current;
          if (!audio) return;
          if (retried.current) {
            setFailed(true);
            return;
          }
          retried.current = true;
          resign(audio, true);
        }}
      >
        Your browser cannot play this audio.{" "}
        <a href={src}>Download the audio</a> instead.
      </audio>
      {failed ? (
        <p role="alert">
          The audio could not be loaded. Reload the page to try again, or{" "}
          <DownloadLink href={src} returnTo={returnTo} after=".">
            download the audio
          </DownloadLink>
        </p>
      ) : null}
    </>
  );
}

/**
 * A turn's time, as a control that plays the recording from there (#272). It
 * seeks the page's player itself rather than a copy of its logic: setting the
 * position and playing raise the player's own seeking and play events, which
 * re-sign an expired link at the new position before the browser fetches.
 */
export function PlayFrom({
  seconds,
  speaker,
}: {
  seconds: number;
  speaker: string;
}) {
  const time = clockLabel(seconds);
  return (
    <button
      type="button"
      aria-label={`Play from ${time}, ${speaker}`}
      onClick={() => {
        const audio = document.getElementById(PLAYER_ID);
        if (!(audio instanceof HTMLAudioElement)) return;
        audio.currentTime = Math.max(0, seconds - SEEK_LEAD_S);
        void audio.play().catch(() => {});
      }}
    >
      <span aria-hidden="true">▶ </span>
      {time}
    </button>
  );
}
