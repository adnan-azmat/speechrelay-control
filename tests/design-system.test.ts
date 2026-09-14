import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "@/design/manifest.json";
import scriptsPin from "../scripts/vendored.json";
import pkg from "../package.json";

const directory = join(process.cwd(), "src/design");
const files = readdirSync(directory)
  .filter((file) => file !== "manifest.json")
  .sort();

describe("vendored design system", () => {
  it("matches its manifest without untracked or missing files", () => {
    // This proves our copy is self-consistent, not that it still matches the
    // supplier; `node scripts/vendor-pin.mjs check --supplier <dir>` does that.
    expect(Object.keys(manifest.files).sort()).toEqual(files);
    for (const file of files) {
      const hash = createHash("sha256")
        .update(readFileSync(join(directory, file)))
        .digest("hex");
      expect(manifest.files[file as keyof typeof manifest.files], file).toBe(
        hash,
      );
    }
  });

  it("names speechrelay-www as supplier, with a pinned commit in every consumer", () => {
    for (const pin of [manifest, scriptsPin]) {
      expect(pin.supplier.repository).toBe("speechrelay-www");
      if (pkg.name === pin.supplier.repository) {
        expect(pin.supplier.revision).toBeNull();
      } else {
        expect(pin.supplier.revision).toMatch(/^[0-9a-f]{40}$/);
      }
    }
  });

  it("passes the offline pin check for the design system and shared scripts", () => {
    const result = spawnSync(
      process.execPath,
      [join(process.cwd(), "scripts", "vendor-pin.mjs"), "check"],
      { encoding: "utf8" },
    );
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});
