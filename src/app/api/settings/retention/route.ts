import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { isRetentionChoice } from "@/lib/retention";
import { requestOriginFailure } from "@/lib/request-origin";
import {
  getPlaygroundRetention,
  listProjectRetentions,
  setPlaygroundRetention,
  setProjectRetention,
} from "@/lib/settings";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  const [playground_retention_seconds, projects] = await Promise.all([
    getPlaygroundRetention(user.id),
    listProjectRetentions(user.id),
  ]);
  return Response.json({ playground_retention_seconds, projects });
}

export async function PUT(request: Request) {
  const originFailure = requestOriginFailure(request);
  if (originFailure) return originFailure;
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error("bad_request", "Invalid JSON", 400);
  }
  if (!isRequestBody(body)) {
    return error("bad_request", "Invalid retention setting", 400);
  }
  if (body.surface === "playground") {
    const retention_seconds = await setPlaygroundRetention(
      user.id,
      body.retention_seconds,
    );
    if (retention_seconds === null) {
      return error("not_found", "Settings not found", 404);
    }
    return Response.json({ surface: body.surface, retention_seconds });
  }
  const retention_seconds = await setProjectRetention(
    user.id,
    body.project_id,
    body.retention_seconds,
  );
  if (retention_seconds === null) {
    return error("not_found", "Project not found", 404);
  }
  return Response.json({
    surface: body.surface,
    project_id: body.project_id,
    retention_seconds,
  });
}

function isRequestBody(
  body: unknown,
): body is
  | { surface: "playground"; retention_seconds: number }
  | { surface: "api"; project_id: string; retention_seconds: number } {
  if (!body || typeof body !== "object") return false;
  const value = body as Record<string, unknown>;
  if (!isRetentionChoice(value.retention_seconds)) return false;
  if (value.surface === "playground") return true;
  return value.surface === "api" && typeof value.project_id === "string";
}
