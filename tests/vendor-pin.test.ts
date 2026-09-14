import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  symlinkSync,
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
  const result = spawnSync(
    process.execPath,
    [SCRIPT, ...args, "--repo", repo],
    {
      encoding: "utf8",
    },
  );
  if (result.error) throw result.error;
  return result;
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

  it.each([
    null,
    [],
    { supplier: { revision: null }, files: {} },
    { supplier: { repository: "", revision: null }, files: {} },
    {
      supplier: { repository: "speechrelay-www", revision: null },
      files: null,
    },
    { supplier: { repository: "speechrelay-www", revision: null }, files: [] },
    {
      supplier: { repository: "speechrelay-www", revision: null },
      files: {},
      variants: [],
    },
  ])("rejects malformed local pins without a stack trace: %j", (pin) => {
    const consumer = makeConsumer();
    write(consumer, "scripts/vendored.json", JSON.stringify(pin));
    const result = run(consumer, "check");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("scripts/vendored.json: invalid pin");
    expect(result.stderr).not.toContain("at main");
  });

  it.each([
    "../../outside.txt",
    "/outside.txt",
    "nested/file.css",
    "manifest.json",
  ])("rejects unsafe pin names before reading or writing: %s", (name) => {
    const consumer = makeConsumer();
    const pin = {
      supplier: { repository: "speechrelay-www", revision: null },
      files: { [name]: "0".repeat(64) },
    };
    write(consumer, "src/design/manifest.json", JSON.stringify(pin));
    for (const command of ["check", "rehash"]) {
      const result = run(consumer, command);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("invalid file name");
    }
  });

  it("rejects invalid hashes and ambiguous or unexplained variants", () => {
    for (const fields of [
      { files: { "doctor.mjs": "bad" } },
      { files: {}, variants: { "doctor.mjs": "" } },
      {
        files: { "doctor.mjs": "0".repeat(64) },
        variants: { "doctor.mjs": "local" },
      },
    ]) {
      const consumer = makeConsumer();
      write(
        consumer,
        "scripts/vendored.json",
        JSON.stringify({
          supplier: { repository: "speechrelay-www", revision: "0".repeat(40) },
          ...fields,
        }),
      );
      expect(run(consumer, "check").status).toBe(2);
    }
  });

  it("rejects a supplier missing its repository before changing either pin", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    write(
      supplier,
      "scripts/vendored.json",
      JSON.stringify({ supplier: { revision: null }, files: {} }),
    );
    git(supplier, "commit", "-q", "-am", "malformed scripts pin");
    const before = readFileSync(
      path.join(consumer, "src/design/manifest.json"),
      "utf8",
    );
    const result = run(consumer, "update", "--supplier", supplier);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("invalid pin");
    expect(
      readFileSync(path.join(consumer, "src/design/manifest.json"), "utf8"),
    ).toBe(before);
    expect(existsSync(path.join(consumer, "src/design/tokens.css"))).toBe(
      false,
    );
  });

  it("rejects unrehash-ed supplier bytes before copying design files", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    appendFileSync(
      path.join(supplier, "scripts/session-doctor.mjs"),
      "// not rehashed\n",
    );
    git(supplier, "commit", "-q", "-am", "stale hash");
    const result = run(consumer, "update", "--supplier", supplier);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("supplier bytes do not match");
    expect(existsSync(path.join(consumer, "src/design/tokens.css"))).toBe(
      false,
    );
  });

  it("rejects a different supplier identity", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    const file = path.join(supplier, "scripts/vendored.json");
    const pin = JSON.parse(readFileSync(file, "utf8"));
    pin.supplier.repository = "another-supplier";
    writeFileSync(file, JSON.stringify(pin));
    git(supplier, "commit", "-q", "-am", "other identity");
    const result = run(consumer, "update", "--supplier", supplier);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("supplier repository differs");
    expect(existsSync(path.join(consumer, "src/design/tokens.css"))).toBe(
      false,
    );
  });

  it("refuses file and directory symlinks without touching their targets", () => {
    const supplier = makeSupplier();
    for (const directory of [false, true]) {
      const consumer = makeConsumer();
      const outside = temp("sr-outside-");
      write(outside, "tokens.css", "untouched\n");
      if (directory) {
        rmSync(path.join(consumer, "src/design"), { recursive: true });
        write(outside, "manifest.json", supplierPin("0".repeat(40)));
        symlinkSync(outside, path.join(consumer, "src/design"));
      } else {
        symlinkSync(
          path.join(outside, "tokens.css"),
          path.join(consumer, "src/design/tokens.css"),
        );
      }
      const result = run(consumer, "update", "--supplier", supplier);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("expected a regular file");
      expect(readFileSync(path.join(outside, "tokens.css"), "utf8")).toBe(
        "untouched\n",
      );
    }
  });

  it("counts extra directories in exact membership and refuses to delete them", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    expect(run(consumer, "update", "--supplier", supplier).status).toBe(0);
    write(consumer, "src/design/extra/local.css", "keep\n");
    expect(run(consumer, "check").status).toBe(1);
    expect(run(consumer, "update", "--supplier", supplier).status).toBe(2);
    expect(
      readFileSync(path.join(consumer, "src/design/extra/local.css"), "utf8"),
    ).toBe("keep\n");
  });

  it("reports missing revisions and non-git suppliers as unknown", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    expect(run(consumer, "check", "--supplier", supplier).status).toBe(2);
    const result = run(consumer, "update", "--supplier", temp("sr-not-git-"));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("not a git checkout");
    expect(run(consumer, "update").status).toBe(2);
  });
  it("reports supplier additions even when every previously pinned file is unchanged", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    expect(run(consumer, "update", "--supplier", supplier).status).toBe(0);
    write(supplier, "src/design/added.css", "/* new */\n");
    expect(run(supplier, "rehash").status).toBe(0);
    git(supplier, "add", "src/design/added.css", "src/design/manifest.json");
    git(supplier, "commit", "-q", "-m", "new design file");
    const result = run(consumer, "check", "--supplier", supplier);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("different file set");
  });
  it("preserves unpinned local files during update", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    expect(run(consumer, "update", "--supplier", supplier).status).toBe(0);
    write(consumer, "src/design/local.css", "keep my work\n");
    const result = run(consumer, "update", "--supplier", supplier);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("refusing to delete");
    expect(
      readFileSync(path.join(consumer, "src/design/local.css"), "utf8"),
    ).toBe("keep my work\n");
  });
  it("refuses a supplier pin that omits a committed design file", () => {
    const supplier = makeSupplier();
    const consumer = makeConsumer();
    write(supplier, "src/design/manifest.json", supplierPin(null));
    git(supplier, "commit", "-q", "-am", "missing file membership");
    const result = run(consumer, "update", "--supplier", supplier);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("supplier file set does not match");
    expect(existsSync(path.join(consumer, "src/design/tokens.css"))).toBe(
      false,
    );
  });
});
