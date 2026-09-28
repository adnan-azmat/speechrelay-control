// The Content-Security-Policy of the control plane (#125, #228). Plain ESM so
// both next.config.ts and src/proxy.ts can read it.

// Without JavaScript, a server-action form is a native POST whose response
// redirects: sign-in to the OAuth provider, sign-out to the marketing site or
// back to the playground. Browsers apply form-action to those redirects, so
// each target origin must be listed or no-JS sign-in and sign-out are blocked.
// tests/security-headers.test.ts checks the sites against the shared list.
export const FORM_ACTION = [
  "'self'",
  "https://github.com",
  "https://accounts.google.com",
  "https://www.speechrelay.online",
  "https://play.speechrelay.online",
].join(" ");

// The session page's player plays a 303 to a short-lived signed URL on the
// content storage account (#105), so media-src names that one origin; without
// it `default-src 'self'` blocked every stored recording's playback (#267).
// A value that is not a storage account name leaves media at 'self' rather
// than putting arbitrary text into the policy.
export function mediaSource(account) {
  return typeof account === "string" && /^[a-z0-9]{3,24}$/.test(account)
    ? `'self' https://${account}.blob.core.windows.net`
    : "'self'";
}

// The strict policy every page is served with, from the proxy. Every page here
// renders per request and is never cached, so a fresh nonce costs nothing,
// and Next puts it on its own scripts when the request carries this policy.
// OAuth is a top-level navigation after a form POST, so it is governed by
// form-action, not connect-src; `connect-src 'self'` is the whole client-side
// network surface.
export function strictPolicy(
  nonce,
  contentAccount = process.env.AZURE_CONTENT_ACCOUNT,
) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    `media-src ${mediaSource(contentAccount)}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${FORM_ACTION}`,
    "frame-ancestors 'none'",
  ].join("; ");
}
