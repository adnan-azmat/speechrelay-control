import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { requestOriginFailure } from "@/lib/request-origin";
import { deleteSession, getSession } from "@/lib/sessions";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  const { sessionId } = await params;
  const session = await getSession(user.id, sessionId);
  if (!session) return error("not_found", "Session not found", 404);
  return Response.json(session);
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const originFailure = requestOriginFailure(request);
  if (originFailure) return originFailure;
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  const { sessionId } = await params;
  const session = await deleteSession(user.id, sessionId);
  if (!session) return error("not_found", "Session not found", 404);
  return new Response(null, { status: 204 });
}
