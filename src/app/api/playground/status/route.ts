import { error } from "@/lib/http";
import { getFleetStatus } from "@/lib/fleet/status";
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

function corsHeaders(origin: string) {
  const headers = playgroundCorsHeaders(origin);
  headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  return headers;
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

export async function GET(request: Request) {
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
  const status = await getFleetStatus();
  const headers = corsHeaders(access.config.origin);
  headers.set("Cache-Control", "no-store");
  return Response.json(
    { fleet: status.fleet, checked_at: status.checkedAt.toISOString() },
    { headers },
  );
}
