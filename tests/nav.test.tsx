import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DESTINATIONS, LEGAL_LINKS, SITES } from "@/design/sites";

// The site nav resolves the route while prerendering; this test has no router,
// so it names the dashboard, the app's only landing document. No destination
// is marked here: the dashboard is access, carried by the account slot rather
// than the product group (#179).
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

const footerAccess = (html: string) =>
  html.match(/<nav aria-label="Access">([\s\S]*?)<\/nav>/)?.[1] ?? "";

describe("site navigation", () => {
  it("wraps every page in the shared header with a skip target", async () => {
    user.current = null;
    const html = await render();
    expect(html).toContain('aria-label="Site"');
    expect(html).toContain('href="#main"');
    expect(html.match(/<main /g) ?? []).toEqual(["<main "]);
    for (const destination of DESTINATIONS)
      expect(html).toContain(destination.href);
    for (const site of SITES.filter((site) => !site.live))
      expect(html).not.toContain(site.href);
    // The dashboard is access, carried by the account slot on this origin,
    // not a product destination (#179).
    const app = SITES.find((site) => site.id === "app");
    expect(html).not.toContain(`href="${app?.href}"`);
  });

  it("links the legal pages from the footer (#177)", async () => {
    user.current = null;
    const html = await render();
    for (const link of LEGAL_LINKS) expect(html).toContain(link.href);
  });

  it("offers the sign-in route to a visitor it does not know", async () => {
    user.current = null;
    const html = await render();
    expect(html).toContain('href="/signin"');
    expect(html).not.toContain("Sign out");
    expect(footerAccess(html)).toContain('<a href="/signin">Sign in</a>');
  });

  it("offers the dashboard, not sign-in, in a signed-in visitor's footer (#185)", async () => {
    user.current = { id: "u1", email: "ada@example.test", name: "Ada" };
    const access = footerAccess(await render());
    expect(access).toContain('<a href="/dashboard">Dashboard</a>');
    expect(access).not.toContain("Sign in");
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
