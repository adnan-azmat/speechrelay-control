import { getSessionUser } from "@/lib/auth/session";
import {
  playgroundErasureStatus,
  requestPlaygroundErasure,
} from "@/lib/content-deletion";
import { error } from "@/lib/http";
import { requestOriginFailure } from "@/lib/request-origin";

export const runtime = "nodejs";

// Erases the caller's playground history. "pending" means content is hidden
// and physical deletion is still being retried or awaiting late uploads.
export async function POST(request: Request) {
  const originFailure = requestOriginFailure(request);
  if (originFailure) return originFailure;
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  return Response.json(await requestPlaygroundErasure(user.id), {
    status: 202,
  });
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  return Response.json(await playgroundErasureStatus(user.id));
}
