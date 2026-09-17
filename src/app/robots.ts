import type { MetadataRoute } from "next";

// The control plane is a private dashboard: nothing on this host is meant to
// be crawled, and it has no sitemap (#131).
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/" } };
}
