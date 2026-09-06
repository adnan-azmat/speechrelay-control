import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
const DOCTOR = path.join(REPO_ROOT, "scripts", "session-doctor.mjs");
const MANIFEST_PATH = path.join(REPO_ROOT, ".speechrelay", "manifest.json");
const SENTINEL = "SR-DOCTOR-SECRET-do-not-leak-9f3c7b21";

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "doctor-test",
  GIT_AUTHOR_EMAIL: "doctor@test.invalid",
  GIT_COMMITTER_NAME: "doctor-test",
  GIT_COMMITTER_EMAIL: "doctor@test.invalid",
};

const fixtureDirs: string[] = [];

afterAll(() => {
  for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true });
});

function gitIn(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_IDENTITY },
  });
}

interface Fixture {
  dir: string;
  sha: string;
}

function makeFixture(
  checks?: Record<string, string>,
  scripts?: Record<string, string>,
): Fixture {
  const dir = mkdtempSync(path.join(tmpdir(), "sr-doctor-"));
  fixtureDirs.push(dir);
  gitIn(dir, "init", "-b", "main");
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  mkdirSync(path.join(dir, ".speechrelay", "state"), { recursive: true });
  writeFileSync(
    path.join(dir, "scripts", "session-doctor.mjs"),
    readFileSync(DOCTOR),
  );
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Record<
    string,
    unknown
  >;
  const pkg = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  if (checks) manifest.checks = checks;
  if (scripts) pkg.scripts = scripts;
  writeFileSync(
    path.join(dir, ".speechrelay", "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  writeFileSync(
    path.join(dir, "package.json"),
    `${JSON.stringify(pkg, null, 2)}\n`,
  );
  writeFileSync(
    path.join(dir, ".speechrelay", "state", ".gitignore"),
    "*\n!.gitignore\n",
  );
  writeFileSync(path.join(dir, "README.md"), "# doctor fixture\n");
  gitIn(dir, "add", "README.md", "package.json", "scripts", ".speechrelay");
  gitIn(dir, "commit", "-m", "fixture");
  const sha = gitIn(dir, "rev-parse", "HEAD").trim();
  return { dir, sha };
}

function writeEvidence(
  dir: string,
  sha: string,
  checks?: Record<string, string>,
): void {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
    checks: Record<string, string>;
  };
  const allPass: Record<string, string> = {};
  for (const name of Object.keys(manifest.checks)) allPass[name] = "pass";
  const evidence = {
    schema: 1,
    sha,
    checks: checks ?? allPass,
    recorded_by: "doctor-test",
  };
  const evidenceDir = path.join(dir, ".speechrelay", "state", "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(
    path.join(evidenceDir, `${sha.slice(0, 12)}.json`),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
}

interface RunOptions {
  env?: Record<string, string>;
  pathOverride?: string;
}

function runDoctor(dir: string, args: string[], options: RunOptions = {}) {
  // Real HOME so corepack finds its pnpm cache; COREPACK_ENABLE_NETWORK=0
  // guarantees the run stays offline — a download attempt fails the probe.
  const env = {
    ...(options.env ?? {}),
    NODE_ENV: "test" as const,
    HOME: process.env.HOME ?? "/tmp",
    PATH: options.pathOverride ?? process.env.PATH ?? "",
    COREPACK_ENABLE_NETWORK: "0",
  };
  return spawnSync(process.execPath, [DOCTOR, "--repo", dir, ...args], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
}

describe("manifest contract", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
    schema: number;
    repo: { name: string; role: string };
    default_branch: string;
    toolchain: { node: string; package_manager: string };
    checks: Record<string, string>;
    central_queue: string;
    env: string[];
  };
  const pkg = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ) as {
    name: string;
    packageManager: string;
    scripts: Record<string, string>;
  };

  it("declares the strict fields", () => {
    expect(manifest.schema).toBe(1);
    expect(manifest.repo.name).toBe(pkg.name);
    expect(manifest.repo.role.length).toBeGreaterThan(0);
    expect(manifest.default_branch).toBe("main");
    expect(manifest.central_queue).toBe(
      "https://github.com/adnan-azmat/speechrelay/issues",
    );
    expect(manifest.env.length).toBeGreaterThanOrEqual(0);
    for (const name of manifest.env) expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
  });

  it("matches the toolchain the repo actually pins", () => {
    const nvmrc = readFileSync(path.join(REPO_ROOT, ".nvmrc"), "utf8").trim();
    expect(manifest.toolchain.node).toBe(nvmrc);
    expect(manifest.toolchain.package_manager).toBe(pkg.packageManager);
  });

  it("only references check commands that exist in package.json", () => {
    expect(Object.keys(manifest.checks).length).toBeGreaterThan(0);
    for (const command of Object.values(manifest.checks)) {
      const match = /^pnpm\s+(\S+)/.exec(command);
      expect(match, command).not.toBeNull();
      expect(pkg.scripts[match?.[1] ?? ""]).toBeDefined();
    }
  });
});

