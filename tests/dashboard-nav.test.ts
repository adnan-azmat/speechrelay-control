import { describe, expect, it } from "vitest";
import { sectionCurrent } from "@/app/dashboard/dashboard-nav";

// #315: a recording's own page still shows which section it belongs to.
describe("dashboard sections", () => {
  it("marks the section itself and the pages inside it, never the overview by prefix", () => {
    expect(sectionCurrent("/dashboard/sessions", "/dashboard/sessions")).toBe(
      "page",
    );
    expect(
      sectionCurrent("/dashboard/sessions/abc", "/dashboard/sessions"),
    ).toBe("true");
    expect(sectionCurrent("/dashboard/sessions/abc", "/dashboard")).toBe(
      undefined,
    );
    expect(sectionCurrent("/dashboard/sessionsx", "/dashboard/sessions")).toBe(
      undefined,
    );
  });
});
