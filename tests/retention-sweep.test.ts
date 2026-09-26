import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as runCron } from "@/app/api/cron/content-retention/route";
import type { ContentBlobClient } from "@/lib/content-blob";
import {
  accounts,
  contentDeletions,
  memberships,
  organizations,
  playgroundGrants,
  playgroundSettings,
  projects,
  storedSessions,
  users,
} from "@/db/schema";
import { RETENTION_7_DAYS, RETENTION_90_DAYS } from "@/lib/retention";
import { runRetentionSweep } from "@/lib/retention-sweep";
import { listSessions } from "@/lib/sessions";
import { syncSessionsForUser } from "@/lib/session-sync";
import { BlobStore } from "./helpers/blob-store";
import { freshDb } from "./helpers/db";

const NOW = new Date("2026-09-07T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const playgroundManifest = (
  JSON.parse(
    readFileSync(
      join(process.cwd(), "contracts", "v1", "speechrelay-contracts.json"),
      "utf8",
    ),
  ) as { examples: { stored_playground_manifest: Record<string, unknown> } }
).examples.stored_playground_manifest;

function manifest(
  sessionId: string,
  keyId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    ...playgroundManifest,
    session_id: sessionId,
    key_id: keyId,
    project_id: null,
    retention_seconds: RETENTION_90_DAYS,
    started_utc: new Date(NOW.valueOf() - 40 * DAY).toISOString(),
    ended_utc: new Date(NOW.valueOf() - 40 * DAY + 60_000).toISOString(),
    ...overrides,
  };
}

type Db = Awaited<ReturnType<typeof freshDb>>["db"];

