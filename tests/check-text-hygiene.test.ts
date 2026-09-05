import { execFileSync, spawnSync } from "node:child_process";
import {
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

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const SCRIPT = path.join(REPO_ROOT, "scripts", "check-text-hygiene.mjs");

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "hygiene-test",
  GIT_AUTHOR_EMAIL: "hygiene@test.invalid",
  GIT_COMMITTER_NAME: "hygiene-test",
  GIT_COMMITTER_EMAIL: "hygiene@test.invalid",
};

const scratchDirs: string[] = [];

afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

function makeScratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sr-hygiene-"));
  scratchDirs.push(dir);
  return dir;
}

function run(args: string[], cwd: string) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
  });
}

interface Excludes {
  dirSegments: string[];
  pathPrefixes: string[];
  files: string[];
  suffixes: string[];
  binaryExtensions: string[];
}

function getExcludes(): Excludes {
  const res = run(["--print-excludes"], REPO_ROOT);
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout) as Excludes;
}

function writeNested(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

function makeGitFixture(files: Record<string, string>): { dir: string } {
  const dir = makeScratch();
  execFileSync("git", ["init", "-b", "main"], {
    cwd: dir,
    env: { ...process.env, ...GIT_IDENTITY },
  });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), content);
  }
  execFileSync("git", ["add", "-A"], {
    cwd: dir,
    env: { ...process.env, ...GIT_IDENTITY },
  });
  execFileSync("git", ["commit", "-m", "fixture"], {
    cwd: dir,
    env: { ...process.env, ...GIT_IDENTITY },
  });
  return { dir };
}

describe("text hygiene gate", () => {
  it("passes a file with a final newline", () => {
    const dir = makeScratch();
    writeFileSync(path.join(dir, "good.txt"), "hello\n");
    const res = run(["--files", "good.txt"], dir);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("violations=0");
  });

  it("FAILS when the final newline is missing — and never rewrites the file", () => {
    const dir = makeScratch();
    const broken = "hello";
    writeFileSync(path.join(dir, "broken.txt"), broken);
    const res = run(["--files", "broken.txt"], dir);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("VIOLATION broken.txt");
    expect(res.stdout).toContain("missing final newline");
    expect(readFileSync(path.join(dir, "broken.txt"), "utf8")).toBe(broken);
  });

  it("passes an empty file", () => {
    const dir = makeScratch();
    writeFileSync(path.join(dir, "empty.txt"), "");
    const res = run(["--files", "empty.txt"], dir);
    expect(res.status).toBe(0);
  });

  it("skips binary content (NUL byte) even without a final newline", () => {
    const dir = makeScratch();
    writeFileSync(path.join(dir, "blob.bin"), Buffer.from([0x68, 0x00, 0x69]));
    const res = run(["--files", "blob.bin"], dir);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("binary=1");
  });

  it("respects every configured exclusion", () => {
    const excludes = getExcludes();
    const dir = makeScratch();
    const targets: string[] = [];
    for (const segment of excludes.dirSegments) {
      const rel = `${segment}/probe.txt`;
      writeNested(dir, rel, "no newline at eof");
      targets.push(rel);
    }
    for (const prefix of excludes.pathPrefixes) {
      const rel = `${prefix}probe.txt`;
      writeNested(dir, rel, "no newline at eof");
      targets.push(rel);
    }
    for (const file of excludes.files) {
      writeNested(dir, file, "no newline at eof");
      targets.push(file);
    }
    for (const suffix of excludes.suffixes) {
      const rel = `probe${suffix}`;
      writeNested(dir, rel, "no newline at eof");
      targets.push(rel);
    }
    for (const ext of excludes.binaryExtensions) {
      const rel = `probe${ext}`;
      writeNested(dir, rel, "no newline at eof");
      targets.push(rel);
    }
    expect(targets.length).toBeGreaterThan(0);
    const res = run(["--files", ...targets], dir);
    expect(res.stdout).toContain("violations=0");
    expect(res.status).toBe(0);
  });

  it("in changed-file mode flags only the changed file", () => {
    const fixture = makeGitFixture({
      "a.txt": "a\n",
      "b.txt": "b without newline",
    });
    writeFileSync(path.join(fixture.dir, "a.txt"), "a lost its newline");
    const res = run(["--base", "HEAD"], fixture.dir);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("VIOLATION a.txt");
    expect(res.stdout).not.toContain("b.txt");
  });

  it("in --all mode catches a committed file without a final newline", () => {
    const fixture = makeGitFixture({ "bad.txt": "committed without newline" });
    const res = run(["--all"], fixture.dir);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("VIOLATION bad.txt");
  });

  it("in --all mode passes a fully clean tree", () => {
    const fixture = makeGitFixture({ "good.txt": "committed with newline\n" });
    const res = run(["--all"], fixture.dir);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("violations=0");
  });

  it("exits 2 (unknown) on an unresolvable base — never silent success", () => {
    const fixture = makeGitFixture({ "a.txt": "a\n" });
    const res = run(["--base", "no-such-ref-exists"], fixture.dir);
    expect(res.status).toBe(2);
  });

  it("exits 2 (unknown) when a listed file does not exist", () => {
    const dir = makeScratch();
    const res = run(["--files", "absent.txt"], dir);
    expect(res.status).toBe(2);
  });
});
