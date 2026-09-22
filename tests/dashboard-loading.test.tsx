import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Loading from "@/app/dashboard/loading";

// The dashboard's loading shape (#167): the same regions as the page that
// replaces it, announced politely, and with no motion of its own.
describe("dashboard loading shape (#167)", () => {
  it("shows the page's regions while the queries resolve", () => {
    const html = renderToStaticMarkup(<Loading />);
    expect(html).toContain("<h1>Dashboard</h1>");
    expect(html).toContain("API keys");
    expect(html).toContain("Organization");
    expect(html).toContain("Project");
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading this project");
  });

  it("does not animate or claim a result", () => {
    const html = renderToStaticMarkup(<Loading />);
    expect(html).not.toMatch(/animation|transition/);
  });
});
