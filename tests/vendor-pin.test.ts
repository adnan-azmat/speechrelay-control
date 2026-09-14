import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "scripts",
  "vendor-pin.mjs",
);
const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "vendor-pin-test",
  GIT_AUTHOR_EMAIL: "vendor-pin@test.invalid",
  GIT_COMMITTER_NAME: "vendor-pin-test",
  GIT_COMMITTER_EMAIL: "vendor-pin@test.invalid",
};
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_IDENTITY },
  }).trim();
}

function run(repo: string, ...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args, "--repo", repo], {
    encoding: "utf8",
  });
}

function write(root: string, file: string, text: string) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function supplierPin(revision: string | null) {
  return JSON.stringify({
    supplier: { repository: "speechrelay-www", revision },
    files: {},
  });
}

// A committed supplier with two design files and two shared scripts, pinned
// by its own `rehash`.
function makeSupplier(): string {
  const dir = temp("sr-supplier-");
  git(dir, "init", "-b", "main");
  write(dir, "src/design/tokens.css", ":root { --ink: black; }\n");
  write(dir, "src/design/README.md", "supplier readme\n");
  write(dir, "src/design/manifest.json", supplierPin(null));
  write(dir, "scripts/session-doctor.mjs", "// doctor\n");
  write(dir, "scripts/check-text-hygiene.mjs", "// hygiene\n");
  write(
    dir,
    "scripts/vendored.json",
    JSON.stringify({
      supplier: { repository: "speechrelay-www", revision: null },
      files: { "check-text-hygiene.mjs": "", "session-doctor.mjs": "" },
    }),
  );
  expect(run(dir, "rehash").status).toBe(0);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "supplier");
  return dir;
}

// A consumer that has never been updated, optionally with a local variant.
function makeConsumer(variant?: string): string {
  const dir = temp("sr-consumer-");
  write(dir, "src/design/manifest.json", supplierPin("0".repeat(40)));
  const scripts: Record<string, unknown> = {
    supplier: { repository: "speechrelay-www", revision: "0".repeat(40) },
    files: {},
  };
  if (variant) {
    write(dir, `scripts/${variant}`, "// local variant\n");
    scripts.variants = { [variant]: "deliberate local exclusions" };
  }
  write(dir, "scripts/vendored.json", JSON.stringify(scripts));
  return dir;
}

describe("vendor-pin", () => {
  it("copies committed supplier files, pins the commit, and then checks clean", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    const updated = run(consumer, "update", "--supplier", supplier);
    expect(updated.stderr).toBe("");
    expect(updated.status).toBe(0);
    const head = git(supplier, "rev-parse", "HEAD");
    const pin = JSON.parse(
      readFileSync(path.join(consumer, "src/design/manifest.json"), "utf8"),
    );
    expect(pin.supplier.revision).toBe(head);
    expect(Object.keys(pin.files).sort()).toEqual(["README.md", "tokens.css"]);
    expect(
      readFileSync(path.join(consumer, "src/design/tokens.css"), "utf8"),
    ).toBe(":root { --ink: black; }\n");
    expect(run(consumer, "check", "--supplier", supplier).status).toBe(0);
  });

  it("fails on a tampered file and names the path and the pinned revision", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    expect(run(consumer, "update", "--supplier", supplier).status).toBe(0);
    appendFileSync(path.join(consumer, "scripts/session-doctor.mjs"), "// x\n");
    const offline = run(consumer, "check");
    expect(offline.status).toBe(1);
    expect(offline.stderr).toContain("scripts/session-doctor.mjs");

    // Tamper the file and its hash together: only the supplier comparison
    // can see that.
    const pinPath = path.join(consumer, "scripts/vendored.json");
    const pin = JSON.parse(readFileSync(pinPath, "utf8"));
    pin.files["session-doctor.mjs"] = createHash("sha256")
      .update(readFileSync(path.join(consumer, "scripts/session-doctor.mjs")))
      .digest("hex");
    writeFileSync(pinPath, JSON.stringify(pin));
    expect(run(consumer, "check").status).toBe(0);
    const compared = run(consumer, "check", "--supplier", supplier);
    expect(compared.status).toBe(1);
    expect(compared.stderr).toContain(
      `scripts/session-doctor.mjs: differs from speechrelay-www@${git(supplier, "rev-parse", "HEAD")}`,
    );
  });

  it("fails on a missing or an extra design file", () => {
    const supplier = makeSupplier();
    const missing = makeConsumer();
    expect(run(missing, "update", "--supplier", supplier).status).toBe(0);
    rmSync(path.join(missing, "src/design/tokens.css"));
    const missingResult = run(missing, "check");
    expect(missingResult.status).toBe(1);
    expect(missingResult.stderr).toContain(
      "src/design/tokens.css: pinned but missing",
    );

    const extra = makeConsumer();
    expect(run(extra, "update", "--supplier", supplier).status).toBe(0);
    write(extra, "src/design/local.css", "/* not from the supplier */\n");
    const extraResult = run(extra, "check");
    expect(extraResult.status).toBe(1);
    expect(extraResult.stderr).toContain(
      "src/design/local.css: present but not pinned",
    );
  });

  it("fails when the supplier's file set changed but the pin did not", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    expect(run(consumer, "update", "--supplier", supplier).status).toBe(0);
    const pinPath = path.join(consumer, "src/design/manifest.json");
    const pin = JSON.parse(readFileSync(pinPath, "utf8"));
    delete pin.files["README.md"];
    rmSync(path.join(consumer, "src/design/README.md"));
    writeFileSync(pinPath, JSON.stringify(pin));
    expect(run(consumer, "check").status).toBe(0);
    const compared = run(consumer, "check", "--supplier", supplier);
    expect(compared.status).toBe(1);
    expect(compared.stderr).toContain("src/design: file set differs");
  });

  it("refuses a dirty supplier and a consumer passed off as the supplier", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    appendFileSync(path.join(supplier, "src/design/tokens.css"), "/* wip */\n");
    const dirty = run(consumer, "update", "--supplier", supplier);
    expect(dirty.status).toBe(2);
    expect(dirty.stderr).toContain("dirty");

    const clean = makeSupplier();
    expect(run(consumer, "update", "--supplier", clean).status).toBe(0);
    git(consumer, "init", "-b", "main");
    git(consumer, "add", ".");
    git(consumer, "commit", "-q", "-m", "consumer");
    const other = makeConsumer();
    const wrong = run(other, "update", "--supplier", consumer);
    expect(wrong.status).toBe(2);
    expect(wrong.stderr).toContain("not a supplier pin");
  });

  it("keeps a declared variant and reports newer supplier commits as a note", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer("check-text-hygiene.mjs");
    expect(run(consumer, "update", "--supplier", supplier).status).toBe(0);
    expect(
      readFileSync(
        path.join(consumer, "scripts/check-text-hygiene.mjs"),
        "utf8",
      ),
    ).toBe("// local variant\n");
    expect(run(consumer, "check", "--supplier", supplier).status).toBe(0);

    appendFileSync(
      path.join(supplier, "scripts/session-doctor.mjs"),
      "// v2\n",
    );
    expect(run(supplier, "rehash").status).toBe(0);
    git(supplier, "commit", "-q", "-am", "newer doctor");
    const behind = run(consumer, "check", "--supplier", supplier);
    expect(behind.status).toBe(0);
    expect(behind.stdout).toContain("newer versions of session-doctor.mjs");
  });
});
