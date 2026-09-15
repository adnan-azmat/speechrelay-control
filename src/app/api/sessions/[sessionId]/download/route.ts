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
  const format = new URL(request.url).searchParams.get("format");
  if (format !== null && format !== "json") {
    return error("bad_request", "Invalid download format", 400);
  }
  // A scoped blob credential is being created; audio download will use a short-lived SAS redirect in a later change.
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
