/**
 * A stored transcript as the reader sees it. The stored lines are the worker's
 * `transcript.final` wire events and, since #268, one `transcript.turn` line
 * per turn of the conversation (pinned by contracts/v1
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
  /** Where its words begin in the recording, when the worker stored it (#271). */
  speech_start_s?: number;
  text: string;
};

type Stored = TranscriptTurn & { type: string; seq: number };

function storedLines(jsonl: string): Stored[] {
  return jsonl.split("\n").flatMap((line, index) => {
    try {
      const event: unknown = JSON.parse(line);
      if (
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        (event.type === "transcript.final" ||
          event.type === "transcript.turn") &&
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
        const speech = number("speech_start_s", Number.NaN);
        return [
          {
            type: event.type,
            speaker: event.speaker,
            start_s: start,
            end_s: number("end_s", start),
            ...(Number.isNaN(speech) ? {} : { speech_start_s: speech }),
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
 * Completed speech in the order it was spoken. A session stored since #268
 * has the playground's own turns, already in spoken order. An older one has
 * finals only: the worker emits a final when a speaker's segment ends, so two
 * people talking at once arrive out of start order, and sorting by start time
 * (then emission order) restores the conversation. Either way one speaker's
 * consecutive lines read as one turn.
 */
export function transcriptTurns(jsonl: string | null): TranscriptTurn[] {
  const lines = storedLines(jsonl ?? "");
  const stored = lines.filter((line) => line.type === "transcript.turn");
  const ordered =
    stored.length > 0
      ? stored
      : lines.sort((a, b) => a.start_s - b.start_s || a.seq - b.seq);
  const turns: TranscriptTurn[] = [];
  for (const { type: _type, seq: _seq, ...line } of ordered) {
    const last = turns.at(-1);
    if (last && last.speaker === line.speaker) {
      last.text = `${last.text} ${line.text}`;
      last.end_s = Math.max(last.end_s, line.end_s);
    } else {
      turns.push(line);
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

/**
 * Where a turn starts in the recording, as shown and as played from. A stored
 * turn's `start_s` is when its words were published, which follows the speech
 * by the partial latency (#271); its words' own start is exact when stored.
 * Grouping keeps using `start_s`/`end_s`, the positions the playground used.
 */
export function turnStart(turn: TranscriptTurn): number {
  return turn.speech_start_s ?? turn.start_s;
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
 * One step of the conversation: a single turn, or, while two or more people
 * talk at once, one lane per speaker in the order they first spoke in the
 * stretch (the playground's result screen, #252, #270).
 */
export type TranscriptBlock = { overlap: boolean; items: TranscriptTurn[] };

export const OVERLAP_LABEL = "Speaking at the same time";

// Play's grouping (`groupTurns` in speechrelay-play `src/lib/transcript.ts`),
// with the same interface choices: turns that follow each other within 1.3 s
// form one stretch; a stretch is shown as lanes only when a speaker comes back
// after someone else spoke; a turn of fifteen or more words stands alone.
// Stored turns carry the positions play groups by, so a saved session splits
// into the same stretches the live one did.
const OVERLAP_GAP_S = 1.3;
const SOLO_TURN_WORDS = 15;

function interleaved(run: readonly TranscriptTurn[]): boolean {
  const earlier = new Set<string>();
  for (let index = 2; index < run.length; index++) {
    earlier.add(run[index - 2]!.speaker);
    const speaker = run[index]!.speaker;
    if (speaker !== run[index - 1]!.speaker && earlier.has(speaker))
      return true;
  }
  return false;
}

function lanes(run: TranscriptTurn[]): TranscriptTurn[] {
  const bySpeaker = new Map<string, TranscriptTurn>();
  for (const turn of run) {
    const lane = bySpeaker.get(turn.speaker);
    if (lane) {
      lane.text = `${lane.text} ${turn.text}`;
      lane.end_s = turn.end_s;
    } else bySpeaker.set(turn.speaker, { ...turn });
  }
  return [...bySpeaker.values()];
}

/** Turns grouped as the playground shows them; untimed turns stay single. */
export function conversationBlocks(turns: TranscriptTurn[]): TranscriptBlock[] {
  if (!turnsAreTimed(turns))
    return turns.map((turn) => ({ overlap: false, items: [turn] }));
  const blocks: TranscriptBlock[] = [];
  let run: TranscriptTurn[] = [];
  const flush = () => {
    if (interleaved(run)) blocks.push({ overlap: true, items: lanes(run) });
    else for (const turn of run) blocks.push({ overlap: false, items: [turn] });
    run = [];
  };
  for (const turn of turns) {
    const solo = turn.text.split(/\s+/).length >= SOLO_TURN_WORDS;
    const last = run.at(-1);
    if (last && (solo || turn.start_s - last.end_s > OVERLAP_GAP_S)) flush();
    if (solo) blocks.push({ overlap: false, items: [turn] });
    else run.push(turn);
  }
  flush();
  return blocks;
}

/**
 * The text download: one block per turn, the speaker and where it starts in
 * the recording, then what they said; blocks are separated by a blank line,
 * and people talking at once follow one "Speaking at the same time:" line, as
 * in the playground's own download.
 */
export function transcriptText(jsonl: string | null): string {
  const turns = transcriptTurns(jsonl);
  const timed = turnsAreTimed(turns);
  const turnText = (turn: TranscriptTurn) =>
    `${speakerName(turn.speaker)}${timed ? ` (${clockLabel(turnStart(turn))})` : ""}\n${turn.text}`;
  return conversationBlocks(turns)
    .map((block) =>
      block.overlap
        ? [`${OVERLAP_LABEL}:`, ...block.items.map(turnText)].join("\n")
        : turnText(block.items[0]!),
    )
    .join("\n\n");
}
