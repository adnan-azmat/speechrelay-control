#!/usr/bin/env node
// vendor-pin.mjs — pin vendored copies to a committed supplier revision.
//
// Five front-end repositories carry byte-identical copies of `src/design/` and
// of `scripts/session-doctor.mjs`, `scripts/check-text-hygiene.mjs` and this
// file. `speechrelay-www` is the supplier. Each copy used to prove only that it
// matched its own manifest, which cannot show that it still matches the
// supplier (#98 was exactly that failure for the contract fixture).
//
// Two pin files record the accepted supplier commit and the hash of every
// vendored file:
//   src/design/manifest.json  — the design system (exact directory membership)
//   scripts/vendored.json     — the shared scripts (named files only)
// In the supplier itself `supplier.revision` is null.
//
// Commands:
//   check                     verify local files against the pins (offline)
//   check  --supplier <dir>   also compare against the supplier checkout at the
//                             pinned revision, including file membership
//   update --supplier <dir>   copy the supplier's committed files at its HEAD
//                             and pin that commit; refuses a dirty supplier
//   rehash                    supplier only: rewrite the pins from local files
//
// A file named under `variants` is a deliberate local difference (with its
// reason) and is never copied or compared. A passing check proves agreement
// with the pinned commit only; it says nothing about newer supplier commits,
// which `check --supplier` reports as a note.
//
// Dependency-free Node builtins. Exit codes: 0 ok, 1 mismatch, 2 unknown/usage.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

const PINS = [
  { manifest: "src/design/manifest.json", dir: "src/design", exact: true },
  { manifest: "scripts/vendored.json", dir: "scripts", exact: false },
];
const REVISION = /^[0-9a-f]{40}$/;

