"use client";

import { usePathname } from "next/navigation";
import styles from "./site-chrome.module.css";
import { SITES, type SiteId } from "./sites";

/* The site nav is the one part of the chrome that depends on the route, and a
   layout cannot read the pathname, so it is the chrome's client component.
   Next resolves usePathname while prerendering every static route, so the
   marker is in the served HTML and the links themselves need no JavaScript
   (#121, #135).

   A site's link points at that site's root, so it is the displayed document
   only there: "page" on the index route, "true" anywhere else on the same
   site, and no marker on the other sites. Before #135 every page of a site
   claimed aria-current="page" for its own root, which told a screen reader
   that a link leaving the page was the current one. */
export function SiteNav({
  current,
  label,
}: {
  current: SiteId;
  label: string;
}) {
  return (
    <SiteNavList current={current} currentPath={usePathname()} label={label} />
  );
}

/* Presentational, so tests can render every route without a router context. */
export function SiteNavList({
  current,
  currentPath,
  label,
}: {
  current: SiteId;
  /** The route being displayed; null when no router context resolves it. */
  currentPath: string | null;
  label: string;
}) {
  return (
    <nav aria-label={label}>
      <ul className={styles.navList}>
        {SITES.filter((site) => site.live).map((site) => (
          <li key={site.id}>
            <a
              href={site.href}
              aria-current={
                site.id !== current
                  ? undefined
                  : currentPath === "/"
                    ? "page"
                    : "true"
              }
            >
              {site.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
