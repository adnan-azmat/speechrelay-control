"use client";

import Link from "next/link";
import { useEffect } from "react";
import chrome from "@/design/site-chrome.module.css";

// The control plane's root error boundary (#167): it says what happened and
// offers a retry, inside the site's own chrome rather than the framework's
// default screen. Server errors arrive with a generic message and a digest in
// production, so the copy stays about the page, not about the cause.
export default function Error({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <section aria-labelledby="error-heading">
      <h1 id="error-heading">This page could not be shown</h1>
      <p>
        The page stopped before it finished loading. Trying again often works.
        If it keeps happening, email contact@speechrelay.online.
      </p>
      <p className={chrome.actions}>
        <button className={chrome.button} type="button" onClick={() => retry()}>
          Try again
        </button>
        <Link className={chrome.buttonSecondary} href="/">
          Back to the home page
        </Link>
      </p>
    </section>
  );
}
