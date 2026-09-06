#!/usr/bin/env node
// check-text-hygiene.mjs — changed-file text hygiene gate.
//
// Flags candidate files that are missing their final newline. This is the
// defect class that cost two consecutive sessions: an agent silently dropping
// a trailing newline from a file it was told not to reformat, caught only by
// a human reading `git diff --stat`.
//
// Scope and limits:
// - Gate only. The script NEVER rewrites, reformats or "fixes" any file.
// - Scoped to changed files by default; never bulk-formatted whole trees.
// - Binary, generated and vendored files are excluded (see --print-excludes).
// - Anything the gate cannot determine (unresolvable base ref, missing file)
//   exits 2 — unknown, never silent success.
//
// Exit codes: 0 = clean, 1 = violations found, 2 = unknown/usage error.

import { spawnSync } from "node:child_process";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const GIT_TIMEOUT_MS = 20000;
const HEAD_SAMPLE_BYTES = 8192;

// Directory names that exclude everything beneath them, at any depth.
export const EXCLUDED_DIR_SEGMENTS = new Set(
  [
    ".git",
    ".next",
    ".pnpm-store",
    ".vercel",
    "__pycache__",
    "build",
    "coverage",
    "dist",
    "node_modules",
    "out",
    "interop", // vendored worker verifier lives here; never gate or reformat it
  ].sort(),
);

// Path prefixes (repo-relative, "/"-separated) excluded wholesale.
// `drizzle/` is drizzle-kit output, retained byte-for-byte: every migration and
// snapshot it writes ends without a final newline, so gating it fails this
// check on every generated migration. It already failed one (`05be555`).
// `.prettierignore` excludes the same tree for the same reason.
export const EXCLUDED_PATH_PREFIXES = [".speechrelay/state/", "drizzle/"];

// Exact repo-relative file paths excluded wholesale (generated files).
export const EXCLUDED_FILES = ["pnpm-lock.yaml"];

// Suffixes excluded wholesale (generated/binary-ish artifacts).
export const EXCLUDED_SUFFIXES = [".tsbuildinfo"];

// Extensions treated as binary without reading them.
export const BINARY_EXTENSIONS = [
  ".avif",
  ".eot",
  ".gif",
  ".gz",
  ".ico",
  ".jpeg",
  ".jpg",
  ".mp3",
  ".mp4",
  ".otf",
  ".pdf",
  ".png",
  ".tgz",
  ".ttf",
  ".wav",
  ".wasm",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
];

export function normalizeRelPath(relPath) {
  return relPath.split(path.sep).join("/").replace(/^\.\//, "");
}

export function isExcluded(relPath) {
  const rel = normalizeRelPath(relPath);
  const segments = rel.split("/");
  for (const segment of segments.slice(0, -1)) {
    if (EXCLUDED_DIR_SEGMENTS.has(segment)) return true;
  }
  for (const prefix of EXCLUDED_PATH_PREFIXES) {
    if (rel.startsWith(prefix)) return true;
  }
  if (EXCLUDED_FILES.includes(rel)) return true;
  for (const suffix of EXCLUDED_SUFFIXES) {
    if (rel.endsWith(suffix)) return true;
  }
  return false;
}

export function hasBinaryExtension(relPath) {
  const rel = normalizeRelPath(relPath).toLowerCase();
  return BINARY_EXTENSIONS.some((ext) => rel.endsWith(ext));
}

// Returns "ok", "ok-empty", "binary", or "missing-final-newline".
export function checkFile(absPath) {
  const st = statSync(absPath);
  if (!st.isFile()) return { verdict: "not-a-file" };
  if (st.size === 0) return { verdict: "ok-empty" };
  const fd = openSync(absPath, "r");
  try {
    const head = Buffer.alloc(Math.min(HEAD_SAMPLE_BYTES, st.size));
    readSync(fd, head, 0, head.length, 0);
    if (head.includes(0)) return { verdict: "binary" };
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, st.size - 1);
    return { verdict: last[0] === 0x0a ? "ok" : "missing-final-newline" };
  } finally {
    closeSync(fd);
  }
}

function git(root, args) {
  const res = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) return null;
  return res.stdout;
}

function gitNulList(root, args) {
  const out = git(root, args);
  if (out === null) return null;
  return out.split("\0").filter(Boolean);
}

function refExists(root, ref) {
  return (
    git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) !== null
  );
}

