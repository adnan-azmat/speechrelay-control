import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "@/design/manifest.json";

const directory = join(process.cwd(), "src/design");
const files = readdirSync(directory)
  .filter((file) => file !== "manifest.json")
  .sort();

describe("vendored design system", () => {
  it("matches its manifest without untracked or missing files", () => {
    expect(Object.keys(manifest.files).sort()).toEqual(files);
    for (const file of files) {
      const hash = createHash("sha256")
        .update(readFileSync(join(directory, file)))
        .digest("hex");
      expect(manifest.files[file as keyof typeof manifest.files]).toBe(hash);
    }
  });
});
