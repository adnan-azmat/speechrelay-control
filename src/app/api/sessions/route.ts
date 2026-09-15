import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { decodeHistoryCursor, listSessions } from "@/lib/sessions";
import { syncSessionsForUser } from "@/lib/session-sync";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  const cursorParam = new URL(request.url).searchParams.get("cursor");
  const cursor = cursorParam === null ? null : decodeHistoryCursor(cursorParam);
  if (cursorParam !== null && cursor === null) {
    return error("bad_request", "Invalid cursor", 400);
  }
  const sync = await syncSessionsForUser(user.id);
  const page = await listSessions(user.id, cursor);
  return Response.json({
    sessions: page.sessions,
    next_cursor: page.nextCursor,
    sync: sync.status,
  });
}
