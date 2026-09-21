import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SITES } from "@/design/sites";

// The site nav resolves the route while prerendering; this test has no router,
// so it names the dashboard, the app's only landing document. The Dashboard
// link points at the origin root, which redirects here, so it is the current
// site but never the displayed page (#135).
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));

// The root layout reads the session so the header can carry the account on
// every route (#185), which makes it async and dependent on a request context.
// The session lookup is the one thing mocked; everything else is the real
// layout, because what is being checked here is the chrome it renders.
const user = vi.hoisted(() => ({
  current: null as { id: string; email: string; name: string | null } | null,
}));
vi.mock("@/lib/auth/session", () => ({
  getSessionUserFromCookies: async () => user.current,
}));

const { default: RootLayout } = await import("@/app/layout");

async function render() {
  return renderToStaticMarkup(
    await RootLayout({ children: <h1>Dashboard</h1> }),
  );
}

describe("site navigation", () => {
  it("wraps every page in the shared header with a skip target", async () => {
    user.current = null;
    const html = await render();
    const app = SITES.find((site) => site.id === "app");
    expect(html).toContain('aria-label="Site"');
    expect(html).toContain(`href="${app?.href}" aria-current="true"`);
    expect(html).toContain('href="#main"');
    expect(html.match(/<main /g) ?? []).toEqual(["<main "]);
    for (const site of SITES.filter((site) => !site.live))
      expect(html).not.toContain(site.href);
  });

  it("offers the sign-in route to a visitor it does not know", async () => {
    user.current = null;
    const html = await render();
    expect(html).toContain('href="/signin"');
    expect(html).not.toContain("Sign out");
  });

  it("names a signed-in visitor and signs them out with a post, never a link", async () => {
    user.current = { id: "u1", email: "ada@example.test", name: "Ada" };
    const html = await render();
    expect(html).toContain("Ada");
    expect(html).toContain('href="/dashboard"');
    // This origin holds the session cookie: a sign-out a cross-site request
    // could trigger by following a link is exactly what #132 is about.
    expect(html).toContain("<form");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Sign out<\/button>/);
    expect(html).not.toContain("ada@example.test");
  });
});
