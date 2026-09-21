import { siteHref } from "@/design/sites";
import { apiAccessWaitlist } from "@/db/schema";
import { getDb } from "@/db/client";
import { corsHeaders, error } from "@/lib/http";
import { clientAddress, takeRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SOURCE = "api_access_waitlist";
const MAX_NAME = 200;
const MAX_ORGANIZATION = 200;
// The marketing site is the only page with the form. The origin comes from the
// shared site list, the same constant the sign-in redirect allowlist uses, so
// a second copy cannot drift.
const ALLOWED_ORIGIN = new URL(siteHref("www")).origin;

/* CORS is a browser rule and is decided before any work: a browser on another
   origin gets no readable answer and cannot spend the rate budget, while a
   non-browser caller (curl, a script) sends no origin and needs no headers.
   The 429 exposes Retry-After because a cross-origin fetch cannot read it
   otherwise. */
function originHeaders(request: Request): Headers | Response {
  const origin = request.headers.get("origin");
  if (origin === null) return new Headers();
  if (origin !== ALLOWED_ORIGIN)
    return error("origin_not_allowed", "Origin is not allowed", 403);
  return corsHeaders(origin);
}

export async function OPTIONS(request: Request) {
  const headers = originHeaders(request);
  if (headers instanceof Response) return headers;
  if (request.headers.get("origin") === null)
    return error("origin_not_allowed", "Origin is not allowed", 403);
  return new Response(null, { status: 204, headers });
}

export async function POST(request: Request) {
  const cors = originHeaders(request);
  if (cors instanceof Response) return cors;
  const badRequest = (code: string, message: string) =>
    error(code, message, 400, cors);

  const rate = await takeRateLimit("waitlist", clientAddress(request));
  if (!rate.allowed) {
    const headers = new Headers(cors);
    headers.set("Retry-After", String(rate.retryAfterSeconds));
    headers.set("Access-Control-Expose-Headers", "Retry-After");
    return error("rate_limited", "Too many requests", 429, headers);
  }

  let body: {
    email?: unknown;
    name?: unknown;
    organization?: unknown;
    companyOrUseCase?: unknown;
    needsFourSpeakers?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return badRequest("bad_request", "Invalid request body");
  }
  const email =
    typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email))
    return badRequest("invalid_email", "A valid email is required");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return badRequest("invalid_name", "A name is required");
  if (name.length > MAX_NAME)
    return badRequest(
      "bad_request",
      `name must be at most ${MAX_NAME} characters`,
    );
  if (
    body.organization !== undefined &&
    (typeof body.organization !== "string" ||
      body.organization.trim().length > MAX_ORGANIZATION)
  ) {
    return badRequest(
      "bad_request",
      `organization must be at most ${MAX_ORGANIZATION} characters`,
    );
  }
  if (
    body.companyOrUseCase !== undefined &&
    (typeof body.companyOrUseCase !== "string" ||
      body.companyOrUseCase.length > 2_000)
  ) {
    return badRequest(
      "bad_request",
      "companyOrUseCase must be at most 2000 characters",
    );
  }
  if (
    body.needsFourSpeakers !== undefined &&
    typeof body.needsFourSpeakers !== "boolean"
  ) {
    return badRequest("bad_request", "needsFourSpeakers must be a boolean");
  }

  const organization =
    typeof body.organization === "string"
      ? body.organization.trim() || null
      : null;
  const companyOrUseCase = body.companyOrUseCase?.trim() || null;
  const needsFourSpeakers = body.needsFourSpeakers ?? false;
  await getDb()
    .insert(apiAccessWaitlist)
    .values({
      email,
      name,
      organization,
      companyOrUseCase,
      needsFourSpeakers,
      source: SOURCE,
    })
    .onConflictDoUpdate({
      target: apiAccessWaitlist.email,
      set: {
        name,
        organization,
        companyOrUseCase,
        needsFourSpeakers,
        source: SOURCE,
        updatedAt: new Date(),
      },
    });
  console.info("waitlist_signup", { count: 1 });
  return Response.json({ ok: true }, { headers: cors });
}
