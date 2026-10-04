import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/sessions/route";
import { DELETE, GET as getOne } from "@/app/api/sessions/[sessionId]/route";
import { GET as download } from "@/app/api/sessions/[sessionId]/download/route";
import type { ContentBlobClient } from "@/lib/content-blob";
import { encodeHistoryCursor } from "@/lib/sessions";
import {
  accounts,
  contentDeletions,
  memberships,
  organizations,
  playgroundSettings,
  projects,
  sessions,
  storedSessions,
  users,
} from "@/db/schema";
import { freshDb } from "./helpers/db";

const blob = vi.hoisted(() => ({
  client: null as ContentBlobClient | null,
}));
vi.mock("@/lib/content-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/content-blob")>()),
  contentBlobClientFromEnv: () => blob.client,
}));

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
// A line the recorder is still writing when the transcript is read.
const partialLine = (storedLines[0] ?? "").slice(0, 40);
const storedJsonl = [storedLines[0], partialLine, storedLines[1]].join("\n");

const params = (sessionId: string) => ({
  params: Promise.resolve({ sessionId }),
});

function request(path: string, token?: string) {
  return new Request(`https://control.example${path}`, {
    headers: {
      origin: "https://control.example",
      ...(token ? { cookie: `authjs.session-token=${token}` } : {}),
    },
  });
}

