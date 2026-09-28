/**
 * A stored transcript as the reader sees it. The stored lines are the worker's
 * `transcript.final` wire events (pinned by contracts/v1
 * stored_transcript_lines, #102); the detail page, the history panel and the
 * text download all read them through `transcriptTurns`, so every surface
 * names speakers and orders speech the same way. A partially written line is
 * skipped rather than failing the read, and no line is ever rendered as HTML.
 */
export type TranscriptTurn = {
  /** The worker's speaker id, e.g. `speaker_0` or `unknown`. */
  speaker: string;
  start_s: number;
  end_s: number;
  text: string;
};

type Final = TranscriptTurn & { seq: number };

function finals(jsonl: string): Final[] {
  return jsonl.split("\n").flatMap((line, index) => {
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
        typeof event.text === "string" &&
        event.text.trim() !== ""
      ) {
        const number = (key: string, fallback: number) => {
          const value = (event as Record<string, unknown>)[key];
          return typeof value === "number" && Number.isFinite(value)
            ? value
            : fallback;
        };
        const start = number("start_s", 0);
        return [
          {
            speaker: event.speaker,
            start_s: start,
            end_s: number("end_s", start),
            text: event.text.trim(),
            seq: number("seq", index),
          },
        ];
      }
    } catch {
      // A partially written line must not prevent reading completed speech.
    }
    return [];
  });
}

/**
 * Completed speech in the order it was spoken. The worker emits a final when a
 * speaker's segment ends, so two people talking at once arrive out of start
 * order; sorting by start time (then emission order) restores the
 * conversation, and one speaker's consecutive finals read as one turn.
 */
export function transcriptTurns(jsonl: string | null): TranscriptTurn[] {
  const ordered = finals(jsonl ?? "").sort(
    (a, b) => a.start_s - b.start_s || a.seq - b.seq,
  );
  const turns: TranscriptTurn[] = [];
  for (const { seq: _seq, ...final } of ordered) {
    const last = turns.at(-1);
    if (last && last.speaker === final.speaker) {
      last.text = `${last.text} ${final.text}`;
      last.end_s = Math.max(last.end_s, final.end_s);
    } else {
      turns.push(final);
    }
  }
  return turns;
}

/**
 * Whether the turns say where in the recording each one starts. HEAT4 stores
 * one final per speaker spanning the whole session (start 0, #267), so a
 * time on each would read "0:00" everywhere and mean nothing.
 */
export function turnsAreTimed(turns: TranscriptTurn[]): boolean {
  return turns.some((turn) => turn.start_s > 0);
}

/** The playground's names: `speaker_0` is "Speaker 1" (play `speakerName`). */
export function speakerName(speaker: string): string {
  if (speaker === "unknown") return "Unknown speaker";
  const slot = /^speaker_(\d+)$/.exec(speaker);
  return slot ? `Speaker ${Number(slot[1]) + 1}` : speaker;
}

/** Which of the eight speaker colours a speaker takes; null is neutral. */
export function speakerSlot(speaker: string): number | null {
  const slot = /^speaker_(\d+)$/.exec(speaker);
  return slot ? Number(slot[1]) % 8 : null;
}

/** A position in the recording: `0:07`, `12:30`, `1:02:05`. */
export function clockLabel(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * The text download: one block per turn, the speaker and where it starts in
 * the recording, then what they said; blocks are separated by a blank line,
 * as in the playground's own download.
 */
export function transcriptText(jsonl: string | null): string {
  const turns = transcriptTurns(jsonl);
  const timed = turnsAreTimed(turns);
  return turns
    .map(
      (turn) =>
        `${speakerName(turn.speaker)}${timed ? ` (${clockLabel(turn.start_s)})` : ""}\n${turn.text}`,
    )
    .join("\n\n");
}
