/**
 * The published text form of a stored transcript: one `speaker: text` line per
 * completed `transcript.final` event, which is what a download and the
 * in-page transcript both show. A partially written line is skipped rather
 * than failing the read, and no line is ever rendered as HTML.
 */
export function transcriptText(jsonl: string): string {
  return jsonl
    .split("\n")
    .flatMap((line) => {
      try {
        const event: unknown = JSON.parse(line);
        if (
          typeof event === "object" &&
          event !== null &&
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
        // A partially written line must not prevent reading completed speech.
      }
      return [];
    })
    .join("\n");
}
