import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
import { getSessionAudioUrl, getSessionTranscript } from "@/lib/sessions";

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
  // This is the published download format.
  const transcript = transcriptJsonl
    .split("\n")
    .flatMap((line) => {
      try {
        const event: unknown = JSON.parse(line);
        if (
          typeof event === "object" &&
          event !== null &&
          // Stored lines are the worker's wire events, pinned by
          // contracts/v1 stored_transcript_lines (#102).
          "type" in event &&
          event.type === "transcript.final" &&
          "speaker" in event &&
          "text" in event &&
          typeof event.speaker === "string" &&
          typeof event.text === "string"
        ) {
          return [`${event.speaker}: ${event.text}`];
        }
      } catch {
        // A partially written line must not prevent downloading completed speech.
      }
      return [];
    })
    .join("\n");
  return new Response(transcript, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${session.session_id}.txt"`,
    },
  });
}
