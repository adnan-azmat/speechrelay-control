import { getDb } from "@/db/client";
import { playgroundAttempts } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { takeAttemptRateLimit } from "@/lib/fleet/rate-limit";
import { getPlaygroundConfig, playgroundCorsHeaders } from "@/lib/playground";

export const runtime = "nodejs";

function disabledOrForbidden(request: Request) {
  const config = getPlaygroundConfig();
  if (!config) return { failure: new Response(null, { status: 404 }) };
  const origin = request.headers.get("origin");
  if (origin && origin !== config.origin) {
    return {
      failure: error("origin_not_allowed", "Origin is not allowed", 403),
    };
  }
  return { config };
}

function clientAddress(request: Request) {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  );
}

function corsHeaders(origin: string) {
  const headers = playgroundCorsHeaders(origin);
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  return headers;
}

function badRequest(message: string, headers: Headers) {
  return Response.json(
    { error: { code: "bad_request", message } },
    { status: 400, headers },
  );
}

export async function OPTIONS(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  if (request.headers.get("origin") !== access.config.origin) {
    return error("origin_not_allowed", "Origin is not allowed", 403);
  }
  return new Response(null, {
    status: 204,
    headers: corsHeaders(access.config.origin),
  });
}

export async function POST(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  const cors = corsHeaders(access.config.origin);
  const rate = takeAttemptRateLimit(clientAddress(request));
  if (!rate.allowed) {
    return Response.json(
      { error: { code: "rate_limited", message: "Too many requests" } },
      {
        status: 429,
        headers: new Headers({
          ...Object.fromEntries(cors),
          "Retry-After": String(rate.retryAfterSeconds),
        }),
      },
    );
  }

  let body: { reason?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return badRequest("Invalid request body", cors);
  }
  if (body.reason !== "fleet_down" && body.reason !== "at_capacity") {
    return badRequest("reason must be fleet_down or at_capacity", cors);
  }

  const user = await getSessionUser(request).catch(() => null);
  await getDb()
    .insert(playgroundAttempts)
    .values({
      reason: body.reason,
      userId: user?.id ?? null,
    });
  console.info("playground_attempt", { reason: body.reason });
  return Response.json({ ok: true }, { headers: cors });
}
