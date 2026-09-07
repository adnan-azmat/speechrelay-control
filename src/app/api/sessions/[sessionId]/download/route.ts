import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { getSessionTranscript } from "@/lib/sessions";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  const { sessionId } = await params;
  const session = await getSessionTranscript(user.id, sessionId);
  if (!session) return error("not_found", "Session not found", 404);
  // The download is transcript-only today. The audio lives in Azure Blob
  // Storage and this application has no blob credential; giving it one is an
  // infrastructure decision nobody has made yet.
  return new Response(session.transcript_text ?? "", {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${session.session_id}.txt"`,
    },
  });
}
