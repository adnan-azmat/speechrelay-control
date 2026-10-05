import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryPanel } from "@/app/dashboard/history-panel";
import { SessionDetail } from "@/app/dashboard/sessions/[sessionId]/session-detail";
import {
  accounts,
  memberships,
  organizations,
  projects,
  storedSessions,
  users,
} from "@/db/schema";
import { loadSessionDetail } from "@/lib/dashboard/data";
import { transcriptTurns } from "@/lib/transcript";
import type { HistoryResult, SessionDetailView } from "@/lib/dashboard/types";
import { freshDb } from "./helpers/db";

// Lines written by the worker's content recorder, pinned by the supplier
// contract so this test cannot drift from what the worker stores (#102).
const storedLines = (
  JSON.parse(
    readFileSync(
      join(process.cwd(), "contracts", "v1", "speechrelay-contracts.json"),
      "utf8",
    ),
  ) as { examples: { stored_transcript_lines: string[] } }
).examples.stored_transcript_lines;
const storedJsonl = storedLines.join("\n");

const session: SessionDetailView = {
  session_id: "a-playground",
  mode: "mt_asr",
  started_at: "2026-09-07T03:00:00.000Z",
  ended_at: "2026-09-07T03:01:30.000Z",
  audio_seconds: 90,
  retention_seconds: 2592000,
  expires_at: null,
  has_audio: true,
  source: "The playground",
  transcript_status: "stored",
  turns: transcriptTurns(storedJsonl),
};

describe("session detail page", () => {
  // #312 and #315: when it stops being available sits with the downloads,
  // and Back returns to this recording's row.
  it("says when the recording stops being available and leads back to its row", () => {
    const markup = renderToStaticMarkup(
      <SessionDetail
        session={{ ...session, expires_at: "2026-10-07T03:00:00.000Z" }}
      />,
    );
    expect(markup).toMatch(
      /Available until <time dateTime="2026-10-07T03:00:00\.000Z">/,
    );
    expect(markup).toContain(
      'href="/dashboard/sessions#recording-a-playground"',
    );
    expect(renderToStaticMarkup(<SessionDetail session={session} />)).toContain(
      "Kept for 30 days after it ran.",
    );
  });

  it("shows the session's facts in plain words and never the wire mode name", () => {
    const markup = renderToStaticMarkup(<SessionDetail session={session} />);
    expect(markup).toContain("The playground");
    expect(markup).toContain("Overlapping speech");
    expect(markup).toContain("1 minute 30 seconds of audio, 2 speakers.");
    expect(markup).toContain("30 days after it ran");
    expect(markup).toMatch(/dateTime="2026-09-07T03:00:00\.000Z"/);
    // The internal mode token and any key material stay out of the page.
    expect(markup).not.toContain("mt_asr");
    expect(markup).not.toContain("audio_blob_path");
    // No third-party asset of any kind.
    expect(markup).not.toContain("<img");
    expect(markup).not.toMatch(/https?:\/\//);
  });

  it("shows the stored transcript as named speaker turns, never wire names (#267)", () => {
    const markup = renderToStaticMarkup(<SessionDetail session={session} />);
    // Each turn: the speaker's mark, name and start time, then the words.
    // The pinned session is one overlapping stretch, so it shows as lanes.
    expect(markup).toMatch(
      /Speaking at the same time.*<ul class="[^"]*lanes[^"]*"><li class="[^"]*turn[^"]*" data-speaker="0">.*Speaker 1.*0:00.*<p>Hello there\. Good to see you\. How was it\?<\/p>.*data-speaker="1">.*Speaker 2.*0:01.*<p>Hi, how are you\?<\/p>/,
    );
    expect(markup).not.toContain("speaker_0");
    // Deletion is offered on the page, behind a confirmation.
    expect(markup).toContain("Delete recording");
    expect(markup).not.toContain("Delete permanently");
  });

  it("makes each timed turn's time play the recording from there (#272)", () => {
    const buttons = (view: SessionDetailView) =>
      [
        ...renderToStaticMarkup(<SessionDetail session={view} />).matchAll(
          /<button type="button"[^>]*aria-label="(Play from [^"]*)"/g,
        ),
      ].map((match) => match[1]);
    // The pinned turns start at the words' own times, 0.08 s and 1.4 s.
    expect(buttons(session)).toEqual([
      "Play from 0:00, Speaker 1",
      "Play from 0:01, Speaker 2",
    ]);
    // Nothing to play: the time stays text.
    const silent = renderToStaticMarkup(
      <SessionDetail session={{ ...session, has_audio: false }} />,
    );
    expect(silent).not.toContain("Play from");
    expect(silent).toMatch(/at <\/span>0:00/);
    // HEAT4 finals stored before #268 carry no position: no time, no control.
    const untimed = transcriptTurns(
      storedLines
        .filter((line) => line.includes('"transcript.final"'))
        .join("\n"),
    );
    expect(buttons({ ...session, turns: untimed })).toEqual([]);
  });

  it("escapes stored words rather than rendering them as markup", () => {
    const hostile = transcriptTurns(
      JSON.stringify({
        type: "transcript.final",
        speaker: "speaker_0",
        start_s: 0,
        end_s: 1,
        text: "<img src=x onerror=alert(1)>",
      }),
    );
    const markup = renderToStaticMarkup(
      <SessionDetail session={{ ...session, turns: hostile }} />,
    );
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup).not.toContain("<img");
  });

  it("offers an in-page player and downloads when audio is stored", () => {
    const markup = renderToStaticMarkup(<SessionDetail session={session} />);
    expect(markup).toContain("<audio");
    expect(markup).toContain(
      "/api/sessions/a-playground/download?format=audio",
    );
    expect(markup).toContain('href="/api/sessions/a-playground/download"');
    expect(markup).toContain(
      'href="/api/sessions/a-playground/download?format=json"',
    );
    expect(markup).not.toContain("No audio is stored");
  });

  it("says why when no audio object is present", () => {
    const markup = renderToStaticMarkup(
      <SessionDetail
        session={{
          ...session,
          has_audio: false,
          transcript_status: "none",
          turns: [],
        }}
      />,
    );
    expect(markup).not.toContain("<audio");
    expect(markup).toContain(
      "No audio is stored for this session, so there is nothing to play or download.",
    );
    expect(markup).toContain("No transcript was stored for this session.");
    expect(markup).toContain("Nothing is stored for this session to download.");
    expect(markup).not.toContain("/download");
  });

  it("distinguishes an empty transcript from a missing one", () => {
    const empty = renderToStaticMarkup(
      <SessionDetail
        session={{ ...session, transcript_status: "empty", turns: [] }}
      />,
    );
    expect(empty).toContain(
      "A transcript was stored, but it has no completed speech.",
    );
    expect(empty).toContain("?format=json");
  });

  it("makes each history row open its session", () => {
    const history: HistoryResult = {
      ok: true,
      sync: "complete",
      syncProgress: { status: "complete", inserted: 0 },
      nextCursor: null,
      sessions: [
        {
          session_id: "a-playground",
          mode: "mt_asr",
          started_at: "2026-09-07T03:00:00.000Z",
          audio_seconds: 90,
          retention_seconds: 2592000,
        },
      ],
    };
    const markup = renderToStaticMarkup(
      <HistoryPanel storageLive initialHistory={history} />,
    );
    expect(markup).toContain('href="/dashboard/sessions/a-playground"');
    expect(markup).not.toContain("mt_asr");
  });
});