function changedFiles(root, base) {
  const committed = gitNulList(root, [
    "diff",
    "--name-only",
    "--diff-filter=ACMR",
    "-z",
    base,
    "HEAD",
  ]);
  const worktree = gitNulList(root, [
    "diff",
    "--name-only",
    "--diff-filter=ACMR",
    "-z",
    "HEAD",
  ]);
  const untracked = gitNulList(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  if (committed === null || worktree === null || untracked === null)
    return null;
  return [...new Set([...committed, ...worktree, ...untracked])].sort();
}

export function runCheck({ root, mode, base, files }) {
  const result = {
    root: path.resolve(root),
    mode,
    base: null,
    checked: [],
    violations: [],
    excluded: [],
    binary: [],
    exitCode: 0,
    error: null,
  };
  const finish = (code, error = null) => {
    result.exitCode = code;
    result.error = error;
    return result;
  };

  let candidates = [];
  if (mode === "files") {
    if (!files || files.length === 0)
      return finish(2, "--files requires at least one path");
    for (const file of files) {
      const abs = path.resolve(result.root, file);
      let st;
      try {
        st = statSync(abs);
      } catch {
        return finish(2, `listed file does not exist: ${file}`);
      }
      if (!st.isFile())
        return finish(2, `listed path is not a regular file: ${file}`);
    }
    candidates = files.map(normalizeRelPath);
  } else if (mode === "all") {
    const tracked = gitNulList(result.root, ["ls-files", "-z"]);
    if (tracked === null)
      return finish(
        2,
        "not a git repository or git failed; cannot list tracked files",
      );
    candidates = tracked;
  } else {
    if (!refExists(result.root, base)) {
      return finish(2, `comparison base does not resolve to a commit: ${base}`);
    }
    const changed = changedFiles(result.root, base);
    if (changed === null)
      return finish(
        2,
        "git diff/ls-files failed; cannot determine changed files",
      );
    result.base = base;
    candidates = changed;
  }

  for (const rel of [...new Set(candidates)].sort()) {
    if (isExcluded(rel)) {
      result.excluded.push(rel);
      continue;
    }
    if (hasBinaryExtension(rel)) {
      result.binary.push(rel);
      continue;
    }
    const abs = path.resolve(result.root, rel);
    let verdict;
    try {
      verdict = checkFile(abs).verdict;
    } catch {
      return finish(2, `cannot read changed file: ${rel}`);
    }
    if (verdict === "binary") {
      result.binary.push(rel);
      continue;
    }
    if (verdict === "not-a-file") {
      result.excluded.push(rel);
      continue;
    }
    result.checked.push(rel);
    if (verdict === "missing-final-newline") result.violations.push(rel);
  }
  result.violations.sort();
  return finish(result.violations.length > 0 ? 1 : 0);
}

function resolveDefaultBase(root) {
  const mergeBase = git(root, ["merge-base", "HEAD", "origin/main"]);
  if (mergeBase !== null) {
    const sha = mergeBase.trim();
    if (sha) return sha;
  }
  return null;
}

function printExcludes() {
  const payload = {
    dirSegments: [...EXCLUDED_DIR_SEGMENTS].sort(),
    pathPrefixes: [...EXCLUDED_PATH_PREFIXES].sort(),
    files: [...EXCLUDED_FILES].sort(),
    suffixes: [...EXCLUDED_SUFFIXES].sort(),
    binaryExtensions: [...BINARY_EXTENSIONS].sort(),
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  return 0;
}

function renderHuman(result) {
  const lines = [];
  lines.push(
    `text-hygiene: mode=${result.mode}${result.base ? ` base=${result.base}` : ""} checked=${result.checked.length} violations=${result.violations.length} excluded=${result.excluded.length} binary=${result.binary.length}`,
  );
  for (const rel of result.violations)
    lines.push(`VIOLATION ${rel} — missing final newline`);
  if (result.error) lines.push(`ERROR ${result.error}`);
  return lines.join("\n");
}

export function main(argv) {
  let mode = "changed";
  let base = null;
  let files = [];
  let repo = process.cwd();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base") {
      base = argv[++i];
      if (!base) {
        process.stderr.write("--base requires a ref\n");
        return 2;
      }
    } else if (arg === "--all") mode = "all";
    else if (arg === "--files") {
      mode = "files";
      files = argv.slice(i + 1);
      break;
    } else if (arg === "--repo") {
      repo = argv[++i];
      if (!repo) {
        process.stderr.write("--repo requires a directory\n");
        return 2;
      }
    } else if (arg === "--print-excludes") return printExcludes();
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "usage: check-text-hygiene.mjs [--base <ref> | --all | --files <path>...] [--repo <dir>] [--print-excludes]\nGate only: flags missing final newlines, never rewrites files. Exit: 0 clean, 1 violations, 2 unknown.\n",
      );
      return 0;
    } else {
      process.stderr.write(`unknown argument: ${arg}\n`);
      return 2;
    }
  }

  if (mode === "changed" && base === null) {
    base = resolveDefaultBase(repo);
    if (base === null) {
      process.stderr.write(
        "unknown: cannot resolve a comparison base (no --base given, no merge-base with origin/main)\n",
      );
      return 2;
    }
  }

  const result = runCheck({ root: repo, mode, base, files });
  process.stdout.write(`${renderHuman(result)}\n`);
  if (result.error && result.exitCode !== 2)
    process.stderr.write(`${result.error}\n`);
  return result.exitCode;
}

const invokedDirectly = process.argv[1] ? path.resolve(process.argv[1]) : null;
const thisFile = path.resolve(new URL(import.meta.url).pathname);
if (invokedDirectly === thisFile) {
  process.exit(main(process.argv.slice(2)));
}
