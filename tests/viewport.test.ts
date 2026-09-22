import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { viewport } from "@/app/layout";

// The browser colour contract (#193): the layout tells the browser which
// colour the page is, and the only authority for that colour is tokens.css.
// The control plane is ink mode, so this reads the ink block.

const tokens = readFileSync(
  join(process.cwd(), "src/design/tokens.css"),
  "utf8",
);

function tokenValue(selector: string, name: string): string {
  const start = tokens.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`no ${selector} block in tokens.css`);
  const body = tokens.slice(start, tokens.indexOf("\n}", start));
  const match = body.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`));
  if (!match) throw new Error(`tokens.css defines no ${name} in ${selector}`);
  return match[1]!;
}

describe("browser colour contract (#193)", () => {
  it("paints the browser chrome with the ink page's background", () => {
    expect(viewport.themeColor).toBe(
      tokenValue(':root[data-mode="ink"]', "--color-bg"),
    );
  });

  it("tells the platform the page is dark, whatever the system setting is", () => {
    expect(viewport.colorScheme).toBe("dark");
  });
});
