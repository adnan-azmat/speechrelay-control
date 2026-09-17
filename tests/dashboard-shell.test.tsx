import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScopeSwitcher } from "@/app/dashboard/scope-switcher";

describe("dashboard scope switcher (#123)", () => {
  it("lists every choice and marks only the current one, not by colour alone", () => {
    const html = renderToStaticMarkup(
      <ScopeSwitcher
        label="Organization"
        currentId="b"
        choices={[
          { id: "a", name: "First", href: "/dashboard?org=a" },
          { id: "b", name: "Second", href: "/dashboard?org=b" },
        ]}
      />,
    );
    expect(html).toContain('<ul aria-labelledby="scope-organization"');
    expect(html.match(/<li>/g)).toHaveLength(2);
    expect(html.match(/aria-current/g)).toHaveLength(1);
    expect(html).toMatch(
      /<a aria-current="true"[^>]*href="\/dashboard\?org=b"><span aria-hidden="true">✓ <\/span>Second<\/a>/,
    );
  });
});
