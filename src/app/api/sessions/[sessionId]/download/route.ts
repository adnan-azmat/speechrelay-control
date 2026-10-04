import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { getSessionAudioUrl, getSessionTranscript } from "@/lib/sessions";
import { transcriptText } from "@/lib/transcript";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Sign in required", 401);
  const { sessionId } = await params;
  const format = new URL(request.url).searchParams.get("format");
  if (format === "audio") {
    const audio = await getSessionAudioUrl(user.id, sessionId);
    if (audio.status === "not_found") {
      return error("not_found", "Session not found", 404);
    }
    if (audio.status === "unavailable") {
      return error("unavailable", "Audio download is unavailable", 503);
    }
    // Audio is never proxied through this app. The signed URL must not be
    // cached or leak through a Referer.
    if (new URL(request.url).searchParams.get("link") === "1") {
      // The dashboard's download link asks for the URL as data, so a failure
      // above is a status it can explain instead of a page replaced by JSON
      // (#299). Same single-blob, 60-second link as the redirect.
      return Response.json(
        { url: audio.url },
        {
          headers: {
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
          },
        },
      );
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: audio.url,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  const session = await getSessionTranscript(user.id, sessionId);
  if (!session) return error("not_found", "Session not found", 404);
  if (format !== null && format !== "json") {
    return error("bad_request", "Invalid download format", 400);
  }
  const transcriptJsonl = session.transcript_jsonl ?? "";
  if (format === "json") {
    return new Response(transcriptJsonl, {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Content-Disposition": `attachment; filename="${session.session_id}.jsonl"`,
      },
    });
  }
  // Stored lines are the worker's wire events, pinned by
  // contracts/v1 stored_transcript_lines (#102).
  return new Response(transcriptText(transcriptJsonl), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${session.session_id}.txt"`,
    },
  });
}
