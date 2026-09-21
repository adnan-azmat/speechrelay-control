#!/usr/bin/env node
// Reports the first-load JavaScript a browser downloads for each prerendered
// route and fails when a route grows past the committed budget (#162). It reads
// the build output only, uses Node builtins only, and makes no network call, so
// it is safe to run in a check list. Run `pnpm build` first.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("..", import.meta.url));
const nextDir = path.join(root, ".next");
const manifestPath = path.join(nextDir, "prerender-manifest.json");

if (!existsSync(manifestPath)) {
  console.error(
    "No .next/prerender-manifest.json found. Run `pnpm build` before the bundle budget check.",
  );
  process.exit(1);
}

const budget = JSON.parse(
  readFileSync(path.join(root, "bundle-budget.json"), "utf8"),
);
const defaultBudget = budget.maxRouteGzippedKB;
const routeBudgets = budget.routes ?? {};
if (typeof defaultBudget !== "number") {
  console.error("bundle-budget.json must set a numeric maxRouteGzippedKB.");
  process.exit(1);
}

const kB = (bytes) => Math.round((bytes / 1024) * 10) / 10;

// Route paths come from the prerender manifest, so framework-internal routes
// (leading underscore) and static assets without an HTML document drop out.
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const routes = Object.keys(manifest.routes ?? {}).filter(
  (route) => !route.startsWith("/_"),
);

function htmlFor(route) {
  const file =
    route === "/"
      ? path.join(nextDir, "server", "app", "index.html")
      : path.join(nextDir, "server", "app", `${route}.html`);
  return existsSync(file) ? file : undefined;
}

function scriptFiles(html) {
  const urls = new Set();
  for (const match of html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) {
    urls.add(match[1]);
  }
  for (const match of html.matchAll(
    /<link[^>]*rel="preload"[^>]*\bas="script"[^>]*\bhref="([^"]+)"/g,
  )) {
    urls.add(match[1]);
  }
  return [...urls].filter((url) => url.startsWith("/_next/static/"));
}

const rows = [];
let failed = false;
for (const route of routes) {
  const htmlPath = htmlFor(route);
  if (!htmlPath) continue;
  const html = readFileSync(htmlPath, "utf8");
  let raw = 0;
  let gz = 0;
  for (const url of scriptFiles(html)) {
    const file = path.join(nextDir, url.replace(/^\/_next\//, ""));
    if (!existsSync(file)) continue;
    const contents = readFileSync(file);
    raw += contents.length;
    gz += gzipSync(contents).length;
  }
  const limit = routeBudgets[route] ?? defaultBudget;
  const over = gz > limit * 1024;
  if (over) failed = true;
  rows.push({ route, raw: kB(raw), gz: kB(gz), limit, over });
}

if (rows.length === 0) {
  console.log(
    "No prerendered page routes found in .next. Nothing to check for this repository.",
  );
  process.exit(0);
}

console.log("First-load JavaScript per prerendered route (raw / gzipped):");
for (const row of rows) {
  const flag = row.over ? "  OVER BUDGET" : "";
  console.log(
    `  ${row.route.padEnd(24)} ${String(row.raw).padStart(8)} kB  ${String(
      row.gz,
    ).padStart(8)} kB  (budget ${row.limit} kB)${flag}`,
  );
}

if (failed) {
  console.error("\nFirst-load JavaScript budget exceeded:");
  for (const row of rows) {
    if (!row.over) continue;
    const over = Math.round((row.gz - row.limit) * 10) / 10;
    console.error(
      `  ${row.route} is ${row.gz} kB gzipped, over its ${row.limit} kB budget by ${over} kB.`,
    );
  }
  process.exit(1);
}

console.log("\nAll routes are within their committed budget.");