async function setRetention(
  db: Db,
  providerAccountId: string,
  seconds: number,
) {
  await db
    .insert(playgroundSettings)
    .values({
      provider: "github",
      providerAccountId,
      retentionSeconds: seconds,
    })
    .onConflictDoUpdate({
      target: [
        playgroundSettings.provider,
        playgroundSettings.providerAccountId,
      ],
      set: { retentionSeconds: seconds },
    });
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
  await db.insert(playgroundGrants).values([
    {
      keyId: "key-a",
      provider: "github",
      providerAccountId: "account-a",
      grantedAt: NOW,
      expiresAt: NOW,
    },
    {
      keyId: "key-b",
      provider: "github",
      providerAccountId: "account-b",
      grantedAt: NOW,
      expiresAt: NOW,
    },
    {
      keyId: "key-old",
      provider: "github",
      providerAccountId: "account-old",
      grantedAt: NOW,
      expiresAt: NOW,
    },
  ]);
  await setRetention(db, "account-a", RETENTION_90_DAYS);
  await setRetention(db, "account-old", RETENTION_7_DAYS);
  const [organization] = await db
    .insert(organizations)
    .values({ name: "Sweep", slug: "sweep" })
    .returning();
  if (!organization) throw new Error("seed organization");
  const [project] = await db
    .insert(projects)
    .values({
      name: "API",
      slug: "api",
      organizationId: organization.id,
      contentRetentionSeconds: 0,
    })
    .returning();
  if (!project) throw new Error("seed project");
  await db.insert(memberships).values({
    organizationId: organization.id,
    userId: "user-a",
    role: "member",
  });
  const store = new BlobStore();
  store.blobs.set("content/usage/2026-09-07.jsonl", "usage");
  store.blobs.set("models/v1/model.onnx", "model");
  return { db, project, store };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("retention sweep", () => {
  it("removes synced content that a shortened setting just expired", async () => {
    const { db, store } = await seed();
    store.put("content/v1/90d/key-a/old/", manifest("old", "key-a"));
    store.put("content/v1/7d/key-b/b1/", manifest("b1", "key-b"));
    expect(await syncSessionsForUser("user-a", store)).toMatchObject({
      status: "complete",
      inserted: 1,
    });
    expect(
      (await listSessions("user-a")).sessions.map((s) => s.session_id),
    ).toEqual(["old"]);

    await setRetention(db, "account-a", RETENTION_7_DAYS);
    const result = await runRetentionSweep(store, NOW);

    expect(result.intentsRecorded).toBe(1);
    expect(store.names("content/v1/90d/key-a/old/")).toEqual([]);
    expect(store.names("content/v1/7d/key-b/b1/")).toHaveLength(3);
    expect(store.blobs.has("content/usage/2026-09-07.jsonl")).toBe(true);
    expect(store.blobs.has("models/v1/model.onnx")).toBe(true);

    const [row] = await db
      .select()
      .from(storedSessions)
      .where(eq(storedSessions.sessionId, "old"));
    expect(row?.deletedAt).not.toBeNull();
    expect(row).toMatchObject({ transcriptJsonl: null, audioBlobPath: null });
    expect(await listSessions("user-a")).toEqual({
      sessions: [],
      nextCursor: null,
    });
    expect(
      (
        await db
          .select()
          .from(contentDeletions)
          .where(eq(contentDeletions.owner, "key-a"))
      ).map((intent) => intent.sessionId),
    ).toEqual(["old"]);
  });

  it("removes every existing session, synced or not, when retention is Off", async () => {
    const { db, store } = await seed();
    store.put("content/v1/30d/key-a/off1/", manifest("off1", "key-a"));
    store.put("content/v1/90d/key-a/off2/", manifest("off2", "key-a"));
    // Clock skew between the worker and this app can put started_at ahead of
    // the clock; Off must still hide and remove it.
    store.put(
      "content/v1/90d/key-a/off3/",
      manifest("off3", "key-a", {
        started_utc: new Date(NOW.valueOf() + 3 * 60 * 60 * 1000).toISOString(),
      }),
    );
    await syncSessionsForUser("user-a", store);
    expect(
      (await listSessions("user-a")).sessions.map((s) => s.session_id),
    ).toEqual(["off3", "off1", "off2"]);

    await setRetention(db, "account-a", 0);
    await runRetentionSweep(store, NOW);

    expect(store.names("content/v1/30d/key-a/")).toEqual([]);
    expect(store.names("content/v1/90d/key-a/")).toEqual([]);
    expect(await listSessions("user-a")).toEqual({
      sessions: [],
      nextCursor: null,
    });
    expect(
      (await db.select().from(storedSessions)).every(
        (row) => row.deletedAt !== null,
      ),
    ).toBe(true);
  });

  it("removes expired unsynced content but keeps fresh and shorter-tier content", async () => {
    const { store } = await seed();
    store.put(
      "content/v1/90d/key-old/unseen/",
      manifest("unseen", "key-old", {
        started_utc: new Date(NOW.valueOf() - 10 * DAY).toISOString(),
      }),
    );
    store.put(
      "content/v1/90d/key-old/fresh/",
      manifest("fresh", "key-old", { started_utc: NOW.toISOString() }),
    );
    store.put(
      "content/v1/7d/key-old/short/",
      manifest("short", "key-old", {
        started_utc: new Date(NOW.valueOf() - 10 * DAY).toISOString(),
      }),
    );

    await runRetentionSweep(store, NOW);

    expect(store.names("content/v1/90d/key-old/unseen/")).toEqual([]);
    expect(store.names("content/v1/90d/key-old/fresh/")).toHaveLength(3);
    expect(store.names("content/v1/7d/key-old/short/")).toHaveLength(3);
  });

  it("cannot resurrect content by raising retention and re-syncing", async () => {
    const { db, store } = await seed();
    store.put("content/v1/90d/key-a/old/", manifest("old", "key-a"));
    await syncSessionsForUser("user-a", store);
    await setRetention(db, "account-a", RETENTION_7_DAYS);
    await runRetentionSweep(store, NOW);

    store.put("content/v1/90d/key-a/old/", manifest("old", "key-a"));
    await setRetention(db, "account-a", RETENTION_90_DAYS);
    expect(await syncSessionsForUser("user-a", store)).toMatchObject({
      inserted: 0,
    });
    expect(await listSessions("user-a")).toEqual({
      sessions: [],
      nextCursor: null,
    });

    await runRetentionSweep(store, NOW);
    expect(store.names("content/v1/90d/key-a/old/")).toEqual([]);
  });

  it("enforces the API project default of Off on prior content", async () => {
    const { db, project, store } = await seed();
    store.put(
      `content/v1/90d/${project.id}/api1/`,
      manifest("api1", "api-key", {
        surface: "api",
        project_id: project.id,
        key_id: "api-key",
        started_utc: new Date(NOW.valueOf() - 10 * DAY).toISOString(),
      }),
    );
    await syncSessionsForUser("user-a", store);

    await runRetentionSweep(store, NOW);

    expect(store.names(`content/v1/90d/${project.id}/api1/`)).toEqual([]);
    const [row] = await db
      .select()
      .from(storedSessions)
      .where(eq(storedSessions.sessionId, "api1"));
    expect(row?.deletedAt).not.toBeNull();
  });
});

describe("content retention cron route", () => {
  it("refuses requests without the configured secret", async () => {
    await freshDb();
    vi.stubEnv("CRON_SECRET", "test-secret");
    const url = "https://control.example/api/cron/content-retention";

    const missing = await runCron(new Request(url));
    expect(missing.status).toBe(401);
    const wrong = await runCron(
      new Request(url, { headers: { authorization: "Bearer nope" } }),
    );
    expect(wrong.status).toBe(401);
    // Same length, longer and prefix-extended values must all be refused
    // without throwing, whatever their length relative to the secret.
    for (const value of [
      "Bearer test-secreX",
      "Bearer test-secret-and-more",
      "Bearer test-secretX",
    ]) {
      const response = await runCron(
        new Request(url, { headers: { authorization: value } }),
      );
      expect(response.status).toBe(401);
    }
    expect(
      (
        await runCron(
          new Request(url, {
            headers: { authorization: "Bearer test-secret" },
          }),
        )
      ).status,
    ).toBe(200);
  });

  it("logs each run's counts and nothing else", async () => {
    await freshDb();
    vi.stubEnv("CRON_SECRET", "test-secret");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await runCron(
      new Request("https://control.example/api/cron/content-retention", {
        headers: { authorization: "Bearer test-secret" },
      }),
    );
    const body = await response.json();

    expect(info).toHaveBeenCalledTimes(1);
    const [event, line] = info.mock.calls[0] as [string, string];
    expect(event).toBe("retention_sweep.done");
    const logged = JSON.parse(line);
    expect(logged).toMatchObject({
      intentsRecorded: body.intentsRecorded,
      deletionsAttempted: body.deletionsAttempted,
      errors: body.errors,
      scanStatus: body.progress.scanStatus,
      keysRevoked: body.keyRepair.revoked,
    });
    expect(
      Object.values(logged).every((value) =>
        ["number", "boolean", "string"].includes(typeof value),
      ),
    ).toBe(true);
  });

  it("refuses every request when the secret is unset", async () => {
    await freshDb();
    const response = await runCron(
      new Request("https://control.example/api/cron/content-retention", {
        headers: { authorization: "Bearer anything" },
      }),
    );
    expect(response.status).toBe(401);
  });
});