function headers(response: Response) {
  return [...response.headers.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
}

async function seed() {
  const { db } = await freshDb();
  await db.insert(users).values([
    { id: "user-a", email: "a@example.test" },
    { id: "user-b", email: "b@example.test" },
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
  const [organizationA, organizationB] = await db
    .insert(organizations)
    .values([
      { name: "Organization A", slug: "organization-a" },
      { name: "Organization B", slug: "organization-b" },
    ])
    .returning();
  if (!organizationA || !organizationB) throw new Error("seed organizations");
  const [projectA, projectB] = await db
    .insert(projects)
    .values([
      {
        organizationId: organizationA.id,
        name: "Project A",
        slug: "project-a",
        contentRetentionSeconds: 604800,
      },
      {
        organizationId: organizationB.id,
        name: "Project B",
        slug: "project-b",
      },
    ])
    .returning();
  if (!projectA || !projectB) throw new Error("seed projects");
  await db.insert(memberships).values([
    { organizationId: organizationA.id, userId: "user-a", role: "member" },
    { organizationId: organizationB.id, userId: "user-b", role: "member" },
  ]);
  await db.insert(sessions).values([
    {
      sessionToken: "token-a",
      userId: "user-a",
      expires: new Date("2030-01-01T00:00:00.000Z"),
    },
    {
      sessionToken: "token-b",
      userId: "user-b",
      expires: new Date("2030-01-01T00:00:00.000Z"),
    },
  ]);
  const common = {
    keyId: "worker-key",
    mode: "transcribe",
    endedAt: new Date("2026-09-07T00:01:00.000Z"),
    audioSeconds: 60,
    retentionSeconds: 604800,
    expiresAt: new Date("2026-09-14T00:00:00.000Z"),
  };
  await db.insert(storedSessions).values([
    {
      ...common,
      sessionId: "a-playground",
      surface: "playground",
      provider: "github",
      providerAccountId: "account-a",
      startedAt: new Date("2026-09-07T03:00:00.000Z"),
      transcriptJsonl: storedJsonl,
      audioBlobPath: "audio/a-playground.wav",
    },
    {
      ...common,
      sessionId: "a-project",
      surface: "api",
      projectId: projectA.id,
      startedAt: new Date("2026-09-07T02:00:00.000Z"),
      transcriptJsonl: null,
      audioBlobPath: "audio/a-project.wav",
    },
    {
      ...common,
      sessionId: "b-playground",
      surface: "playground",
      provider: "github",
      providerAccountId: "account-b",
      startedAt: new Date("2026-09-07T04:00:00.000Z"),
      transcriptJsonl: storedLines[1],
    },
    {
      ...common,
      sessionId: "a-deleted",
      surface: "playground",
      provider: "github",
      providerAccountId: "account-a",
      startedAt: new Date("2026-09-07T05:00:00.000Z"),
      transcriptJsonl: storedLines[0],
      deletedAt: new Date("2026-09-07T06:00:00.000Z"),
    },
  ]);
  return { db, projectA, organizationA };
}

describe("sessions routes", () => {
  it("requires sign-in for every route", async () => {
    await seed();
    expect((await list(request("/api/sessions"))).status).toBe(401);
    expect(
      (
        await getOne(
          request("/api/sessions/a-playground"),
          params("a-playground"),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await download(
          request("/api/sessions/a-playground/download"),
          params("a-playground"),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await DELETE(
          request("/api/sessions/a-playground"),
          params("a-playground"),
        )
      ).status,
    ).toBe(401);
  });

  it("lists only live sessions owned by the caller with safe fields", async () => {
    // seed()'s fixture rows expire 2026-09-14T00:00Z; pin the clock before
    // that so this test does not go stale on its own fixture.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      await seed();
      const response = await list(request("/api/sessions", "token-a"));
      const body = (await response.json()) as {
        sessions: Array<Record<string, unknown>>;
      };
      expect(body.sessions.map((session) => session.session_id)).toEqual([
        "a-playground",
        "a-project",
      ]);
      expect(Object.keys(body.sessions[0] ?? {}).sort()).toEqual([
        "audio_seconds",
        "ended_at",
        "expires_at",
        "has_audio",
        "has_transcript",
        "mode",
        "project_id",
        "retention_seconds",
        "session_id",
        "started_at",
        "surface",
      ]);
      // Whether a row can offer downloads, never the blob path itself (#267).
      expect(
        body.sessions.map(({ has_audio, has_transcript }) => [
          has_audio,
          has_transcript,
        ]),
      ).toEqual([
        [true, true],
        [true, false],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("makes another user's and an unknown session indistinguishable", async () => {
    await seed();
    const cases: Array<[() => Promise<Response>, () => Promise<Response>]> = [
      [
        () =>
          getOne(
            request("/api/sessions/a-playground", "token-b"),
            params("a-playground"),
          ),
        () =>
          getOne(
            request("/api/sessions/missing", "token-b"),
            params("missing"),
          ),
      ],
      [
        () =>
          download(
            request("/api/sessions/a-playground/download", "token-b"),
            params("a-playground"),
          ),
        () =>
          download(
            request("/api/sessions/missing/download", "token-b"),
            params("missing"),
          ),
      ],
      [
        () =>
          DELETE(
            request("/api/sessions/a-playground", "token-b"),
            params("a-playground"),
          ),
        () =>
          DELETE(
            request("/api/sessions/missing", "token-b"),
            params("missing"),
          ),
      ],
    ];
    for (const [owned, missing] of cases) {
      const ownedResponse = await owned();
      const missingResponse = await missing();
      expect(ownedResponse.status).toBe(missingResponse.status);
      expect(await ownedResponse.json()).toEqual(await missingResponse.json());
      expect(headers(ownedResponse)).toEqual(headers(missingResponse));
    }
  });

  it("renders JSONL transcripts as text and downloads the raw JSONL on request", async () => {
    // seed()'s fixture rows expire 2026-09-14T00:00Z; download() goes
    // through findSession(), which applies the same visibility filter as
    // list(), so this needs the same pin.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      await seed();
      const transcript = await download(
        request("/api/sessions/a-playground/download", "token-a"),
        params("a-playground"),
      );
      expect(transcript.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      expect(transcript.headers.get("content-disposition")).toBe(
        'attachment; filename="a-playground.txt"',
      );
      expect(await transcript.text()).toBe(
        // Finals only, as stored before #268: one block per speaker, untimed.
        "Speaker 1\nHello there. Good to see you. How was it?\n\nSpeaker 2\nHi, how are you?",
      );
      const json = await download(
        request("/api/sessions/a-playground/download?format=json", "token-a"),
        params("a-playground"),
      );
      expect(json.headers.get("content-type")).toBe("application/x-ndjson");
      expect(json.headers.get("content-disposition")).toBe(
        'attachment; filename="a-playground.jsonl"',
      );
      expect(await json.text()).toBe(storedJsonl);
      const invalid = await download(
        request("/api/sessions/a-playground/download?format=xml", "token-a"),
        params("a-playground"),
      );
      expect(invalid.status).toBe(400);
      const empty = await download(
        request("/api/sessions/a-project/download", "token-a"),
        params("a-project"),
      );
      expect(await empty.text()).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("soft-deletes content while retaining an idempotent billing record", async () => {
    // seed()'s fixture rows expire 2026-09-14T00:00Z; list()/getOne() apply
    // the same visibility filter as the other tests above, so pin the clock.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      const { db } = await seed();
      expect(
        (
          await DELETE(
            request("/api/sessions/a-playground", "token-a"),
            params("a-playground"),
          )
        ).status,
      ).toBe(204);
      const row = (
        await db
          .select()
          .from(storedSessions)
          .where(eq(storedSessions.sessionId, "a-playground"))
      )[0];
      expect(row).toMatchObject({
        sessionId: "a-playground",
        transcriptJsonl: null,
        audioBlobPath: null,
      });
      expect(row?.deletedAt).not.toBeNull();
      const history = await list(request("/api/sessions", "token-a"));
      expect(history.status).toBe(200);
      expect(
        (
          (await history.json()) as { sessions: Array<{ session_id: string }> }
        ).sessions.map((session) => session.session_id),
      ).toEqual(["a-project"]);
      expect(
        (
          await getOne(
            request("/api/sessions/a-playground", "token-a"),
            params("a-playground"),
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await DELETE(
            request("/api/sessions/a-playground", "token-a"),
            params("a-playground"),
          )
        ).status,
      ).toBe(204);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides existing sessions when a playground setting is lowered", async () => {
    const { db } = await seed();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      await db.insert(playgroundSettings).values({
        provider: "github",
        providerAccountId: "account-a",
        retentionSeconds: 7776000,
      });
      await db.insert(storedSessions).values({
        sessionId: "shortened",
        surface: "playground",
        keyId: "worker-key",
        provider: "github",
        providerAccountId: "account-a",
        mode: "transcribe",
        startedAt: new Date("2026-07-09T00:00:00.000Z"),
        endedAt: new Date("2026-07-09T00:01:00.000Z"),
        audioSeconds: 60,
        retentionSeconds: 7776000,
        expiresAt: new Date("2026-10-07T00:00:00.000Z"),
      });
      await db
        .update(playgroundSettings)
        .set({ retentionSeconds: 604800 })
        .where(eq(playgroundSettings.providerAccountId, "account-a"));
      const history = await list(request("/api/sessions", "token-a"));
      expect(
        (
          (await history.json()) as { sessions: Array<{ session_id: string }> }
        ).sessions.map((session) => session.session_id),
      ).not.toContain("shortened");
      const hidden = await getOne(
        request("/api/sessions/shortened", "token-a"),
        params("shortened"),
      );
      const missing = await getOne(
        request("/api/sessions/missing", "token-a"),
        params("missing"),
      );
      expect(hidden.status).toBe(missing.status);
      expect(await hidden.json()).toEqual(await missing.json());
      expect(headers(hidden)).toEqual(headers(missing));
    } finally {
      vi.useRealTimers();
    }
  });

  // Seen live 2026-09-24: after 30 → 7 days, history still said 30 days for
  // sessions the sweep would delete at 7.
  it("reports the shortened period for sessions it still shows", async () => {
    const { db } = await seed();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      await db.insert(playgroundSettings).values({
        provider: "github",
        providerAccountId: "account-a",
        retentionSeconds: 2592000,
      });
      await db.insert(storedSessions).values({
        sessionId: "kept-shorter",
        surface: "playground",
        keyId: "worker-key",
        provider: "github",
        providerAccountId: "account-a",
        mode: "transcribe",
        startedAt: new Date("2026-09-06T00:00:00.000Z"),
        endedAt: new Date("2026-09-06T00:01:00.000Z"),
        audioSeconds: 60,
        retentionSeconds: 7776000,
        expiresAt: new Date("2026-12-05T00:00:00.000Z"),
      });
      const effective = {
        retention_seconds: 2592000,
        expires_at: "2026-10-06T00:00:00.000Z",
      };
      const history = (await (
        await list(request("/api/sessions", "token-a"))
      ).json()) as { sessions: Array<Record<string, unknown>> };
      expect(
        history.sessions.find((row) => row.session_id === "kept-shorter"),
      ).toMatchObject(effective);
      const one = await getOne(
        request("/api/sessions/kept-shorter", "token-a"),
        params("kept-shorter"),
      );
      expect(await one.json()).toMatchObject(effective);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not resurrect expired sessions when a setting is raised", async () => {
    const { db } = await seed();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      await db.insert(playgroundSettings).values({
        provider: "github",
        providerAccountId: "account-a",
        retentionSeconds: 7776000,
      });
      await db.insert(storedSessions).values({
        sessionId: "already-expired",
        surface: "playground",
        keyId: "worker-key",
        provider: "github",
        providerAccountId: "account-a",
        mode: "transcribe",
        startedAt: new Date("2026-08-01T00:00:00.000Z"),
        endedAt: new Date("2026-08-01T00:01:00.000Z"),
        audioSeconds: 60,
        retentionSeconds: 604800,
        expiresAt: new Date("2026-08-08T00:00:00.000Z"),
      });
      expect(
        (
          await getOne(
            request("/api/sessions/already-expired", "token-a"),
            params("already-expired"),
          )
        ).status,
      ).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides every playground session when retention is Off", async () => {
    const { db } = await seed();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      await db.insert(playgroundSettings).values({
        provider: "github",
        providerAccountId: "account-a",
        retentionSeconds: 0,
      });
      const response = await list(request("/api/sessions", "token-a"));
      expect(
        (
          (await response.json()) as { sessions: Array<{ session_id: string }> }
        ).sessions.map((session) => session.session_id),
      ).toEqual(["a-project"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves the first deletion timestamp", async () => {
    const { db } = await seed();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-07T07:00:00.000Z"));
      await DELETE(
        request("/api/sessions/a-playground", "token-a"),
        params("a-playground"),
      );
      vi.setSystemTime(new Date("2026-09-07T08:00:00.000Z"));
      await DELETE(
        request("/api/sessions/a-playground", "token-a"),
        params("a-playground"),
      );
      const row = (
        await db
          .select({ deletedAt: storedSessions.deletedAt })
          .from(storedSessions)
          .where(eq(storedSessions.sessionId, "a-playground"))
      )[0];
      expect(row?.deletedAt).toEqual(new Date("2026-09-07T07:00:00.000Z"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows project members and refuses non-members", async () => {
    // seed()'s fixture rows expire 2026-09-14T00:00Z; getOne() goes through
    // findSession()'s visibility filter, so pin the clock as above.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      const { projectA } = await seed();
      const member = await getOne(
        request("/api/sessions/a-project", "token-a"),
        params("a-project"),
      );
      expect(member.status).toBe(200);
      expect((await member.json()) as { project_id: string }).toMatchObject({
        project_id: projectA.id,
      });
      const nonMember = await getOne(
        request("/api/sessions/a-project", "token-b"),
        params("a-project"),
      );
      expect(nonMember.status).toBe(404);
      expect(await nonMember.json()).toEqual({
        error: { code: "not_found", message: "Session not found" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  describe("history pagination", () => {
    const NOW = new Date("2026-09-07T00:00:00.000Z");
    const RETENTION = 604800;

    async function page(token: string, cursor?: string) {
      const path = cursor
        ? `/api/sessions?cursor=${encodeURIComponent(cursor)}`
        : "/api/sessions";
      const response = await list(request(path, token));
      const body = (await response.json()) as {
        sessions: Array<{ session_id: string }>;
        next_cursor: string | null;
      };
      return { status: response.status, ...body };
    }

    function storedRow({
      sessionId,
      surface,
      startedAt,
      projectId = null,
    }: {
      sessionId: string;
      surface: string;
      startedAt: Date;
      projectId?: string | null;
    }) {
      return {
        sessionId,
        surface,
        projectId,
        keyId: "worker-key",
        mode: "transcribe",
        startedAt,
        endedAt: new Date("2026-09-07T00:01:00.000Z"),
        audioSeconds: 60,
        retentionSeconds: RETENTION,
        expiresAt: new Date("2026-09-14T00:00:00.000Z"),
      };
    }

    it("fills a page with eligible rows and paginates equal timestamps without loss", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      try {
        const { db, projectA, organizationA } = await seed();
        const [offProject] = await db
          .insert(projects)
          .values({
            organizationId: organizationA.id,
            name: "Off project",
            slug: "off-project",
            contentRetentionSeconds: 0,
          })
          .returning();
        if (!offProject) throw new Error("seed off project");
        // Newer than every eligible row, and all hidden by Off, so the old
        // fetch-then-filter would have returned an empty first page.
        await db.insert(storedSessions).values(
          Array.from({ length: 120 }, (_, index) =>
            storedRow({
              sessionId: `expired-${index}`,
              surface: "api",
              projectId: offProject.id,
              startedAt: new Date(NOW.valueOf() + (index + 1) * 60_000),
            }),
          ),
        );
        // All share one started_at, so page two can only be correct if the
        // session_id tie-breaker is stable.
        await db.insert(storedSessions).values(
          Array.from({ length: 110 }, (_, index) =>
            storedRow({
              sessionId: `valid-${index}`,
              surface: "api",
              projectId: projectA.id,
              startedAt: new Date("2026-09-06T00:00:00.000Z"),
            }),
          ),
        );

        const first = await page("token-a");
        expect(first.status).toBe(200);
        expect(first.sessions).toHaveLength(100);
        expect(
          first.sessions.some((s) => s.session_id.startsWith("expired-")),
        ).toBe(false);
        expect(first.next_cursor).not.toBeNull();

        const second = await page("token-a", first.next_cursor ?? undefined);
        expect(second.sessions).toHaveLength(12);
        expect(second.next_cursor).toBeNull();

        // 110 eligible rows plus the two seeded ones; nothing lost or repeated.
        const combined = [...first.sessions, ...second.sessions].map(
          (session) => session.session_id,
        );
        expect(combined).toHaveLength(112);
        expect(new Set(combined).size).toBe(112);
        expect(combined).toContain("a-playground");
        expect(combined).toContain("a-project");
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not widen access with a cursor that names another account's session", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      try {
        await seed();
        const foreign = encodeHistoryCursor({
          startedAt: new Date("2030-01-01T00:00:00.000Z"),
          sessionId: "b-playground",
        });
        const result = await page("token-a", foreign);
        expect(result.status).toBe(200);
        expect(
          result.sessions.map((session) => session.session_id).sort(),
        ).toEqual(["a-playground", "a-project"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("rejects a malformed cursor", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      try {
        await seed();
        const response = await list(
          request("/api/sessions?cursor=not-a-cursor", "token-a"),
        );
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          error: { code: "bad_request", message: "Invalid cursor" },
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("audio download", () => {
    const NOW = new Date("2026-09-07T00:00:00.000Z");
    const audioPath = "content/v1/30d/worker-key/a-playground/audio.wav";
    let signed: Array<[string, Date, string]>;

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      signed = [];
      blob.client = {
        listSessionDirectories: async () => [],
        readText: async () => null,
        deleteBlob: async () => {},
        signReadUrl: async (name, expiresOn, downloadName) => {
          signed.push([name, expiresOn, downloadName]);
          return "https://account.blob.core.windows.net/content/signed";
        },
      };
    });

    afterEach(() => {
      blob.client = null;
      vi.useRealTimers();
    });

    const audio = (sessionId: string, token: string) =>
      download(
        request(`/api/sessions/${sessionId}/download?format=audio`, token),
        params(sessionId),
      );

    it("redirects to a 60-second read URL for exactly the owned blob", async () => {
      const { db } = await seed();
      await db
        .update(storedSessions)
        .set({ audioBlobPath: audioPath })
        .where(eq(storedSessions.sessionId, "a-playground"));
      const response = await audio("a-playground", "token-a");
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(
        "https://account.blob.core.windows.net/content/signed",
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(signed).toEqual([
        [audioPath, new Date(NOW.valueOf() + 60_000), "a-playground.wav"],
      ]);

      blob.client = null;
      expect((await audio("a-playground", "token-a")).status).toBe(503);
    });

    // #299: the dashboard asks for the same link as data, so it can explain
    // a failure instead of following the redirect into a JSON page.
    it("answers the same signed link as uncached JSON when asked with link=1", async () => {
      const { db } = await seed();
      await db
        .update(storedSessions)
        .set({ audioBlobPath: audioPath })
        .where(eq(storedSessions.sessionId, "a-playground"));
      const link = (sessionId: string, token: string) =>
        download(
          request(
            `/api/sessions/${sessionId}/download?format=audio&link=1`,
            token,
          ),
          params(sessionId),
        );
      const response = await link("a-playground", "token-a");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.json()).resolves.toEqual({
        url: "https://account.blob.core.windows.net/content/signed",
      });
      expect(signed).toEqual([
        [audioPath, new Date(NOW.valueOf() + 60_000), "a-playground.wav"],
      ]);
      // Another account's session is refused before any signing.
      expect((await link("a-playground", "token-b")).status).toBe(404);
      expect(signed).toHaveLength(1);
    });

    it("refuses foreign, deleted, expired, erased and misplaced audio like a missing session", async () => {
      const { db } = await seed();
      await db
        .update(storedSessions)
        .set({ audioBlobPath: audioPath })
        .where(eq(storedSessions.sessionId, "a-playground"));
      await db
        .update(storedSessions)
        .set({ audioBlobPath: "content/v1/30d/worker-key/a-deleted/audio.wav" })
        .where(eq(storedSessions.sessionId, "a-deleted"));
      // An API session's blobs live under its project id, not the key id.
      await db
        .update(storedSessions)
        .set({ audioBlobPath: "content/v1/30d/worker-key/a-project/audio.wav" })
        .where(eq(storedSessions.sessionId, "a-project"));
      await db.insert(storedSessions).values({
        sessionId: "expired",
        surface: "playground",
        keyId: "worker-key",
        provider: "github",
        providerAccountId: "account-a",
        mode: "transcribe",
        startedAt: new Date("2026-08-01T00:00:00.000Z"),
        endedAt: new Date("2026-08-01T00:01:00.000Z"),
        audioSeconds: 60,
        audioBlobPath: "content/v1/7d/worker-key/expired/audio.wav",
        retentionSeconds: 604800,
        expiresAt: new Date("2026-08-08T00:00:00.000Z"),
      });

      const missing = await audio("missing", "token-a");
      const expectMissing = async (response: Response) => {
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual(await missing.clone().json());
        expect(headers(response)).toEqual(headers(missing));
      };
      await expectMissing(await audio("a-playground", "token-b"));
      await expectMissing(await audio("a-deleted", "token-a"));
      await expectMissing(await audio("a-project", "token-a"));
      await expectMissing(await audio("expired", "token-a"));
      // A recorded key-prefix erasure refuses even an untombstoned row.
      await db.insert(contentDeletions).values({
        owner: "worker-key",
        sessionId: "",
        requestedAt: NOW,
        settleAfter: NOW,
      });
      await expectMissing(await audio("a-playground", "token-a"));
      expect(signed).toEqual([]);
    });
  });
});
