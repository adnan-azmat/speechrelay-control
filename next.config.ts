import type { NextConfig } from "next";
import { FORM_ACTION } from "./csp-policy.mjs";

// The header every response carries: only directives that cannot break a
// page. The strict policy, with a per-request script nonce, is set on every
// page by src/proxy.ts from csp-policy.mjs (#228).
const ENFORCED_CSP = [
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  `form-action ${FORM_ACTION}`,
].join("; ");

const SECURITY_HEADERS = [
  // Explicit rather than Vercel's default, which omits includeSubDomains. No
  // `preload`: submission is hard to reverse and is an owner decision (#125).
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Superseded by frame-ancestors, kept for older browsers.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
  { key: "Content-Security-Policy", value: ENFORCED_CSP },
];

// This is an authenticated dashboard, so nothing but the hashed build assets
// may be cached: session pages must never be reused across accounts. Excluding
// /_next/static keeps Next's immutable caching for content-addressed chunks
// (#160).
const PRIVATE_CACHE = "private, no-store";

const nextConfig: NextConfig = {
  // The workspace above this checkout holds a stray package-lock.json, which
  // makes Next's output file tracing warn and guess the wrong root (#160).
  outputFileTracingRoot: process.cwd(),
  async headers() {
    return [
      {
        source: "/((?!_next/static).*)",
        headers: [
          ...SECURITY_HEADERS,
          { key: "Cache-Control", value: PRIVATE_CACHE },
        ],
      },
    ];
  },
};

export default nextConfig;