describe("session doctor", () => {
  it("verifies a clean fixture with check evidence at the current SHA", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, fixture.sha);
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).toBe(0);
    const report = JSON.parse(res.stdout) as {
      overall: string;
      sections: {
        repo: { sha: string; branch: string };
        branch: { status: string };
        tree: { status: string; dirty: boolean };
        manifest: { status: string; problems: string[] };
        tools: { status: string };
        evidence: { status: string };
      };
    };
    expect(report.overall).toBe("ok");
    expect(report.sections.repo.sha).toBe(fixture.sha);
    expect(report.sections.repo.branch).toBe("main");
    expect(report.sections.branch.status).toBe("ok");
    expect(report.sections.tree.dirty).toBe(false);
    expect(report.sections.manifest.status).toBe("ok");
    expect(report.sections.manifest.problems).toEqual([]);
    expect(report.sections.tools.status).toBe("ok");
    expect(report.sections.evidence.status).toBe("ok");
  });

  it("reports a dirty tree and is not a success", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, fixture.sha);
    writeFileSync(
      path.join(fixture.dir, "README.md"),
      "# doctor fixture\nmodified\n",
    );
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).not.toBe(0);
    const report = JSON.parse(res.stdout) as {
      overall: string;
      sections: { tree: { status: string; dirty: boolean } };
    };
    expect(report.sections.tree.status).toBe("fail");
    expect(report.sections.tree.dirty).toBe(true);
    expect(report.overall).not.toBe("ok");
  });

  it("reports the wrong branch and is not a success", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, fixture.sha);
    gitIn(fixture.dir, "switch", "-c", "not-main");
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).not.toBe(0);
    const report = JSON.parse(res.stdout) as {
      overall: string;
      sections: {
        branch: { status: string; current: string; expected: string };
      };
    };
    expect(report.sections.branch.status).toBe("fail");
    expect(report.sections.branch.current).toBe("not-main");
    expect(report.sections.branch.expected).toBe("main");
  });

  it("reports a missing tool as not-ok, never success", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, fixture.sha);
    const bin = mkdtempSync(path.join(tmpdir(), "sr-doctor-bin-"));
    fixtureDirs.push(bin);
    const gitPath = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    symlinkSync(gitPath, path.join(bin, "git"));
    symlinkSync(process.execPath, path.join(bin, "node"));
    const res = runDoctor(fixture.dir, ["--json"], { pathOverride: bin });
    expect(res.status).not.toBe(0);
    const report = JSON.parse(res.stdout) as {
      overall: string;
      sections: {
        tools: { status: string; tools: { pnpm: { present: boolean } } };
      };
    };
    expect(report.sections.tools.tools.pnpm.present).toBe(false);
    expect(report.sections.tools.status).not.toBe("ok");
    expect(report.overall).not.toBe("ok");
  });

  it("reports unverifiable worktree enumeration as unknown, never success", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, fixture.sha);
    const bin = mkdtempSync(path.join(tmpdir(), "sr-doctor-bin-"));
    fixtureDirs.push(bin);
    const gitPath = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    const pnpmPath = execFileSync("sh", ["-c", "command -v pnpm"], {
      encoding: "utf8",
    }).trim();
    const gitWrapper = path.join(bin, "git");
    writeFileSync(
      gitWrapper,
      `#!/bin/sh
if [ "$3" = "worktree" ] && [ "$4" = "list" ]; then
  exit 1
fi
exec "${gitPath}" "$@"
`,
    );
    chmodSync(gitWrapper, 0o755);
    symlinkSync(process.execPath, path.join(bin, "node"));
    symlinkSync(pnpmPath, path.join(bin, "pnpm"));

    const res = runDoctor(fixture.dir, ["--json"], { pathOverride: bin });
    expect(res.status).not.toBe(0);
    const report = JSON.parse(res.stdout) as {
      overall: string;
      sections: { worktrees: { status: string } };
    };
    expect(report.sections.worktrees.status).toBe("unknown");
    expect(report.overall).toBe("unknown");
  });

  it("works fully offline (black-hole proxy) and contains no network APIs", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, fixture.sha);
    const res = runDoctor(fixture.dir, ["--json"], {
      env: {
        HTTP_PROXY: "http://127.0.0.1:9",
        HTTPS_PROXY: "http://127.0.0.1:9",
        ALL_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "",
      },
    });
    expect(res.status).toBe(0);
    const source = readFileSync(DOCTOR, "utf8");
    for (const pattern of [
      /\bfetch\s*\(/,
      /\bhttps?\.request\b/,
      /\bnet\.connect\b/,
      /XMLHttpRequest/,
      /WebSocket/,
      /\baxios\b/,
      /\bdns\.(lookup|resolve)\b/,
    ]) {
      expect(source, `doctor source must stay offline: ${pattern}`).not.toMatch(
        pattern,
      );
    }
  });

  it("reports env presence but never leaks values", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, fixture.sha);
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      env: string[];
    };
    const env: Record<string, string> = {
      SR_DOCTOR_UNDECLARED_SECRET: SENTINEL,
    };
    for (const name of manifest.env) env[name] = SENTINEL;
    const res = runDoctor(fixture.dir, ["--json"], { env });
    const combined = `${res.stdout}\n${res.stderr}`;
    expect(combined).not.toContain(SENTINEL);
    const report = JSON.parse(res.stdout) as {
      sections: { env: { vars: Record<string, string> } };
    };
    expect(
      report.sections.env.vars.SR_DOCTOR_UNDECLARED_SECRET,
    ).toBeUndefined();
    for (const name of manifest.env)
      expect(report.sections.env.vars[name]).toBe("present");
  });

  it("reports stale evidence (other SHA) as stale, not success", () => {
    const fixture = makeFixture();
    writeEvidence(fixture.dir, "0".repeat(40));
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).not.toBe(0);
    const report = JSON.parse(res.stdout) as {
      overall: string;
      sections: { evidence: { status: string } };
    };
    expect(report.sections.evidence.status).toBe("stale");
    expect(report.overall).not.toBe("ok");
  });

  it("reports missing evidence as unknown, not success", () => {
    const fixture = makeFixture();
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).not.toBe(0);
    const report = JSON.parse(res.stdout) as {
      overall: string;
      sections: { evidence: { status: string } };
    };
    expect(report.sections.evidence.status).toBe("unknown");
    expect(report.overall).not.toBe("ok");
  });

  it("does not write evidence without --write-evidence", () => {
    const fixture = makeFixture({ ok: "pnpm ok" }, { ok: 'node -e ""' });
    const evidenceDir = path.join(
      fixture.dir,
      ".speechrelay",
      "state",
      "evidence",
    );
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).not.toBe(0);
    expect(existsSync(evidenceDir)).toBe(false);
  });

  it("writes a passing receipt that the reader accepts", () => {
    const fixture = makeFixture({ ok: "pnpm ok" }, { ok: 'node -e ""' });
    const res = runDoctor(fixture.dir, ["--write-evidence", "--json"]);
    expect(res.status).toBe(0);
    const receiptPath = path.join(
      fixture.dir,
      ".speechrelay",
      "state",
      "evidence",
      `${fixture.sha}.json`,
    );
    expect(JSON.parse(readFileSync(receiptPath, "utf8"))).toEqual({
      schema: 1,
      sha: fixture.sha,
      checks: { ok: "pass" },
    });
    const reread = runDoctor(fixture.dir, ["--json"]);
    expect(reread.status).toBe(0);
    expect(JSON.parse(reread.stdout).sections.evidence.status).toBe("ok");
  });

  it("refuses a dirty tree and writes no receipt", () => {
    const fixture = makeFixture({ ok: "pnpm ok" }, { ok: 'node -e ""' });
    writeFileSync(path.join(fixture.dir, "untracked.txt"), "dirty\n");
    const res = runDoctor(fixture.dir, ["--write-evidence", "--json"]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("tree is dirty");
    expect(
      existsSync(
        path.join(
          fixture.dir,
          ".speechrelay",
          "state",
          "evidence",
          `${fixture.sha}.json`,
        ),
      ),
    ).toBe(false);
  });

  it("records a failing check and exits non-zero", () => {
    const fixture = makeFixture(
      { bad: "pnpm bad" },
      { bad: 'node -e "process.exit(1)"' },
    );
    const res = runDoctor(fixture.dir, ["--write-evidence", "--json"]);
    expect(res.status).not.toBe(0);
    const receipt = JSON.parse(
      readFileSync(
        path.join(
          fixture.dir,
          ".speechrelay",
          "state",
          "evidence",
          `${fixture.sha}.json`,
        ),
        "utf8",
      ),
    );
    expect(receipt.checks).toEqual({ bad: "fail" });
  });

  it("records no command text, output, or environment value", () => {
    const fixture = makeFixture(
      { noisy: "pnpm noisy" },
      {
        noisy: `node -e "console.log('${SENTINEL}'); console.error('${SENTINEL}')"`,
      },
    );
    const res = runDoctor(fixture.dir, ["--write-evidence", "--json"], {
      env: { SR_DOCTOR_RECEIPT_TEST: SENTINEL },
    });
    expect(res.status).toBe(0);
    const receipt = JSON.parse(
      readFileSync(
        path.join(
          fixture.dir,
          ".speechrelay",
          "state",
          "evidence",
          `${fixture.sha}.json`,
        ),
        "utf8",
      ),
    );
    const serialized = JSON.stringify(receipt);
    expect(serialized).not.toContain(SENTINEL);
    expect(serialized).not.toContain("pnpm noisy");
    expect(Object.keys(receipt).sort()).toEqual(["checks", "schema", "sha"]);
  });

  it("reports a receipt for a previous commit as stale", () => {
    const fixture = makeFixture({ ok: "pnpm ok" }, { ok: 'node -e ""' });
    expect(runDoctor(fixture.dir, ["--write-evidence", "--json"]).status).toBe(
      0,
    );
    writeFileSync(path.join(fixture.dir, "README.md"), "# newer fixture\n");
    gitIn(fixture.dir, "add", "README.md");
    gitIn(fixture.dir, "commit", "-m", "newer fixture");
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).not.toBe(0);
    expect(JSON.parse(res.stdout).sections.evidence.status).toBe("stale");
  });

  it("reports a truncated receipt as unknown without throwing", () => {
    const fixture = makeFixture({ ok: "pnpm ok" }, { ok: 'node -e ""' });
    const evidenceDir = path.join(
      fixture.dir,
      ".speechrelay",
      "state",
      "evidence",
    );
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(
      path.join(evidenceDir, "truncated.json"),
      '{"schema": 1, "sha"',
    );
    const res = runDoctor(fixture.dir, ["--json"]);
    expect(res.status).not.toBe(0);
    expect(JSON.parse(res.stdout).sections.evidence.status).toBe("unknown");
  });
});
