import Link from "next/link";
import chrome from "@/design/site-chrome.module.css";

// A branded 404 in the control plane's chrome replaces Next's stock body
// (#167). It renders inside the root layout, so the site's header and footer
// are already around it.
export default function NotFound() {
  return (
    <section aria-labelledby="not-found-heading">
      <h1 id="not-found-heading">That page does not exist</h1>
      <p>
        The address you followed is not one of this site&apos;s pages. It may
        have been mistyped, or the page may have moved.
      </p>
      <p className={chrome.actions}>
        <Link className={chrome.button} href="/">
          Back to the home page
        </Link>
      </p>
    </section>
  );
}
