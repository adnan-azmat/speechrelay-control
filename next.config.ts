import type { NextConfig } from "next";

// The enforced policy carries only directives that cannot break a Next page.
// Next injects an inline bootstrap script, and a nonce would force every route
// to render dynamically. The strict script policy therefore ships in
// `Content-Security-Policy-Report-Only` (below) so it is observable without
// breaking sign-in or the dashboard; move it into the enforced header once a
// nonce or hash pipeline exists (#125).
const ENFORCED_CSP = [
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

// OAuth is a top-level navigation from a form POST to this origin, so it is
// governed by `form-action 'self'`, not `connect-src`; the browser never
// fetches a provider with the dashboard's own origin. `connect-src 'self'` is
// therefore the whole client-side network surface (#125).
const REPORT_ONLY_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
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
  { key: "Content-Security-Policy-Report-Only", value: REPORT_ONLY_CSP },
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
