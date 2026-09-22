import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DashboardError from "@/app/dashboard/error";
import RouteError from "@/app/error";
import NotFound from "@/app/not-found";

// The route-level not-found and error pages (#167), including the dashboard's
// own boundary. All three render inside the site's chrome, so they carry only
// the page's own content; these tests pin the copy and the way out.
describe("branded route states (#167)", () => {
  it("replaces the framework's stock not-found body", () => {
    const html = renderToStaticMarkup(<NotFound />);
    expect(html).toContain("That page does not exist");
    expect(html).toContain('href="/"');
    expect(html).not.toContain("This page could not be found");
  });

  it("explains a failure and offers a retry plus a way home", () => {
    const html = renderToStaticMarkup(
      <RouteError error={new globalThis.Error("boom")} retry={() => {}} />,
    );
    expect(html).toContain("This page could not be shown");
    expect(html).toContain(">Try again</button>");
    expect(html).toContain('href="/"');
  });

  it("scopes a second boundary to the dashboard, with a way to reload it", () => {
    const html = renderToStaticMarkup(
      <DashboardError error={new globalThis.Error("boom")} retry={() => {}} />,
    );
    expect(html).toContain("Your dashboard could not be shown");
    expect(html).toContain(">Try again</button>");
    expect(html).toContain('href="/dashboard"');
  });
});
