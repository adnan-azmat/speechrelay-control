import { describe, expect, it } from "vitest";
import {
  clockLabel,
  conversationBlocks,
  speakerName,
  transcriptText,
  turnStart,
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

const turn = (
  speaker: string,
  start_s: number,
  text: string,
  end_s = start_s,
) => JSON.stringify({ type: "transcript.turn", speaker, start_s, end_s, text });

describe("stored turns and overlap (#268, #270)", () => {
  it("prefers the stored turns, in stored order, over the finals", () => {
    const jsonl = [
      final("speaker_0", 0, "a b", 0),
      final("speaker_1", 0, "c", 1),
      turn("speaker_1", 0.6, "c"),
      turn("speaker_0", 3, "a b"),
    ].join("\n");
    expect(
      transcriptTurns(jsonl).map(({ speaker, text }) => [speaker, text]),
    ).toEqual([
      ["speaker_1", "c"],
      ["speaker_0", "a b"],
    ]);
  });

  it("shows a plain exchange as turns and interleaved speech as lanes", () => {
    const blocks = conversationBlocks(
      transcriptTurns(
        [
          turn("speaker_0", 1, "hello"),
          turn("speaker_1", 2, "hi there"),
          // Past the 1.3 s gap: a new stretch where both talk at once.
          turn("speaker_0", 5, "so"),
          turn("speaker_1", 5.6, "wait"),
          turn("speaker_0", 6.2, "anyway", 6.8),
        ].join("\n"),
      ),
    );
    expect(
      blocks.map((block) => [
        block.overlap,
        block.items.map((item) => `${item.speaker}:${item.text}`),
      ]),
    ).toEqual([
      [false, ["speaker_0:hello"]],
      [false, ["speaker_1:hi there"]],
      [true, ["speaker_0:so anyway", "speaker_1:wait"]],
    ]);
    expect(blocks[2]!.items[0]).toMatchObject({ start_s: 5, end_s: 6.8 });
  });

  it("keeps a long turn on its own inside a busy stretch", () => {
    const long = Array.from({ length: 15 }, (_, index) => `w${index}`).join(
      " ",
    );
    const blocks = conversationBlocks(
      transcriptTurns(
        [
          turn("speaker_0", 1, "a"),
          turn("speaker_1", 1.5, "b"),
          turn("speaker_0", 2, long),
          turn("speaker_1", 2.5, "c"),
        ].join("\n"),
      ),
    );
    expect(blocks.map((block) => block.overlap)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("writes an overlapping stretch into the download as the playground does", () => {
    const text = transcriptText(
      [
        turn("speaker_0", 65, "a"),
        turn("speaker_1", 65.5, "b"),
        turn("speaker_0", 66, "c"),
      ].join("\n"),
    );
    expect(text).toBe(
      "Speaking at the same time:\nSpeaker 1 (1:05)\na c\nSpeaker 2 (1:05)\nb",
    );
  });
});

describe("where a turn starts in the recording (#271, #272)", () => {
  const spoken = (
    speaker: string,
    start_s: number,
    speech: number,
    text: string,
  ) =>
    JSON.stringify({
      type: "transcript.turn",
      speaker,
      start_s,
      end_s: start_s,
      speech_start_s: speech,
      text,
    });

  it("is the words' own start when stored, else the published position", () => {
    const turns = transcriptTurns(
      [
        spoken("speaker_0", 66.2, 64.9, "so"),
        // Consecutive lines of one speaker read as one turn from its first word.
        spoken("speaker_0", 67, 66.5, "anyway"),
        turn("speaker_1", 70, "older line"),
      ].join("\n"),
    );
    expect(turns.map(turnStart)).toEqual([64.9, 70]);
    // Grouping still uses the published positions the playground used.
    expect(turns[0]).toMatchObject({ start_s: 66.2, end_s: 67 });
  });

  it("puts the words' start in the download", () => {
    expect(transcriptText(spoken("speaker_0", 66.2, 64.9, "so"))).toBe(
      "Speaker 1 (1:04)\nso",
    );
  });
});
