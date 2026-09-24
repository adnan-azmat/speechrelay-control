export type SiteId = "www" | "play" | "docs" | "app" | "status";

export type Site = {
  id: SiteId;
  label: string;
  href: string;
  /** Whether this surface is deployed and resolves today. */
  live: boolean;
};

/** A surface's origin, for the sites that need to link into another one. */
export function siteHref(id: SiteId): string {
  const site = SITES.find((entry) => entry.id === id);
  if (!site) throw new Error(`no site ${id}`);
  return site.href;
}

export const SITES: readonly Site[] = [
  {
    id: "www",
    label: "Product",
    href: "https://www.speechrelay.online",
    live: true,
  },
  {
    id: "play",
    label: "Playground",
    href: "https://play.speechrelay.online",
    live: true,
  },
  {
    id: "docs",
    label: "Docs",
    href: "https://docs.speechrelay.online",
    live: true,
  },
  {
    id: "app",
    label: "Dashboard",
    href: "https://app.speechrelay.online",
    live: true,
  },
  // Status has no DNS record or Vercel project yet; flip this when it is deployed.
  {
    id: "status",
    label: "Status",
    href: "https://status.speechrelay.online",
    live: false,
  },
];

/** One entry in the product group the shared header and footer link (#179).
    `site` names the surface the destination is the root of, so the chrome can
    mark the reader's current one (#135). Pricing is a page of the marketing
    site rather than a root, so it carries no site. */
export type Destination = {
  label: string;
  href: string;
  site?: SiteId;
};

function destination(site: SiteId): Destination {
  const entry = SITES.find((candidate) => candidate.id === site);
  if (!entry) throw new Error(`no site ${site}`);
  return { label: entry.label, href: entry.href, site };
}

/** The product destinations, in reading order. The marketing home is not one
    of them: the lock-up beside the nav already links it, and a second "Product"
    link to the same place was noise (owner, 2026-09-24). Dashboard is not one
    either: it is access, and the account slot carries it (#179). Status stays
    out until it is deployed (#100). */
export const DESTINATIONS: readonly Destination[] = [
  { label: "Pricing", href: `${siteHref("www")}/pricing` },
  destination("play"),
  destination("docs"),
];

/** The published legal pages, on the canonical marketing host (#126). The
    footer takes its links as a prop; every consumer passes this list (#177). */
export const LEGAL_LINKS: readonly { href: string; label: string }[] = [
  { href: `${siteHref("www")}/privacy`, label: "Privacy Policy" },
  { href: `${siteHref("www")}/terms`, label: "Terms of Service" },
  { href: `${siteHref("www")}/dpa`, label: "Data Processing Addendum" },
];
