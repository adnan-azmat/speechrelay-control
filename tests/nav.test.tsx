import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import RootLayout from "@/app/layout";
import { SITES } from "@/design/sites";

describe("site navigation", () => {
  it("wraps every page in the shared header with a skip target", () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <h1>Dashboard</h1>
      </RootLayout>,
    );
    const app = SITES.find((site) => site.id === "app");
    expect(html).toContain('aria-label="Site"');
    expect(html).toContain(`href="${app?.href}" aria-current="page"`);
    expect(html).toContain('href="#main"');
    expect(html.match(/<main /g) ?? []).toEqual(["<main "]);
    for (const site of SITES.filter((site) => !site.live))
      expect(html).not.toContain(site.href);
  });
});
