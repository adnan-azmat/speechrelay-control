"use client";

import { useRef, useState } from "react";
import { erasePlaygroundHistory, singleFlight } from "../requests";

export function ErasurePanel() {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const run = useRef(singleFlight()).current;

  async function erase() {
    setConfirming(false);
    setFailure("");
    setNotice("Erasing playground history…");
    setPending(true);
    const status = await run("erasure", () => erasePlaygroundHistory());
    if (status === undefined) return;
    setPending(false);
    if (status === null) {
      setNotice("");
      setFailure("Could not erase playground history. Nothing was changed.");
      return;
    }
    setNotice(
      status === "complete"
        ? "Playground history erased."
        : "Playground history is hidden. Stored files are still being deleted; this finishes once no late upload can arrive, up to a day after your last playground key expires.",
    );
  }

  return (
    <section aria-labelledby="erasure-heading">
      <h2 id="erasure-heading">Erase playground history</h2>
      <p>
        Removes every playground session stored for your account: transcripts
        and audio. Sessions recorded with API keys belong to your
        organization&apos;s projects and are not affected.
      </p>
      <p role="status" aria-live="polite">
        {notice}
      </p>
      {failure ? <p role="alert">{failure}</p> : null}
      {confirming ? (
        <div role="group" aria-label="Confirm erasing playground history">
          <p>This cannot be undone.</p>
          <button type="button" onClick={() => void erase()}>
            Yes, erase playground history
          </button>{" "}
          <button type="button" onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(true)}
        >
          {pending ? "Erasing…" : "Erase playground history"}
        </button>
      )}
    </section>
  );
}
