#!/usr/bin/env node
// session-doctor.mjs — deterministic, read-only session doctor.
//
// Reports, for the repo it is run in: the checked-out SHA, branch, tree
// cleanliness, worktrees, tool availability and versions, manifest validity,
// environment-variable PRESENCE (never values), and check evidence tied to
// the current SHA.
//
// Load-bearing property: anything this script cannot verify is reported as
// "unknown" or "stale" — never "ok". A clean bill of health is only possible
// when every section was actually verified.
//
// The script is read-only by default. --write-evidence is the single opt-in
// exception: it writes only a gitignored receipt for a clean tree. It never
// touches the network. Exit codes: 0 = verified ok, 1 = not ok, 2 = usage.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

const TOOL_TIMEOUT_MS = 20000;
const CHECK_TIMEOUT_MS = 900000;
const CENTRAL_QUEUE = "https://github.com/adnan-azmat/speechrelay/issues";
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const GATING_SECTIONS = [
  "repo",
  "branch",
  "tree",
  "worktrees",
  "manifest",
  "tools",
  "evidence",
];

function git(repoDir, args) {
  const res = spawnSync("git", ["-C", repoDir, ...args], {
    encoding: "utf8",
    timeout: TOOL_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) return null;
  return res.stdout;
}

function probeTool(name, args = ["--version"]) {
  const res = spawnSync(name, args, {
    encoding: "utf8",
    timeout: TOOL_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) return null;
  const firstLine = (res.stdout || "").trim().split("\n")[0];
  return firstLine ? firstLine.trim() : null;
}

function parseWorktrees(raw) {
  const worktrees = [];
  let current = null;
  for (const line of raw.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) worktrees.push(current);
      current = {
        path: line.slice("worktree ".length),
        branch: null,
        detached: false,
      };
    } else if (current && line.startsWith("branch ")) {
      current.branch = line
        .slice("branch ".length)
        .replace(/^refs\/heads\//, "");
    } else if (current && line === "detached") {
      current.detached = true;
    }
  }
  if (current) worktrees.push(current);
  return worktrees;
}

function loadManifest(root, problems) {
  const manifestPath = path.join(root, ".speechrelay", "manifest.json");
  if (!existsSync(manifestPath)) {
    problems.push("manifest missing at .speechrelay/manifest.json");
    return null;
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    problems.push("manifest is not valid JSON");
    return null;
  }
  if (!manifest || typeof manifest !== "object") {
    problems.push("manifest is not a JSON object");
    return null;
  }
  if (manifest.schema !== 1)
    problems.push(
      `unsupported manifest.schema: ${JSON.stringify(manifest.schema)}`,
    );
  if (
    !manifest.repo ||
    typeof manifest.repo.name !== "string" ||
    manifest.repo.name.length === 0
  ) {
    problems.push("manifest.repo.name missing");
  }
  if (
    !manifest.repo ||
    typeof manifest.repo.role !== "string" ||
    manifest.repo.role.length === 0
  ) {
    problems.push("manifest.repo.role missing");
  }
  if (manifest.default_branch !== "main") {
    problems.push(
      `manifest.default_branch must be "main", got: ${JSON.stringify(manifest.default_branch)}`,
    );
  }
  if (
    !manifest.toolchain ||
    typeof manifest.toolchain.node !== "string" ||
    manifest.toolchain.node.length === 0
  ) {
    problems.push("manifest.toolchain.node missing");
  }
  if (
    !manifest.toolchain ||
    typeof manifest.toolchain.package_manager !== "string" ||
    !/^pnpm@\d+\.\d+\.\d+$/.test(manifest.toolchain.package_manager)
  ) {
    problems.push(
      'manifest.toolchain.package_manager must look like "pnpm@X.Y.Z"',
    );
  }
  if (
    !manifest.checks ||
    typeof manifest.checks !== "object" ||
    Object.keys(manifest.checks).length === 0
  ) {
    problems.push("manifest.checks missing or empty");
  } else {
    for (const [name, command] of Object.entries(manifest.checks)) {
      if (typeof command !== "string" || command.length === 0) {
        problems.push(`manifest.checks.${name} is not a command string`);
      }
    }
  }
  if (manifest.central_queue !== CENTRAL_QUEUE) {
    problems.push(`manifest.central_queue must be exactly ${CENTRAL_QUEUE}`);
  }
  if (!Array.isArray(manifest.env)) {
    problems.push(
      "manifest.env must be an array of environment-variable names",
    );
  } else {
    const seen = new Set();
    for (const name of manifest.env) {
      if (typeof name !== "string" || !ENV_NAME_PATTERN.test(name)) {
        problems.push(
          `manifest.env entry is not a valid name: ${JSON.stringify(name)}`,
        );
      } else if (seen.has(name)) {
        problems.push(`manifest.env entry duplicated: ${name}`);
      } else {
        seen.add(name);
      }
    }
  }
  let pkg = null;
  try {
    pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  } catch {
    problems.push("package.json missing or unreadable");
  }
  if (
    pkg &&
    manifest.repo &&
    typeof manifest.repo.name === "string" &&
    pkg.name !== manifest.repo.name
  ) {
    problems.push(
      `manifest.repo.name "${manifest.repo.name}" does not match package.json name "${pkg.name}"`,
    );
  }
  if (pkg && manifest.checks && typeof manifest.checks === "object") {
    for (const [name, command] of Object.entries(manifest.checks)) {
      if (typeof command !== "string") continue;
      const match = /^pnpm\s+(\S+)/.exec(command);
      if (!match) {
        problems.push(
          `manifest.checks.${name} must be a "pnpm <script>" command`,
        );
      } else if (!pkg.scripts || typeof pkg.scripts[match[1]] !== "string") {
        problems.push(
          `manifest.checks.${name} references package.json script "${match[1]}", which does not exist`,
        );
      }
    }
  }
  return manifest;
}

function collectEvidence(root, sha, manifest) {
  const evidenceDir = path.join(root, ".speechrelay", "state", "evidence");
  const result = {
    status: "unknown",
    detail: "no check-evidence files under .speechrelay/state/evidence/",
    files: [],
    matched: null,
  };
  if (!existsSync(evidenceDir)) return result;
  const files = readdirSync(evidenceDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  result.files = files;
  if (files.length === 0) return result;
  const parsed = [];
  let invalid = 0;
  for (const file of files) {
    try {
      const value = JSON.parse(
        readFileSync(path.join(evidenceDir, file), "utf8"),
      );
      if (
        value &&
        typeof value === "object" &&
        value.schema === 1 &&
        typeof value.sha === "string" &&
        value.checks &&
        typeof value.checks === "object"
      ) {
        parsed.push(value);
      } else {
        invalid += 1;
      }
    } catch {
      invalid += 1;
    }
  }
  if (parsed.length === 0) {
    result.status = "unknown";
    result.detail = `${files.length} evidence file(s) present, none parseable (schema 1 with sha and checks)`;
    return result;
  }
  const matched = parsed.find((ev) => ev.sha === sha) ?? null;
  if (!matched) {
    result.status = "stale";
    result.detail = `${parsed.length} evidence file(s) for other SHAs, none for ${sha ?? "<no SHA>"}`;
    return result;
  }
  result.matched = matched;
  if (!manifest || !manifest.checks || typeof manifest.checks !== "object") {
    result.status = "unknown";
    result.detail = `evidence exists for ${sha} but the manifest is invalid, so required checks cannot be determined`;
    return result;
  }
  const required = Object.keys(manifest.checks).sort();
  const notPassed = required.filter((name) => matched.checks[name] !== "pass");
  if (notPassed.length > 0) {
    result.status = "stale";
    result.detail = `evidence for ${sha} does not pass required checks: ${notPassed.join(", ")}`;
    return result;
  }
  result.status = "ok";
  result.detail = `all ${required.length} required checks pass at ${sha}`;
  return result;
}

function writeEvidence(root) {
  const isRepo =
    git(root, ["rev-parse", "--is-inside-work-tree"])?.trim() === "true";
  const sha = isRepo
    ? (git(root, ["rev-parse", "HEAD"]) ?? "").trim() || null
    : null;
  if (!sha) {
    process.stderr.write("cannot write check evidence: no checked-out SHA\n");
    return null;
  }
  const porcelain = git(root, ["status", "--porcelain"]);
  if (porcelain === null || porcelain.trim() !== "") {
    process.stderr.write(
      "cannot write check evidence: tree is dirty or unverifiable\n",
    );
    return null;
  }
  const problems = [];
  const manifest = loadManifest(root, problems);
  if (!manifest || problems.length > 0) {
    process.stderr.write("cannot write check evidence: manifest is invalid\n");
    return null;
  }

  const checks = {};
  for (const [name, command] of Object.entries(manifest.checks)) {
    const res = spawnSync(command, {
      cwd: root,
      encoding: "utf8",
      shell: true,
      timeout: CHECK_TIMEOUT_MS,
    });
    checks[name] =
      res.error || res.status === null
        ? "unknown"
        : res.status === 0
          ? "pass"
          : "fail";
  }
  const evidenceDir = path.join(root, ".speechrelay", "state", "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  const receipt = { schema: 1, sha, checks };
  const target = path.join(evidenceDir, `${sha}.json`);
  const temporary = path.join(
    evidenceDir,
    `.${sha}.${process.pid}.${Date.now()}.tmp`,
  );
  writeFileSync(temporary, `${JSON.stringify(receipt, null, 2)}\n`);
  renameSync(temporary, target);
  return Object.values(checks).every((status) => status === "pass") ? 0 : 1;
}

export function runDoctor(repoDir) {
  const root = path.resolve(repoDir);
  const sections = {};

  const isRepo =
    git(root, ["rev-parse", "--is-inside-work-tree"])?.trim() === "true";
  const sha = isRepo
    ? (git(root, ["rev-parse", "HEAD"]) ?? "").trim() || null
    : null;
  const symbolicRef = isRepo
    ? git(root, ["symbolic-ref", "--quiet", "HEAD"])
    : null;
  const branch = symbolicRef
    ? symbolicRef.trim().replace(/^refs\/heads\//, "")
    : null;
  sections.repo = {
    status: isRepo && sha ? "ok" : "fail",
    root,
    sha,
    branch,
    detached: isRepo && sha !== null && branch === null,
  };

  const manifestProblems = [];
  const manifest = loadManifest(root, manifestProblems);
  sections.manifest = {
    status: manifest && manifestProblems.length === 0 ? "ok" : "fail",
    path: ".speechrelay/manifest.json",
    problems: manifestProblems,
  };

  let branchStatus;
  if (!isRepo || branch === null) branchStatus = "unknown";
  else if (!manifest || typeof manifest.default_branch !== "string")
    branchStatus = "unknown";
  else branchStatus = branch === manifest.default_branch ? "ok" : "fail";
  sections.branch = {
    status: branchStatus,
    current: branch,
    expected:
      manifest && typeof manifest.default_branch === "string"
        ? manifest.default_branch
        : null,
  };

  const porcelain = isRepo ? git(root, ["status", "--porcelain"]) : null;
  const dirtyPaths =
    porcelain === null
      ? []
      : porcelain
          .split("\n")
          .filter(Boolean)
          .map((line) => line.slice(3));
  sections.tree = {
    status:
      porcelain === null ? "unknown" : dirtyPaths.length === 0 ? "ok" : "fail",
    dirty: dirtyPaths.length > 0,
    paths: [...dirtyPaths].sort(),
  };

  const worktreeRaw = isRepo
    ? git(root, ["worktree", "list", "--porcelain"])
    : null;
  sections.worktrees = {
    status: worktreeRaw === null ? "unknown" : "ok",
    count: worktreeRaw === null ? 0 : parseWorktrees(worktreeRaw).length,
    list: worktreeRaw === null ? [] : parseWorktrees(worktreeRaw),
  };

  const tools = {};
  const gitVersion = probeTool("git");
  tools.git = { present: gitVersion !== null, version: gitVersion };
  const nodeVersion = probeTool("node");
  const nodeExpected = manifest?.toolchain?.node ?? null;
  tools.node = {
    present: nodeVersion !== null,
    version: nodeVersion,
    expected: nodeExpected,
    match:
      nodeVersion !== null && nodeExpected !== null
        ? nodeVersion.replace(/^v/, "") === nodeExpected
        : null,
  };
  const pnpmVersion = probeTool("pnpm");
  const pnpmExpected = manifest?.toolchain?.package_manager ?? null;
  tools.pnpm = {
    present: pnpmVersion !== null,
    version: pnpmVersion,
    expected: pnpmExpected,
    match:
      pnpmVersion !== null && pnpmExpected !== null
        ? `pnpm@${pnpmVersion}` === pnpmExpected
        : null,
  };
  let toolsStatus = "ok";
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool.present) {
      toolsStatus = "unknown";
    } else if (
      (name === "node" || name === "pnpm") &&
      tool.match === false &&
      toolsStatus === "ok"
    ) {
      toolsStatus = "stale";
    }
  }
  sections.tools = { status: toolsStatus, tools };

  const envNames =
    manifest && Array.isArray(manifest.env) ? [...manifest.env].sort() : [];
  const envReport = {};
  for (const name of envNames)
    envReport[name] = process.env[name] !== undefined ? "present" : "absent";
  sections.env = {
    status: "ok",
    note: "presence only; environment values are never read or printed",
    vars: envReport,
  };

  sections.evidence = collectEvidence(
    root,
    sha,
    sections.manifest.status === "ok" ? manifest : manifest,
  );

  let overall = "ok";
  for (const key of GATING_SECTIONS) {
    const status = sections[key].status;
    if (status === "fail") overall = "fail";
    else if (status === "stale" && overall !== "fail") overall = "stale";
    else if (status === "unknown" && overall === "ok") overall = "unknown";
  }
  const exitCode = overall === "ok" ? 0 : 1;
  return { schema: 1, overall, exitCode, sections };
}

function renderHuman(report) {
  const s = report.sections;
  const lines = [];
  lines.push("session-doctor — read-only report");
  lines.push(`repo:      ${s.repo.root}`);
  lines.push(`sha:       ${s.repo.sha ?? "<unknown>"}`);
  lines.push(
    `branch:    ${s.branch.current ?? "<detached/unknown>"} (expected: ${s.branch.expected ?? "<unknown>"}) [${s.branch.status}]`,
  );
  const treeText =
    s.tree.status === "unknown"
      ? "<unknown>"
      : s.tree.dirty
        ? `dirty (${s.tree.paths.length} path(s): ${s.tree.paths.slice(0, 5).join(", ")}${s.tree.paths.length > 5 ? ", ..." : ""})`
        : "clean";
  lines.push(`tree:      ${treeText} [${s.tree.status}]`);
  lines.push(`worktrees: ${s.worktrees.count} [${s.worktrees.status}]`);
  for (const wt of s.worktrees.list)
    lines.push(
      `  - ${wt.path} (${wt.detached ? "detached" : (wt.branch ?? "<unknown>")})`,
    );
  lines.push(`manifest:  ${s.manifest.path} [${s.manifest.status}]`);
  for (const problem of s.manifest.problems) lines.push(`  - ${problem}`);
  const toolBits = [];
  for (const [name, tool] of Object.entries(s.tools.tools)) {
    if (!tool.present) toolBits.push(`${name} MISSING`);
    else if (name === "node" || name === "pnpm") {
      toolBits.push(
        `${name} ${tool.version}${tool.match === false ? ` (expected ${tool.expected})` : ""}`,
      );
    } else
      toolBits.push(`${name} ${tool.version.replace(/^git version /, "")}`);
  }
  lines.push(`tools:     ${toolBits.join(", ")} [${s.tools.status}]`);
  const envBits = Object.entries(s.env.vars).map(
    ([name, state]) => `${name} ${state}`,
  );
  lines.push(
    `env:       ${envBits.length > 0 ? envBits.join(", ") : "(none declared)"} [reported]`,
  );
  lines.push(`evidence:  ${s.evidence.detail} [${s.evidence.status}]`);
  lines.push(`OVERALL:   ${report.overall} (exit ${report.exitCode})`);
  return lines.join("\n");
}

function parseArgs(argv) {
  const opts = {
    json: false,
    repo: process.cwd(),
    help: false,
    writeEvidence: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") opts.json = true;
    else if (arg === "--write-evidence") opts.writeEvidence = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--repo") {
      opts.repo = argv[++i];
      if (!opts.repo) return { error: "--repo requires a directory" };
    } else return { error: `unknown argument: ${arg}` };
  }
  return opts;
}

export function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    process.stderr.write(
      `${opts.error}\nusage: session-doctor.mjs [--json] [--write-evidence] [--repo <dir>]\n`,
    );
    return 2;
  }
  if (opts.help) {
    process.stdout.write(
      "usage: session-doctor.mjs [--json] [--write-evidence] [--repo <dir>]\nRead-only by default; --write-evidence writes a gitignored receipt only for a clean tree. Anything unverifiable reports unknown/stale, never ok.\n",
    );
    return 0;
  }
  let writeExitCode = 0;
  if (opts.writeEvidence) {
    writeExitCode = writeEvidence(path.resolve(opts.repo));
    if (writeExitCode === null) return 1;
  }
  const report = runDoctor(opts.repo);
  if (opts.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(`${renderHuman(report)}\n`);
  return writeExitCode !== 0 ? writeExitCode : report.exitCode;
}

const invokedDirectly = process.argv[1] ? path.resolve(process.argv[1]) : null;
const thisFile = path.resolve(new URL(import.meta.url).pathname);
if (invokedDirectly === thisFile) {
  process.exit(main(process.argv.slice(2)));
}
