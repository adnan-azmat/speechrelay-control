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
  lstatSync,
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
  if (res.error || res.signal) {
    throw new Unknown(
      `git ${args[0]} could not complete (${res.error?.code ?? res.signal})`,
    );
  }
  if (res.status !== 0) return null;
  return binary ? res.stdout : res.stdout.trim();
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validatePin(value, pin, { rehash = false } = {}) {
  const supplier = value?.supplier;
  if (
    !isObject(value) ||
    !isObject(supplier) ||
    typeof supplier.repository !== "string" ||
    !supplier.repository.trim() ||
    !(
      supplier.revision === null ||
      (typeof supplier.revision === "string" &&
        REVISION.test(supplier.revision))
    ) ||
    !isObject(value.files) ||
    (value.variants !== undefined && !isObject(value.variants))
  ) {
    throw new Unknown(
      `${pin.manifest}: invalid pin; expected supplier {repository, revision}, files and optional variants objects`,
    );
  }
  for (const name of pinnedNames(value)) {
    // Pins describe flat, public source directories, never paths or dotfiles.
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) ||
      name === path.basename(pin.manifest)
    ) {
      throw new Unknown(
        `${pin.manifest}: invalid file name ${JSON.stringify(name)}`,
      );
    }
  }
  for (const [name, hash] of Object.entries(value.files)) {
    if (typeof hash !== "string" || (!rehash && !/^[0-9a-f]{64}$/.test(hash))) {
      throw new Unknown(`${pin.manifest}: invalid sha256 for ${name}`);
    }
  }
  for (const [name, reason] of Object.entries(value.variants ?? {})) {
    if (
      Object.hasOwn(value.files, name) ||
      typeof reason !== "string" ||
      !reason.trim()
    ) {
      throw new Unknown(
        `${pin.manifest}: variant ${name} needs a reason and must not also be pinned`,
      );
    }
  }
  return value;
}

// Refuse symlinks at every component before reading or overwriting local files.
function localPath(root, relative) {
  const parts = relative.split("/");
  let file = root;
  for (let i = 0; i < parts.length; i++) {
    file = path.join(file, parts[i]);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw new Unknown(
        `${relative}: expected a regular file under real directories`,
      );
    }
  }
  return file;
}

function readPin(root, pin, options) {
  const file = localPath(root, pin.manifest);
  if (!existsSync(file)) throw new Unknown(`missing pin file ${pin.manifest}`);
  let value;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Unknown(`cannot parse ${pin.manifest}`);
  }
  return validatePin(value, pin, options);
}

