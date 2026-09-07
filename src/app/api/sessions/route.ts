import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { listSessions } from "@/lib/sessions";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  return Response.json({ sessions: await listSessions(user.id) });
}
