import { apiAccessWaitlist } from "@/db/schema";
import { getDb } from "@/db/client";
import { error } from "@/lib/http";
import { takeWaitlistRateLimit } from "@/lib/waitlist/rate-limit";

export const runtime = "nodejs";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SOURCE = "api_access_waitlist";

function clientAddress(request: Request) {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  );
}

export async function POST(request: Request) {
  const rate = takeWaitlistRateLimit(clientAddress(request));
  if (!rate.allowed) {
    return Response.json(
      { error: { code: "rate_limited", message: "Too many requests" } },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  let body: {
    email?: unknown;
    companyOrUseCase?: unknown;
    needsFourSpeakers?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return error("bad_request", "Invalid request body", 400);
  }
  const email =
    typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email))
    return error("invalid_email", "A valid email is required", 400);
  if (
    body.companyOrUseCase !== undefined &&
    (typeof body.companyOrUseCase !== "string" ||
      body.companyOrUseCase.length > 2_000)
  ) {
    return error(
      "bad_request",
      "companyOrUseCase must be at most 2000 characters",
      400,
    );
  }
  if (
    body.needsFourSpeakers !== undefined &&
    typeof body.needsFourSpeakers !== "boolean"
  ) {
    return error("bad_request", "needsFourSpeakers must be a boolean", 400);
  }

  const companyOrUseCase = body.companyOrUseCase?.trim() || null;
  const needsFourSpeakers = body.needsFourSpeakers ?? false;
  await getDb()
    .insert(apiAccessWaitlist)
    .values({ email, companyOrUseCase, needsFourSpeakers, source: SOURCE })
    .onConflictDoUpdate({
      target: apiAccessWaitlist.email,
      set: {
        companyOrUseCase,
        needsFourSpeakers,
        source: SOURCE,
        updatedAt: new Date(),
      },
    });
  console.info("waitlist_signup", { count: 1 });
  return Response.json({ ok: true });
}
