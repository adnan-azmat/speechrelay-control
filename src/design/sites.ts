export type SiteId = "www" | "play" | "docs" | "app" | "status";

export type Site = {
  id: SiteId;
  label: string;
  href: string;
  /** Whether this surface is deployed and resolves today. */
  live: boolean;
};

export const SITES: readonly Site[] = [
  {
    id: "www",
    label: "Product",
    href: "https://speechrelay.online",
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