describe("session detail loader", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
  });

  async function seed() {
    const { db } = await freshDb();
    await db.insert(users).values([
      { id: "user-a", email: "detail-a@example.test" },
      { id: "user-b", email: "detail-b@example.test" },
    ]);
    await db.insert(accounts).values([
      {
        userId: "user-a",
        type: "oauth",
        provider: "github",
        providerAccountId: "account-a",
      },
      {
        userId: "user-b",
        type: "oauth",
        provider: "github",
        providerAccountId: "account-b",
      },
    ]);
    const [organization] = await db
      .insert(organizations)
      .values({ name: "Detail Org", slug: "detail-org" })
      .returning();
    if (!organization) throw new Error("seed organization");
    const [project] = await db
      .insert(projects)
      .values({
        organizationId: organization.id,
        name: "Detail Project",
        slug: "detail-project",
        // API retention defaults Off, which would hide the row; the API
        // session in this fixture needs a live window like a real one.
        contentRetentionSeconds: 604800,
      })
      .returning();
    if (!project) throw new Error("seed project");
    await db.insert(memberships).values({
      organizationId: organization.id,
      userId: "user-a",
      role: "member",
    });
    await db.insert(storedSessions).values([
      {
        sessionId: "a-playground",
        surface: "playground",
        keyId: "worker-key",
        provider: "github",
        providerAccountId: "account-a",
        mode: "mt_asr",
        startedAt: new Date("2026-09-07T03:00:00.000Z"),
        endedAt: new Date("2026-09-07T03:01:30.000Z"),
        audioSeconds: 90,
        audioBlobPath: "content/v1/30d/worker-key/a-playground/audio.wav",
        transcriptJsonl: storedJsonl,
        retentionSeconds: 2592000,
        expiresAt: new Date("2026-10-07T03:00:00.000Z"),
      },
      {
        sessionId: "a-project",
        surface: "api",
        keyId: "worker-key",
        projectId: project.id,
        mode: "mt_asr",
        startedAt: new Date("2026-09-07T02:00:00.000Z"),
        endedAt: new Date("2026-09-07T02:01:00.000Z"),
        audioSeconds: 60,
        audioBlobPath: null,
        transcriptJsonl: null,
        retentionSeconds: 2592000,
        expiresAt: new Date("2026-10-07T02:00:00.000Z"),
      },
    ]);
    return db;
  }

  it("resolves the source, audio presence and transcript state for the owner", async () => {
    await seed();
    await expect(
      loadSessionDetail("user-a", "a-playground"),
    ).resolves.toMatchObject({
      session_id: "a-playground",
      source: "The playground",
      expires_at: "2026-10-07T03:00:00.000Z",
      has_audio: true,
      transcript_status: "stored",
      // The stored turns (#268), in spoken order.
      turns: [
        {
          speaker: "speaker_0",
          text: "Hello there. Good to see you.",
          start_s: 0.64,
        },
        { speaker: "speaker_1", text: "Hi,", start_s: 1.92 },
        { speaker: "speaker_0", text: "How" },
        { speaker: "speaker_1", text: "how are" },
        { speaker: "speaker_0", text: "was it?" },
        { speaker: "speaker_1", text: "you?" },
      ],
    });
    await expect(
      loadSessionDetail("user-a", "a-project"),
    ).resolves.toMatchObject({
      session_id: "a-project",
      source: "Detail Project",
      // The project now keeps 7 days, which shortens the stored 30 (#312).
      expires_at: "2026-09-14T02:00:00.000Z",
      has_audio: false,
      transcript_status: "none",
    });
  });

  it("returns one answer for another account's session and an unknown one", async () => {
    await seed();
    await expect(
      loadSessionDetail("user-b", "a-playground"),
    ).resolves.toBeNull();
    await expect(loadSessionDetail("user-a", "missing")).resolves.toBeNull();
  });
});
