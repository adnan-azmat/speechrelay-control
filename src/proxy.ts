import { NextResponse, type NextRequest } from "next/server";
import { secretMatches, testLoginSecret } from "@/lib/auth/test-login";
import { strictPolicy } from "../csp-policy.mjs";

const PUBLIC_PATH = "/api/test-login";
const HANDLER_PATH = "/api/test-login/session";

/*
 * The test-only login (#238) must look like an address that does not exist to
 * anyone without the secret. A route handler cannot do that itself: its
 * notFound() answers with an empty body, not the site's 404 page. So nothing
 * is routed at the public path. A request that carries the secret is rewritten
 * to the handler; any other request passes through to the genuine 404 unchanged.
 * A direct request to the handler without the secret is sent to a path with no
 * page. The handler repeats the check, so it stays closed without this file.
 */
function testLogin(request: NextRequest) {
  const secret = testLoginSecret();
  const allowed =
    secret !== null &&
    secretMatches(request.headers.get("authorization"), secret);
  // Logged by event name only; the header's value is never written anywhere.
  if (!allowed && request.headers.has("authorization"))
    console.warn("test_login.refused");
  const { pathname } = request.nextUrl;
  if (pathname === PUBLIC_PATH) {
    if (!allowed) return NextResponse.next();
    // The query names which test user (#244), so the rewrite keeps it.
    const handler = new URL(HANDLER_PATH, request.url);
    handler.search = request.nextUrl.search;
    return NextResponse.rewrite(handler);
  }
  return allowed
    ? NextResponse.next()
    : NextResponse.rewrite(new URL(PUBLIC_PATH, request.url));
}

/*
 * Every page is served with the strict script policy and a fresh nonce (#228).
 * Next reads the policy from the request, puts the nonce on the scripts it
 * renders, and the response carries the same policy to the browser.
 */
function withScriptNonce(request: NextRequest) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const policy = strictPolicy(btoa(String.fromCharCode(...bytes)));
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  return pathname === PUBLIC_PATH || pathname === HANDLER_PATH
    ? testLogin(request)
    : withScriptNonce(request);
}

// Next reads the matcher statically, so it must repeat the literals above.
// Pages only: API routes, build assets, file-convention icons and link
// prefetches render no HTML, so they need no nonce.
export const config = {
  matcher: [
    "/api/test-login",
    "/api/test-login/session",
    {
      source:
        "/((?!api/|_next/static|_next/image|icon.svg|apple-icon.png|robots.txt).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
