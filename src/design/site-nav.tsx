"use client";

import { usePathname } from "next/navigation";
import styles from "./site-chrome.module.css";
import { DESTINATIONS, siteHref, type Destination, type SiteId } from "./sites";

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
        {DESTINATIONS.map((destination) => (
          <li key={destination.href}>
            <a
              href={destination.href}
              aria-current={marker(destination, current, currentPath)}
            >
              {destination.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/* A destination can be the current page in two different senses, and #179
   added the second. A surface root (Product, Playground, Docs) is the current
   page on its index route and the current item of the set on any other route
   of the same site (#135). Pricing is a page of the marketing site rather than
   a surface root, so it is the current page only when it is exactly the route
   being displayed, and never claims to be part of the current site. */
function marker(
  destination: Destination,
  current: SiteId,
  currentPath: string | null,
): "page" | "true" | undefined {
  if (destination.site === current) {
    return currentPath === "/" ? "page" : "true";
  }
  if (destination.site) return undefined;
  return currentPath !== null &&
    destination.href === `${siteHref(current)}${currentPath}`
    ? "page"
    : undefined;
}
