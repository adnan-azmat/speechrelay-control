"use client";

import { useRef, useState, type ReactNode } from "react";
import { requestDownload, type DownloadOutcome } from "./requests";
import styles from "./dashboard.module.css";

type Failure = Extract<DownloadOutcome, { kind: "failed" }>["reason"];

/**
 * A download link that stays on the page when the download fails (#299). It
 * is still a real link, so without JavaScript it behaves as before. A press
 * asks first; while a request is out, another press is ignored, and the
 * failure, if any, is said beside the link with what to do next. Nothing is
 * announced on success: starting a download does not prove it finished.
 */
export function DownloadLink({
  href,
  returnTo,
  children,
  after,
  ...anchor
}: {
  href: string;
  // The page a renewed sign-in comes back to.
  returnTo: string;
  children: ReactNode;
  // Text that belongs to the link's own line, kept ahead of a failure message.
  after?: ReactNode;
  "aria-describedby"?: string;
}) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  async function start() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailure(null);
    const outcome = await requestDownload(href);
    busy.current = false;
    setPending(false);
    if (outcome.kind === "failed") {
      setFailure(outcome.reason);
      return;
    }
    const save = document.createElement("a");
    if (outcome.kind === "file") {
      save.href = URL.createObjectURL(outcome.blob);
      save.download = outcome.filename;
    } else {
      // The signed link answers with an attachment, so the browser saves it
      // and this page stays where it is.
      save.href = outcome.url;
      save.rel = "noreferrer";
    }
    document.body.append(save);
    save.click();
    save.remove();
    if (outcome.kind === "file") {
      const objectUrl = save.href;
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    }
  }

  const signIn = `/signin?${new URLSearchParams({ callbackUrl: returnTo })}`;
  return (
    <>
      <a
        {...anchor}
        href={href}
        aria-disabled={pending || undefined}
        onClick={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        {children}
      </a>
      {after}
      {failure ? (
        <span role="alert" className={styles.downloadFailure}>
          {failure === "authentication-required" ? (
            <>
              Your sign-in has ended, so nothing was downloaded.{" "}
              <a href={signIn}>Sign in again</a> to come back here.
            </>
          ) : failure === "gone" ? (
            "This recording is no longer available. It may have been deleted, or the time it was kept for has ended."
          ) : (
            "The download could not be prepared. Nothing was downloaded; try again."
          )}
        </span>
      ) : null}
    </>
  );
}
