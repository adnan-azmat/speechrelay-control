// Enforce the strict script policy on prerendered pages without giving up
// their static caching (#228; owner, 2026-09-24: build-time hashes, enforced,
// no report endpoint).
//
// Next writes inline bootstrap scripts into every prerendered document, so
// `script-src 'self'` alone would block hydration, and a nonce needs dynamic
// rendering (#125, #160). This module is the build's Next adapter
// (`adapterPath` in next.config.ts): when the build completes it hashes each
// prerendered page's inline scripts and writes the policy into that page as a
// `<meta http-equiv="Content-Security-Policy">`, right after `<meta charSet>`
// and so before any script. The response header keeps the directives a meta
// policy cannot carry (`frame-ancestors`).
//
// It has to run inside `next build`: on Vercel the platform's own adapter
// (NEXT_ADAPTER_PATH) takes its copies of the pages in `onBuildComplete`, and
// a step after the build rewrote only pages nobody served (measured 2026-09-25
// on www 567da25). So this adapter rewrites the pages first and then hands the
// build to that adapter, if there is one.
//
// The directives come from `csp-policy.mjs` at the repository root. Vendored
// from speechrelay-www; change it there.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CHARSET = '<meta charSet="utf-8"/>';
const MARKER = 'http-equiv="Content-Security-Policy"';
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

async function strictPolicy(projectDir) {
  const url = pathToFileURL(resolve(projectDir, "csp-policy.mjs")).href;
  return (await import(url)).STRICT_CSP;
}

function htmlFiles(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return htmlFiles(path);
    return name.endsWith(".html") ? [path] : [];
  });
}

// An inline script is one without `src`. The browser hashes its text as
// parsed: raw between the tags, with line endings normalised to LF.
export function inlineScriptHashes(html) {
  const hashes = new Set();
  for (const [, attributes, body] of html.matchAll(SCRIPT)) {
    if (/\ssrc\s*=/i.test(` ${attributes}`)) continue;
    const text = body.replace(/\r\n?/g, "\n");
    hashes.add(
      `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`,
    );
  }
  return [...hashes];
}

export function withPolicy(html, directives) {
  if (html.includes(MARKER)) throw new Error("already carries a CSP meta");
  const at = html.indexOf(CHARSET);
  const firstScript = html.search(/<script\b/i);
  if (at === -1) throw new Error(`no ${CHARSET} to anchor the policy`);
  if (firstScript !== -1 && firstScript < at)
    throw new Error("a script comes before the policy could");
  const hashes = inlineScriptHashes(html).join(" ");
  const policy = directives
    .map((directive) =>
      directive.startsWith("script-src ") && hashes
        ? `${directive} ${hashes}`
        : directive,
    )
    .join("; ");
  const end = at + CHARSET.length;
  return `${html.slice(0, end)}<meta ${MARKER} content="${policy}"/>${html.slice(end)}`;
}

// Rewrites every prerendered page under `<distDir>/server` (the app pages and
// the static 404 and 500). A build with no prerendered page, or a page the
// policy cannot be placed in, fails rather than shipping without the policy.
export async function writePolicies({ distDir, projectDir }) {
  const directives = await strictPolicy(projectDir);
  const files = htmlFiles(join(distDir, "server"));
  if (!files.some((file) => file.includes(`${join("server", "app")}/`)))
    throw new Error("csp-hashes: no prerendered HTML under server/app");
  for (const file of files) {
    const html = readFileSync(file, "utf8");
    try {
      writeFileSync(file, withPolicy(html, directives));
    } catch (error) {
      throw new Error(
        `csp-hashes: ${relative(projectDir, file)}: ${error.message}`,
      );
    }
  }
  console.log(`csp-hashes: strict CSP written into ${files.length} pages`);
}

// The platform's adapter, when the build has one. Next prefers the config's
// `adapterPath` over NEXT_ADAPTER_PATH, so this one must call it.
const platformPath = process.env.NEXT_ADAPTER_PATH;
const platform = platformPath
  ? await import(
      pathToFileURL(createRequire(import.meta.url).resolve(platformPath)).href
    ).then((module) => module.default ?? module)
  : undefined;

export default {
  name: platform
    ? `${platform.name} after SpeechRelay CSP hashes`
    : "SpeechRelay CSP hashes",
  async modifyConfig(config, context) {
    return platform?.modifyConfig
      ? platform.modifyConfig(config, context)
      : config;
  },
  async onBuildComplete(context) {
    await writePolicies(context);
    await platform?.onBuildComplete?.(context);
  },
};
