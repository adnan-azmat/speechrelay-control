import { NextResponse, type NextRequest } from "next/server";
import { secretMatches, testLoginSecret } from "@/lib/auth/test-login";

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
export function proxy(request: NextRequest) {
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

// Next reads the matcher statically, so it must repeat the literals above.
export const config = {
  matcher: ["/api/test-login", "/api/test-login/session"],
};
