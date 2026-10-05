import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { recordedEvent } from "@/design/site-analytics";
import { IDENTIFIER_ROUTES } from "@/lib/analytics";

const files = readdirSync("src", { recursive: true, encoding: "utf8" });

// The URL path of every page route with a dynamic segment, route groups
// removed, as Next serves it.
const dynamicPages = files
  .filter(
    (file) => file.startsWith(`app${sep}`) && file.endsWith(`${sep}page.tsx`),
  )
  .map((file) =>
    file
      .split(sep)
      .slice(1, -1)
      .filter((part) => !/^\(.*\)$/.test(part))
      .join("/"),
  )
  .filter((path) => path.includes("["))
  .map((path) => `/${path}`);

describe("visitor statistics", () => {
  // The privacy policy promises that page addresses with a session
  // identifier are shortened before they are recorded (#313).
  it("lists every dynamic page route for shortening", () => {
    expect(dynamicPages.length).toBeGreaterThan(0);
    expect([...IDENTIFIER_ROUTES].sort()).toEqual(dynamicPages.sort());
  });

  it("records a session page without its identifier or query", () => {
    const event = recordedEvent(
      {
        type: "pageview",
        url: "https://app.speechrelay.online/dashboard/sessions/0f8c2a7e-91d4-4e0b-a3c1-6f2b9d8e7a10?from=history#audio",
      },
      IDENTIFIER_ROUTES,
    );
    expect(event?.url).toBe(
      "https://app.speechrelay.online/dashboard/sessions/[sessionId]",
    );
  });

  // Page views only, from this origin: any analytics package, next/script,
  // or other module that adds a script is a new third party.
  it("adds a script at runtime only through the same-origin analytics module", () => {
    for (const file of files.filter((f) => /\.(ts|tsx|mjs|js)$/.test(f))) {
      const text = readFileSync(join("src", file), "utf8");
      // A package import, not one of this repository's own modules.
      expect(text, file).not.toMatch(/from\s+["'](?!@\/|\.)[^"']*analytic/);
      expect(text, file).not.toMatch(/next\/script/);
      if (file === join("design", "site-analytics.tsx")) continue;
      expect(text, file).not.toMatch(/createElement\(\s*["']script/);
    }
  });
});
