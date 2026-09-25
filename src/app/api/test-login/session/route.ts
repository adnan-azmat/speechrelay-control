import { notFound } from "next/navigation";
import { NextResponse } from "next/server";
import {
  createTestSession,
  secretMatches,
  TEST_SESSION_SECONDS,
  testLoginSecret,
  testUserFor,
} from "@/lib/auth/test-login";
import { error } from "@/lib/http";
import { requestOriginFailure } from "@/lib/request-origin";
import { clientAddress, takeRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/*
 * The test-only sign-in (#238). `src/proxy.ts` rewrites `/api/test-login` here
 * only when the secret matches, so without it callers see the site's genuine
 * 404. This handler checks again, so it stays closed if the proxy is bypassed.
 * Wrong guesses never reach it: they get the 404 and the proxy logs them. The
 * origin guard runs after the secret, so a cross-site page cannot use the
 * secret even if it holds it. Never linked from any page.
 */
export async function POST(request: Request) {
  const secret = testLoginSecret();
  if (!secret) notFound();

  if (!secretMatches(request.headers.get("authorization"), secret)) {
    console.warn("test_login.refused");
    notFound();
  }

  // Counted after the secret, since only the proxy's pass-through reaches
  // here: a caller who holds the secret is told plainly to wait.
  const limit = await takeRateLimit("test_login", clientAddress(request));
  if (!limit.allowed)
    return error("rate_limited", "Too many test logins", 429, {
      "retry-after": String(limit.retryAfterSeconds),
    });

  const refused = requestOriginFailure(request);
  if (refused) return refused;

  const user = testUserFor(new URL(request.url).searchParams.get("user"));
  if (!user) return error("validation", "Unknown test user", 400);

  const { sessionToken, expires } = await createTestSession(user);
  console.info("test_login.session_created");

  // The same cookie Auth.js sets, so pages and routes read this session the
  // same way they read an OAuth one.
  const secure =
    new URL(process.env.AUTH_URL ?? request.url).protocol === "https:";
  const response = NextResponse.json({ expires: expires.toISOString() });
  response.cookies.set({
    name: secure ? "__Secure-authjs.session-token" : "authjs.session-token",
    value: sessionToken,
    maxAge: TEST_SESSION_SECONDS,
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}

function hidden(): never {
  notFound();
}

// Without these, another method would get a 405 and reveal that the route exists.
export const GET = hidden;
export const PUT = hidden;
export const PATCH = hidden;
export const DELETE = hidden;
export const OPTIONS = hidden;
