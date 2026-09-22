import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NextStep } from "@/app/dashboard/next-step";

// #189: the overview's next step follows product state. The API is closed, so
// the waitlist line is live and the Quickstart waits until keys can be used.
describe("dashboard next step (#189)", () => {
  it("opens the playground for every account and points at the waitlist while the API is closed", () => {
    const html = renderToStaticMarkup(
      <NextStep
        playgroundOrigin="https://play.speechrelay.online"
        apiAccess={false}
      />,
    );
    expect(html).toContain("Open the playground");
    expect(html).toContain('href="https://play.speechrelay.online"');
    expect(html).toContain("Join the API waitlist");
    expect(html).toContain('href="https://www.speechrelay.online/waitlist"');
    expect(html).not.toContain("Quickstart");
  });

  it("offers the Quickstart, and no waitlist, once keys are usable", () => {
    const html = renderToStaticMarkup(
      <NextStep playgroundOrigin="https://play.speechrelay.online" apiAccess />,
    );
    expect(html).toContain("https://docs.speechrelay.online/quickstart");
    expect(html).toContain("API access is open");
    expect(html).not.toContain("waitlist");
  });

  it("omits the playground link when the deployment has no playground origin", () => {
    const html = renderToStaticMarkup(
      <NextStep playgroundOrigin={null} apiAccess={false} />,
    );
    expect(html).not.toContain("Open the playground");
    expect(html).toContain("Join the API waitlist");
  });
});
