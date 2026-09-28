import { describe, expect, it } from "vitest";
import {
  clockLabel,
  speakerName,
  transcriptText,
  transcriptTurns,
} from "@/lib/transcript";

const final = (speaker: string, start_s: number, text: string, seq: number) =>
  JSON.stringify({
    type: "transcript.final",
    speaker,
    start_s,
    end_s: start_s + 1,
    text,
    seq,
  });

describe("stored transcript turns (#267)", () => {
  it("restores spoken order when overlapping speech was emitted out of order", () => {
    // Speaker 2 started first but finished last, so its final was emitted last.
    const jsonl = [
      final("speaker_0", 2, "second", 0),
      final("speaker_1", 0.5, "first", 1),
      final("speaker_0", 4, "third", 2),
    ].join("\n");
    expect(
      transcriptTurns(jsonl).map(({ speaker, text }) => [speaker, text]),
    ).toEqual([
      ["speaker_1", "first"],
      ["speaker_0", "second third"],
    ]);
  });

  it("skips partial lines, other events and empty text without failing", () => {
    const jsonl = [
      '{"type":"transcript.partial","speaker":"speaker_0","text":"x"}',
      final("speaker_0", 0, "kept", 0),
      final("speaker_1", 1, "   ", 1),
      '{"type":"transcript.final","speaker":"speaker_1","te',
    ].join("\n");
    expect(transcriptTurns(jsonl)).toHaveLength(1);
    expect(transcriptTurns(null)).toEqual([]);
  });

  it("names speakers as the playground does and never shows a wire id", () => {
    expect(speakerName("speaker_0")).toBe("Speaker 1");
    expect(speakerName("speaker_7")).toBe("Speaker 8");
    expect(speakerName("unknown")).toBe("Unknown speaker");
    const text = transcriptText(
      [final("speaker_0", 65, "a", 0), final("unknown", 3725, "b", 1)].join(
        "\n",
      ),
    );
    expect(text).toBe("Speaker 1 (1:05)\na\n\nUnknown speaker (1:02:05)\nb");
    expect(clockLabel(7.9)).toBe("0:07");
  });

  it("gives no times when every turn spans the session, as HEAT4 stores them", () => {
    // Live 2026-09-28: one final per speaker, start_s 0, end_s the length.
    const text = transcriptText(
      [
        JSON.stringify({
          type: "transcript.final",
          speaker: "speaker_1",
          start_s: 0,
          end_s: 50,
          text: "b",
          seq: 76,
        }),
        JSON.stringify({
          type: "transcript.final",
          speaker: "speaker_0",
          start_s: 0,
          end_s: 50,
          text: "a",
          seq: 75,
        }),
      ].join("\n"),
    );
    expect(text).toBe("Speaker 1\na\n\nSpeaker 2\nb");
  });
});