function writePin(root, pin, value) {
  writeFileSync(
    localPath(root, pin.manifest),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

// The directory listing a pin must account for, minus its own pin file.
function localNames(root, pin) {
  const manifestName = path.basename(pin.manifest);
  return readdirSync(path.join(root, pin.dir), { withFileTypes: true })
    .filter((entry) => entry.name !== manifestName)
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
  for (const [name, hash] of Object.entries(value.files ?? {})) {
    const file = localPath(root, `${pin.dir}/${name}`);
    if (!existsSync(file)) {
      problems.push(`${pin.dir}/${name}: pinned but missing`);
    } else if (sha256(readFileSync(file)) !== hash) {
      problems.push(`${pin.dir}/${name}: does not match ${pin.manifest}`);
    }
  }
  for (const name of Object.keys(value.variants ?? {})) {
    if (!existsSync(localPath(root, `${pin.dir}/${name}`))) {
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
  if (value?.supplier?.revision !== null) {
    throw new Unknown(
      `${pin.manifest} at ${revision} is not a supplier pin (revision must be null)`,
    );
  }
  return validatePin(value, pin);
}

function supplierPinAt(supplierDir, pin, revision) {
  const text = git(supplierDir, ["show", `${revision}:${pin.manifest}`]);
  if (text === null)
    throw new Unknown(`supplier commit ${revision} has no ${pin.manifest}`);
  const value = parseSupplierPin(text, pin, revision);
  if (Object.keys(value.variants ?? {}).length) {
    throw new Unknown(
      `${pin.manifest}: supplier must pin its own files, not declare variants`,
    );
  }
  if (pin.exact) {
    const listing = git(supplierDir, [
      "ls-tree",
      "--name-only",
      "-z",
      `${revision}:${pin.dir}`,
    ]);
    if (listing === null)
      throw new Unknown(`cannot list ${pin.dir} at ${revision}`);
    const names = listing
      .split("\0")
      .filter((name) => name && name !== path.basename(pin.manifest))
      .sort();
    if (!sameList(names, Object.keys(value.files).sort())) {
      throw new Unknown(
        `${pin.manifest}: supplier file set does not match its pin at ${revision}`,
      );
    }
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
  const supplierPin = supplierPinAt(supplierDir, pin, revision);
  if (supplierPin.supplier.repository !== repository) {
    throw new Unknown(
      `${pin.manifest}: supplier repository differs from ${repository}`,
    );
  }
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
  if (!head) throw new Unknown(`cannot read supplier HEAD in ${supplierDir}`);
  if (head !== revision) {
    const headPin = supplierPinAt(supplierDir, pin, head);
    if (!sameList(Object.keys(headPin.files).sort(), supplierNames)) {
      notes.push(
        `${pin.dir}: supplier HEAD ${head} has a different file set; run update to adopt it`,
      );
    }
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
  const supplierPin = supplierPinAt(supplierDir, pin, revision);
  if (supplierPin.supplier.repository !== value.supplier.repository) {
    throw new Unknown(
      `${pin.manifest}: supplier repository differs from ${value.supplier.repository}`,
    );
  }
  const variants = value.variants ?? {};
  for (const name of Object.keys(variants)) {
    if (
      !Object.hasOwn(supplierPin.files, name) ||
      !existsSync(localPath(root, `${pin.dir}/${name}`))
    ) {
      throw new Unknown(
        `${pin.manifest}: variant ${name} is missing locally or from the supplier`,
      );
    }
  }
  const files = {};
  const writes = [];
  const removals = [];
  for (const name of Object.keys(supplierPin.files).sort()) {
    const bytes = git(supplierDir, ["show", `${revision}:${pin.dir}/${name}`], {
      binary: true,
    });
    if (bytes === null) {
      throw new Unknown(
        `supplier commit ${revision} is missing ${pin.dir}/${name}`,
      );
    }
    if (sha256(bytes) !== supplierPin.files[name]) {
      throw new Unknown(
        `${pin.dir}/${name}: supplier bytes do not match ${pin.manifest} at ${revision}`,
      );
    }
    if (Object.hasOwn(variants, name)) continue;
    writes.push([localPath(root, `${pin.dir}/${name}`), bytes]);
    files[name] = sha256(bytes);
  }
  if (pin.exact) {
    for (const name of localNames(root, pin)) {
      if (!Object.hasOwn(files, name) && !Object.hasOwn(variants, name)) {
        if (!Object.hasOwn(value.files, name)) {
          throw new Unknown(
            `${pin.dir}/${name}: unpinned local entry; refusing to delete it`,
          );
        }
        removals.push(localPath(root, `${pin.dir}/${name}`));
      }
    }
  }
  const next = {
    supplier: { repository: supplierPin.supplier.repository, revision },
  };
  if (supplierPin.revision !== undefined) next.revision = supplierPin.revision;
  next.files = files;
  if (Object.keys(variants).length) next.variants = variants;
  return () => {
    for (const [file, bytes] of writes) writeFileSync(file, bytes);
    for (const file of removals) rmSync(file);
    writePin(root, pin, next);
  };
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
  validatePin(
    { ...value, files: Object.fromEntries(names.map((name) => [name, ""])) },
    pin,
    { rehash: true },
  );
  for (const name of names) {
    files[name] = sha256(readFileSync(localPath(root, `${pin.dir}/${name}`)));
  }
  const next = validatePin({ ...value, files }, pin);
  return () => writePin(root, pin, next);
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
      const changes = PINS.map((pin) =>
        rehash(root, pin, readPin(root, pin, { rehash: true })),
      );
      for (const apply of changes) apply();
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
      // Resolve both pins and every source/destination before changing either set.
      const changes = PINS.map((pin) =>
        update(root, opts.supplier, pin, readPin(root, pin), revision),
      );
      for (const apply of changes) apply();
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
    if (!(error instanceof Unknown) && !error.code) throw error;
    process.stderr.write(`vendor-pin: unknown: ${error.message}\n`);
    return 2;
  }
}

process.exitCode = main();
