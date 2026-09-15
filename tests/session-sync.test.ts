import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/sessions/route";
import { GET as download } from "@/app/api/sessions/[sessionId]/download/route";
import type {
  ContentBlobClient,
  SessionBlobDirectory,
} from "@/lib/content-blob";
import { ContentTooLargeError } from "@/lib/content-blob";
import { deleteSession } from "@/lib/sessions";
import {
  MAX_DIRECTORIES_PER_OWNER,
  MAX_SYNC_SESSIONS,
  syncSessionsForUser,
} from "@/lib/session-sync";
import {
  accounts,
  memberships,
  organizations,
  playgroundGrants,
  projects,
  sessions,
  storedSessions,
  users,
} from "@/db/schema";
import { freshDb } from "./helpers/db";

const contentNames = [
  "AZURE_CONTENT_ACCOUNT",
  "AZURE_CONTENT_CONTAINER",
  "AZURE_CONTENT_CLIENT_ID",
  "AZURE_CONTENT_CLIENT_SECRET",
  "AZURE_CONTENT_TENANT_ID",
  "AZURE_CONTENT_PREFIX",
];

class FakeContentBlobClient implements ContentBlobClient {
  readonly prefixes: string[] = [];
  readonly limits: Array<number | undefined> = [];
  constructor(
    private readonly directories = new Map<string, SessionBlobDirectory[]>(),
    private readonly texts = new Map<string, string | null>(),
  ) {}

  async listSessionDirectories(prefix: string, limit?: number) {
    this.prefixes.push(prefix);
    this.limits.push(limit);
    return this.directories.get(prefix) ?? [];
  }

  readonly reads: string[] = [];

  async readText(blobName: string) {
    this.reads.push(blobName);
    return this.texts.get(blobName) ?? null;
  }

  async listBlobNames() {
    return [];
  }

  async deleteBlob() {}

  async signReadUrl(): Promise<string> {
    throw new Error("not used by sync");
  }
}

function request() {
  return new Request("https://control.example/api/sessions", {
    headers: { cookie: "authjs.session-token=token-a" },
  });
}

const contractExamples = (
  JSON.parse(
    readFileSync(
      join(process.cwd(), "contracts", "v1", "speechrelay-contracts.json"),
      "utf8",
    ),
  ) as {
    examples: {
      stored_transcript_lines: string[];
      stored_playground_manifest: Record<string, unknown>;
    };
  }
).examples;

// Starts from the worker-recorded playground manifest, whose project_id is
// deliberately non-null: playground keys carry one for usage (#103).
function manifest(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    ...contractExamples.stored_playground_manifest,
    session_id: "session-1",
    key_id: "key-a",
    mode: "transcribe",
    retention_seconds: 604800,
    audio_seconds: 12.5,
    started_utc: "2026-09-07T00:00:00.000Z",
    ended_utc: "2026-09-07T00:00:12.500Z",
    ...overrides,
  });
}

function clientFor(
  prefix: string,
  sessionId: string,
  manifestText: string | null = manifest(),
) {
  const directory = `${prefix}${sessionId}/`;
  return new FakeContentBlobClient(
    new Map([[prefix, [{ sessionId, blobPrefix: directory }]]]),
    new Map([
      [`${directory}manifest.json`, manifestText],
      [`${directory}transcript.jsonl`, '{"text":"hello"}'],
    ]),
  );
}

async function seed() {
  const { db } = await freshDb();
  await db.insert(users).values({ id: "user-a", email: "a@example.test" });
  await db.insert(accounts).values({
    userId: "user-a",
    type: "oauth",
    provider: "github",
    providerAccountId: "account-a",
  });
  await db.insert(sessions).values({
    sessionToken: "token-a",
    userId: "user-a",
    expires: new Date("2030-01-01T00:00:00.000Z"),
  });
  await db.insert(playgroundGrants).values({
    keyId: "key-a",
    provider: "github",
    providerAccountId: "account-a",
    grantedAt: new Date(),
  });
  const [organization] = await db
    .insert(organizations)
    .values({ name: "Organization", slug: "organization" })
    .returning();
  if (!organization) throw new Error("seed organization");
  const [project] = await db
    .insert(projects)
    .values({
      name: "Project",
      slug: "project",
      organizationId: organization.id,
    })
    .returning();
  if (!project) throw new Error("seed project");
  await db.insert(memberships).values({
    organizationId: organization.id,
    userId: "user-a",
    role: "member",
  });
  return { db, project };
}

