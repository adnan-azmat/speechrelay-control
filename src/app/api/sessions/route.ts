import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { decodeHistoryCursor, listSessions } from "@/lib/sessions";
import { contentBlobClientFromEnv } from "@/lib/content-blob";
import { legacySync, syncSessionsForUser } from "@/lib/session-sync";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  const cursorParam = new URL(request.url).searchParams.get("cursor");
  const cursor = cursorParam === null ? null : decodeHistoryCursor(cursorParam);
  if (cursorParam !== null && cursor === null) {
    return error("bad_request", "Invalid cursor", 400);
  }
  // A client that goes away stops the scan at its next checkpoint.
  const sync = await syncSessionsForUser(user.id, contentBlobClientFromEnv(), {
    signal: request.signal,
  });
  const page = await listSessions(user.id, cursor);
  return Response.json({
    sessions: page.sessions,
    next_cursor: page.nextCursor,
    sync: legacySync(sync),
    sync_progress: sync,
  });
}