class Unknown extends Error {}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function git(dir, args, { binary = false } = {}) {
  const res = spawnSync("git", ["-C", dir, ...args], {
    encoding: binary ? "buffer" : "utf8",
    timeout: 20000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error || res.status !== 0) return null;
  return binary ? res.stdout : res.stdout.trim();
}

function readPin(root, pin) {
  const file = path.join(root, pin.manifest);
  if (!existsSync(file)) throw new Unknown(`missing pin file ${pin.manifest}`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Unknown(`cannot parse ${pin.manifest}`);
  }
}

function writePin(root, pin, value) {
  writeFileSync(
    path.join(root, pin.manifest),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

// The directory listing a pin must account for, minus its own pin file.
function localNames(root, pin) {
  const manifestName = path.basename(pin.manifest);
  return readdirSync(path.join(root, pin.dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== manifestName)
    .map((entry) => entry.name)
    .sort();
}

function pinnedNames(value) {
  return [
    ...Object.keys(value.files ?? {}),
    ...Object.keys(value.variants ?? {}),
  ].sort();
}

function sameList(a, b) {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function checkLocal(root, pin, value, problems) {
  const supplier = value.supplier;
  if (
    !supplier ||
    typeof supplier.repository !== "string" ||
    !(supplier.revision === null || REVISION.test(supplier.revision))
  ) {
    problems.push(
      `${pin.manifest}: supplier must be {repository, revision: <40-hex sha> | null}`,
    );
    return;
  }
  for (const [name, hash] of Object.entries(value.files ?? {})) {
    const file = path.join(root, pin.dir, name);
    if (!existsSync(file)) {
      problems.push(`${pin.dir}/${name}: pinned but missing`);
    } else if (sha256(readFileSync(file)) !== hash) {
      problems.push(`${pin.dir}/${name}: does not match ${pin.manifest}`);
    }
  }
  for (const name of Object.keys(value.variants ?? {})) {
    if (!existsSync(path.join(root, pin.dir, name))) {
      problems.push(`${pin.dir}/${name}: declared variant but missing`);
    }
  }
  if (pin.exact) {
    const local = localNames(root, pin);
    const pinned = pinnedNames(value);
    for (const name of local.filter((n) => !pinned.includes(n))) {
      problems.push(`${pin.dir}/${name}: present but not pinned`);
    }
  }
}

// A supplier's own pin names itself with a null revision. Anything else means
// --supplier points at a consumer checkout, which must never be copied from.
function parseSupplierPin(text, pin, revision) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Unknown(
      `cannot parse ${pin.manifest} at supplier commit ${revision}`,
    );
  }
  if (value?.supplier?.revision !== null || typeof value.files !== "object") {
    throw new Unknown(
      `${pin.manifest} at ${revision} is not a supplier pin (revision must be null)`,
    );
  }
  return value;
}

function checkSupplier(root, supplierDir, pin, value, problems, notes) {
  const { repository, revision } = value.supplier;
  if (revision === null) {
    notes.push(`${pin.manifest}: this repository is the supplier`);
    return;
  }
  if (git(supplierDir, ["cat-file", "-e", `${revision}^{commit}`]) === null) {
    throw new Unknown(
      `${supplierDir} does not contain ${repository}@${revision}; fetch it first`,
    );
  }
  const at = (rev, name) =>
    git(supplierDir, ["show", `${rev}:${pin.dir}/${name}`], { binary: true });
  const supplierPinText = git(supplierDir, [
    "show",
    `${revision}:${pin.manifest}`,
  ]);
  if (supplierPinText === null) {
    throw new Unknown(`${repository}@${revision} has no ${pin.manifest}`);
  }
  const supplierPin = parseSupplierPin(supplierPinText, pin, revision);
  const supplierNames = Object.keys(supplierPin.files).sort();
  if (!sameList(supplierNames, pinnedNames(value))) {
    problems.push(
      `${pin.dir}: file set differs from ${repository}@${revision} ` +
        `(supplier: ${supplierNames.join(", ")}; pinned: ${pinnedNames(value).join(", ")})`,
    );
  }
  for (const [name, hash] of Object.entries(value.files ?? {})) {
    const bytes = at(revision, name);
    if (bytes === null) {
      problems.push(
        `${pin.dir}/${name}: absent from ${repository}@${revision}`,
      );
    } else if (sha256(bytes) !== hash) {
      problems.push(
        `${pin.dir}/${name}: differs from ${repository}@${revision}`,
      );
    }
  }
  const head = git(supplierDir, ["rev-parse", "HEAD"]);
  if (head && head !== revision) {
    const moved = Object.keys(value.files ?? {}).filter((name) => {
      const bytes = at(head, name);
      return bytes === null || sha256(bytes) !== value.files[name];
    });
    if (moved.length) {
      notes.push(
        `${pin.dir}: supplier HEAD ${head} has newer versions of ${moved.join(", ")}; ` +
          "run update to adopt them",
      );
    }
  }
}

function update(root, supplierDir, pin, value, revision) {
  if (value.supplier?.revision === null) {
    throw new Unknown(
      `${pin.manifest}: this repository is the supplier; use rehash`,
    );
  }
  const supplierPinText = git(supplierDir, [
    "show",
    `${revision}:${pin.manifest}`,
  ]);
  if (supplierPinText === null) {
    throw new Unknown(`supplier commit ${revision} has no ${pin.manifest}`);
  }
  const supplierPin = parseSupplierPin(supplierPinText, pin, revision);
  const variants = value.variants ?? {};
  const files = {};
  for (const name of Object.keys(supplierPin.files).sort()) {
    if (name in variants) continue;
    const bytes = git(supplierDir, ["show", `${revision}:${pin.dir}/${name}`], {
      binary: true,
    });
    if (bytes === null) {
      throw new Unknown(
        `supplier commit ${revision} is missing ${pin.dir}/${name}`,
      );
    }
    writeFileSync(path.join(root, pin.dir, name), bytes);
    files[name] = sha256(bytes);
  }
  if (pin.exact) {
    for (const name of localNames(root, pin)) {
      if (!(name in files) && !(name in variants)) {
        rmSync(path.join(root, pin.dir, name));
      }
    }
  }
  const next = {
    supplier: { repository: supplierPin.supplier.repository, revision },
  };
  if (supplierPin.revision !== undefined) next.revision = supplierPin.revision;
  next.files = files;
  if (Object.keys(variants).length) next.variants = variants;
  writePin(root, pin, next);
}

function rehash(root, pin, value) {
  if (value.supplier?.revision !== null) {
    throw new Unknown(
      `${pin.manifest}: only the supplier may rehash; use update`,
    );
  }
  const names = pin.exact
    ? localNames(root, pin)
    : Object.keys(value.files).sort();
  const files = {};
  for (const name of names) {
    files[name] = sha256(readFileSync(path.join(root, pin.dir, name)));
  }
  writePin(root, pin, { ...value, files });
}

function parseArgs(argv) {
  const opts = { command: argv[0], repo: process.cwd(), supplier: null };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--repo" && argv[i + 1])
      opts.repo = path.resolve(argv[++i]);
    else if (argv[i] === "--supplier" && argv[i + 1])
      opts.supplier = path.resolve(argv[++i]);
    else return { ...opts, error: `unknown argument: ${argv[i]}` };
  }
  if (!["check", "update", "rehash"].includes(opts.command)) {
    return { ...opts, error: "command must be check, update or rehash" };
  }
  if (opts.command === "update" && !opts.supplier) {
    return { ...opts, error: "update needs --supplier <checkout>" };
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    process.stderr.write(
      `${opts.error}\nusage: vendor-pin.mjs check [--supplier <dir>] | update --supplier <dir> | rehash [--repo <dir>]\n`,
    );
    return 2;
  }
  const root = opts.repo;
  try {
    if (opts.command === "rehash") {
      for (const pin of PINS) rehash(root, pin, readPin(root, pin));
      process.stdout.write(
        "vendor-pin: supplier pins rewritten from local files\n",
      );
      return 0;
    }
    if (opts.command === "update") {
      if (git(opts.supplier, ["status", "--porcelain"]) !== "") {
        throw new Unknown(
          `supplier ${opts.supplier} is dirty or not a git checkout; commit first`,
        );
      }
      const revision = git(opts.supplier, ["rev-parse", "HEAD"]);
      if (!revision)
        throw new Unknown(`supplier ${opts.supplier} has no commit`);
      for (const pin of PINS)
        update(root, opts.supplier, pin, readPin(root, pin), revision);
      process.stdout.write(
        `vendor-pin: pinned to supplier commit ${revision}\n`,
      );
    }
    const problems = [];
    const notes = [];
    for (const pin of PINS) {
      const value = readPin(root, pin);
      checkLocal(root, pin, value, problems);
      if (opts.supplier && !problems.length) {
        checkSupplier(root, opts.supplier, pin, value, problems, notes);
      }
    }
    if (!opts.supplier)
      notes.push("supplier not compared (pass --supplier <dir>)");
    for (const note of notes) process.stdout.write(`note: ${note}\n`);
    for (const problem of problems)
      process.stderr.write(`vendor-pin: ${problem}\n`);
    process.stdout.write(
      `vendor-pin: ${problems.length ? `${problems.length} problem(s)` : "ok"}\n`,
    );
    return problems.length ? 1 : 0;
  } catch (error) {
    if (!(error instanceof Unknown)) throw error;
    process.stderr.write(`vendor-pin: unknown: ${error.message}\n`);
    return 2;
  }
}

process.exitCode = main();
