import { describe, expect, it } from "vitest";
import { metadata } from "@/app/layout";
import robots from "@/app/robots";

// The dashboard is linked from every public site's header, so losing either
// mechanism lets search engines index a private surface (#131).
describe("search indexing", () => {
  it("marks every route noindex, nofollow from the root layout", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("disallows the whole host in robots.txt and names no sitemap", () => {
    expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
  });
});
