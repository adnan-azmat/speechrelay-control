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
