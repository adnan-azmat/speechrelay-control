import { describe, expect, it } from "vitest";
import { metadata as layout } from "@/app/layout";
import { SITE_TITLE } from "@/lib/page-title";
import { APP_DIR, appRoutes } from "./helpers/app-routes";

// Pages export their full title and the layout has no template, so the title a
// route renders is its page's metadata.title, or the layout's when it sets none.
async function renderedTitle(route: string): Promise<string> {
  const page = await import(`${APP_DIR}${route.slice(1)}/page.tsx`);
  return String(page.metadata?.title ?? layout.title);
}

describe("page titles (#128)", () => {
  it("gives every route its own title, with the page name first", async () => {
    expect(layout.title).toBe(SITE_TITLE);
    const titles = await Promise.all(appRoutes().map(renderedTitle));
    expect(titles.length).toBeGreaterThan(1);
    expect(new Set(titles).size, titles.join(" | ")).toBe(titles.length);
    for (const title of titles.filter((title) => title !== SITE_TITLE))
      expect(title).toMatch(new RegExp(`^\\S.* · ${SITE_TITLE}$`));
  }, 30_000); // importing the dashboard pages loads auth and the database client
});