beforeEach(() => {
  for (const name of contentNames) delete process.env[name];
});

describe("session content sync", () => {
  it("materialises a playground session and it appears in GET /api/sessions", async () => {
    // manifest()'s started_utc plus the default 7-day retention gives an
    // expiresAt of 2026-09-14T00:00Z; pin the clock before that so this test
    // does not go stale on its own fixture.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      const { db } = await seed();
      const prefix = "content/v1/7d/key-a/";
      await syncSessionsForUser("user-a", clientFor(prefix, "session-1"));
      const [row] = await db.select().from(storedSessions);
      expect(row).toMatchObject({
        sessionId: "session-1",
        surface: "playground",
        startedAt: new Date("2026-09-07T00:00:00.000Z"),
        audioSeconds: 12.5,
        retentionSeconds: 604800,
        expiresAt: new Date("2026-09-14T00:00:00.000Z"),
        transcriptJsonl: '{"text":"hello"}',
      });
      const body = (await (await list(request())).json()) as {
        sessions: Array<{ session_id: string }>;
      };
      expect(body.sessions.map((session) => session.session_id)).toEqual([
        "session-1",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("downloads speaker text from worker-recorded lines after ingestion", async () => {
    // The pinned lines are produced by the worker's recorder (#102), so this
    // covers the stored format end to end rather than a hand-written mock.
    const storedLines = contractExamples.stored_transcript_lines;
    const storedJsonl = `${storedLines.join("\n")}\n`;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      await seed();
      const prefix = "content/v1/7d/key-a/";
      const client = new FakeContentBlobClient(
        new Map([
          [
            prefix,
            [{ sessionId: "session-1", blobPrefix: `${prefix}session-1/` }],
          ],
        ]),
        new Map([
          [
            `${prefix}session-1/manifest.json`,
            manifest({ transcript_lines: 2 }),
          ],
          [`${prefix}session-1/transcript.jsonl`, storedJsonl],
        ]),
      );
      await syncSessionsForUser("user-a", client);
      const sessionParams = {
        params: Promise.resolve({ sessionId: "session-1" }),
      };
      const text = await download(
        new Request(
          "https://control.example/api/sessions/session-1/download",
          request(),
        ),
        sessionParams,
      );
      expect(await text.text()).toBe(
        "speaker_0: Hello there.\nspeaker_1: Hi, how are you?",
      );
      const raw = await download(
        new Request(
          "https://control.example/api/sessions/session-1/download?format=json",
          request(),
        ),
        sessionParams,
      );
      expect(await raw.text()).toBe(storedJsonl);
    } finally {
      vi.useRealTimers();
    }
  });

  it("materialises an API session for a member project", async () => {
    const { db, project } = await seed();
    const prefix = `content/v1/30d/${project.id}/`;
    await syncSessionsForUser(
      "user-a",
      clientFor(
        prefix,
        "api-session",
        manifest({
          session_id: "api-session",
          surface: "api",
          project_id: project.id,
          key_id: "api-key",
        }),
      ),
    );
    const [row] = await db.select().from(storedSessions);
    expect(row).toMatchObject({
      surface: "api",
      projectId: project.id,
      provider: null,
      providerAccountId: null,
    });
  });

  it("stores a playground session without its project", async () => {
    const { db } = await seed();
    await syncSessionsForUser(
      "user-a",
      clientFor("content/v1/7d/key-a/", "session-1"),
    );
    const [row] = await db.select().from(storedSessions);
    expect(row).toMatchObject({
      surface: "playground",
      projectId: null,
      provider: "github",
      providerAccountId: "account-a",
    });
  });

  it("rejects manifests the listed prefix does not own", async () => {
    const { db, project } = await seed();
    const keyPrefix = "content/v1/7d/key-a/";
    const projectPrefix = `content/v1/7d/${project.id}/`;
    const cases: Array<[string, string, Record<string, unknown>]> = [
      // A playground recording under an organization project would otherwise
      // be listed by every member of that organization.
      [projectPrefix, "playground-in-project", { project_id: project.id }],
      [keyPrefix, "other-account", { key_id: "key-b" }],
      [keyPrefix, "api-in-key", { surface: "api" }],
      [keyPrefix, "no-surface", { surface: undefined }],
    ];
    const client = new FakeContentBlobClient(
      new Map(
        [keyPrefix, projectPrefix].map((prefix) => [
          prefix,
          cases
            .filter(([listed]) => listed === prefix)
            .map(([, sessionId]) => ({
              sessionId,
              blobPrefix: `${prefix}${sessionId}/`,
            })),
        ]),
      ),
      new Map(
        cases.flatMap(([prefix, sessionId, overrides]) => [
          [
            `${prefix}${sessionId}/manifest.json`,
            manifest({ session_id: sessionId, ...overrides }),
          ],
          [`${prefix}${sessionId}/transcript.jsonl`, '{"text":"hello"}'],
        ]),
      ),
    );
    await syncSessionsForUser("user-a", client);
    expect(await db.select().from(storedSessions)).toHaveLength(0);
  });

  it("never fetches another account's key prefix", async () => {
    const { db, project } = await seed();
    // Seed the other account for real. Asserting that an id nobody ever
    // granted is absent would pass even if the sync listed the whole
    // container, so key-b has to exist in the database to be excluded from.
    await db.insert(users).values({ id: "user-b", email: "b@example.test" });
    await db.insert(accounts).values({
      userId: "user-b",
      type: "oauth",
      provider: "github",
      providerAccountId: "account-b",
    });
    await db.insert(playgroundGrants).values({
      keyId: "key-b",
      provider: "github",
      providerAccountId: "account-b",
      grantedAt: new Date(),
    });

    const client = new FakeContentBlobClient();
    await syncSessionsForUser("user-a", client);

    // Exact, not containment: the whole point is that nothing else was asked
    // for, and a containment check cannot say that.
    expect([...client.prefixes].sort()).toEqual(
      [
        "content/v1/7d/key-a/",
        "content/v1/30d/key-a/",
        "content/v1/90d/key-a/",
        `content/v1/7d/${project.id}/`,
        `content/v1/30d/${project.id}/`,
        `content/v1/90d/${project.id}/`,
      ].sort(),
    );
  });

  it("does not resurrect a deleted session on re-sync", async () => {
    // deleteSession() looks the row up through findSession(), which applies
    // the same expiresAt-vs-now visibility filter as list(); past the
    // fixture's 2026-09-14T00:00Z expiry it would silently no-op instead of
    // deleting, so pin the clock as in the test above.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      const { db } = await seed();
      const client = clientFor("content/v1/7d/key-a/", "session-1");
      await syncSessionsForUser("user-a", client);
      await deleteSession("user-a", "session-1");
      await syncSessionsForUser("user-a", client);
      const [row] = await db
        .select()
        .from(storedSessions)
        .where(eq(storedSessions.sessionId, "session-1"));
      expect(row?.deletedAt).not.toBeNull();
      expect(row?.transcriptJsonl).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("inserts one row when syncing the same blobs twice", async () => {
    const { db } = await seed();
    const client = clientFor("content/v1/7d/key-a/", "session-1");
    await syncSessionsForUser("user-a", client);
    await syncSessionsForUser("user-a", client);
    expect(await db.select().from(storedSessions)).toHaveLength(1);
  });

  it("does not re-read the blobs of a session it already has", async () => {
    await seed();
    const client = clientFor("content/v1/7d/key-a/", "session-1");
    await syncSessionsForUser("user-a", client);
    const readsAfterFirstSync = client.reads.length;
    expect(readsAfterFirstSync).toBeGreaterThan(0);

    await syncSessionsForUser("user-a", client);

    // Listing runs again -- that is how a new session is noticed -- but a
    // session already in the table must cost no blob reads at all, or every
    // page load re-downloads the whole history.
    expect(client.reads.length).toBe(readsAfterFirstSync);
  });

  it("keeps GET /api/sessions available when a blob client throws", async () => {
    // The fixture row below expires 2026-09-14T00:00Z; pin the clock before
    // that, as in the tests above, so list() still finds it live.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T00:00:00.000Z"));
    try {
      const { db } = await seed();
      await db.insert(storedSessions).values({
        sessionId: "existing",
        surface: "playground",
        keyId: "key-a",
        provider: "github",
        providerAccountId: "account-a",
        mode: "transcribe",
        startedAt: new Date("2026-09-07T00:00:00.000Z"),
        endedAt: new Date("2026-09-07T00:00:01.000Z"),
        retentionSeconds: 604800,
        expiresAt: new Date("2026-09-14T00:00:00.000Z"),
      });
      const outage = await syncSessionsForUser("user-a", {
        listSessionDirectories: async () => {
          throw new Error("Azure unavailable");
        },
        readText: async () => null,
        listBlobNames: async () => [],
        deleteBlob: async () => {},
        signReadUrl: async () => "",
      });
      expect(outage).toEqual({ status: "failed", inserted: 0 });
      // No blob client is configured here, which is not a confirmed sync either.
      const response = await list(request());
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.sessions).toHaveLength(1);
      expect(body.sync).toBe("unconfigured");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is a no-op without content configuration and GET behaves as before", async () => {
    const { db } = await seed();
    expect(await syncSessionsForUser("user-a")).toEqual({
      status: "unconfigured",
      inserted: 0,
    });
    expect(await db.select().from(storedSessions)).toHaveLength(0);
    expect((await list(request())).status).toBe(200);
  });

  it("skips a directory whose manifest has not appeared", async () => {
    const { db } = await seed();
    await syncSessionsForUser(
      "user-a",
      clientFor("content/v1/7d/key-a/", "session-1", null),
    );
    expect(await db.select().from(storedSessions)).toHaveLength(0);
  });

  it("asks the blob store for at most the per-owner directory limit", async () => {
    await seed();
    const client = clientFor("content/v1/7d/key-a/", "session-1");
    await syncSessionsForUser("user-a", client);
    expect(client.limits.length).toBeGreaterThan(0);
    expect(
      client.limits.every((limit) => limit === MAX_DIRECTORIES_PER_OWNER),
    ).toBe(true);
  });

  it("bounds downloads and inserts per request and continues on the next", async () => {
    const { db } = await seed();
    const prefix = "content/v1/7d/key-a/";
    const total = MAX_SYNC_SESSIONS + 5;
    const texts = new Map<string, string | null>();
    for (let index = 0; index < total; index += 1) {
      texts.set(
        `${prefix}session-${index}/manifest.json`,
        manifest({ session_id: `session-${index}` }),
      );
      texts.set(
        `${prefix}session-${index}/transcript.jsonl`,
        '{"text":"hello"}',
      );
    }
    const client = new FakeContentBlobClient(
      new Map([
        [
          prefix,
          Array.from({ length: total }, (_, index) => ({
            sessionId: `session-${index}`,
            blobPrefix: `${prefix}session-${index}/`,
          })),
        ],
      ]),
      texts,
    );

    expect(await syncSessionsForUser("user-a", client)).toMatchObject({
      status: "complete",
      inserted: MAX_SYNC_SESSIONS,
    });
    expect(await syncSessionsForUser("user-a", client)).toMatchObject({
      status: "complete",
      inserted: 5,
    });
    expect(await syncSessionsForUser("user-a", client)).toMatchObject({
      status: "complete",
      inserted: 0,
    });
    expect(await db.select().from(storedSessions)).toHaveLength(total);
  });

  it("skips one oversized transcript instead of failing the whole sync", async () => {
    const { db } = await seed();
    const prefix = "content/v1/7d/key-a/";
    const client: ContentBlobClient = {
      listSessionDirectories: async (listed) =>
        listed === prefix
          ? [
              { sessionId: "big", blobPrefix: `${prefix}big/` },
              { sessionId: "ok", blobPrefix: `${prefix}ok/` },
            ]
          : [],
      readText: async (blobName) => {
        if (blobName.endsWith("big/transcript.jsonl")) {
          throw new ContentTooLargeError();
        }
        if (blobName.endsWith("manifest.json")) {
          return manifest({
            session_id: blobName.includes("big") ? "big" : "ok",
          });
        }
        if (blobName.endsWith("transcript.jsonl")) return '{"text":"hello"}';
        return null;
      },
      listBlobNames: async () => [],
      deleteBlob: async () => {},
      signReadUrl: async () => "",
    };

    expect(await syncSessionsForUser("user-a", client)).toMatchObject({
      status: "complete",
      inserted: 1,
    });
    const rows = await db.select().from(storedSessions);
    expect(rows.map((row) => row.sessionId)).toEqual(["ok"]);
  });
});
