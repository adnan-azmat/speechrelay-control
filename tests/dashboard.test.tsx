import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KeyTable, type DashboardKey } from "@/app/dashboard/key-table";

describe("dashboard key table", () => {
  it("renders key metadata and never sensitive key material or external assets", () => {
    const keys: (DashboardKey & { salt: string; digest: string })[] = [
      {
        key_id: "active-key-id",
        project_id: "project-id",
        label: "Production",
        created_at: new Date("2026-08-28T10:00:00.000Z"),
        revoked_at: null,
        last_used_at: null,
        salt: "fixture-salt-must-not-render",
        digest: "fixture-digest-must-not-render",
      },
      {
        key_id: "revoked-key-id",
        project_id: "project-id",
        label: "Old key",
        created_at: new Date("2026-08-27T10:00:00.000Z"),
        revoked_at: new Date("2026-08-28T11:00:00.000Z"),
        last_used_at: null,
        salt: "another-salt-must-not-render",
        digest: "another-digest-must-not-render",
      },
    ];
    const markup = renderToStaticMarkup(<KeyTable keys={keys} />);

    expect(markup).toContain("Production");
    expect(markup).toContain("active-key-id");
    expect(markup).toContain("Active");
    expect(markup).toContain("Revoked");
    expect(markup).not.toContain("fixture-salt-must-not-render");
    expect(markup).not.toContain("fixture-digest-must-not-render");
    expect(markup).not.toContain("<script src=");
    expect(markup).not.toContain("<img");
    expect(markup).not.toMatch(/https?:\/\//);
  });
});
