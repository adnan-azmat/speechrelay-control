import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as erase } from "@/app/api/account/content-erasure/route";
import type { ContentBlobClient } from "@/lib/content-blob";
import {
  LATE_UPLOAD_GRACE_MS,
  playgroundErasureStatus,
  requestPlaygroundErasure,
  retryContentDeletions,
  retryContentDeletionsForOwners,
} from "@/lib/content-deletion";
import { deleteSession } from "@/lib/sessions";
import { syncSessionsForUser } from "@/lib/session-sync";
import {
  accounts,
  contentDeletions,
  memberships,
  organizations,
  playgroundGrants,
  playgroundLedger,
  projects,
  sessions,
  storedSessions,
  users,
} from "@/db/schema";
import { BlobStore } from "./helpers/blob-store";
import { freshDb } from "./helpers/db";

const NOW = new Date("2026-09-07T00:00:00.000Z");
const AFTER_GRACE = new Date(NOW.valueOf() + LATE_UPLOAD_GRACE_MS + 1000);

const playgroundManifest = (
  JSON.parse(
    readFileSync(
      join(process.cwd(), "contracts", "v1", "speechrelay-contracts.json"),
      "utf8",
    ),
  ) as { examples: { stored_playground_manifest: Record<string, unknown> } }
).examples.stored_playground_manifest;

function manifest(sessionId: string, keyId: string, overrides = {}) {
  return {
    ...playgroundManifest,
    session_id: sessionId,
    key_id: keyId,
    retention_seconds: 604800,
    started_utc: NOW.toISOString(),
    ended_utc: NOW.toISOString(),
    ...overrides,
  };
}

async function addUser(
  db: Awaited<ReturnType<typeof freshDb>>["db"],
  name: string,
) {
  await db
    .insert(users)
    .values({ id: `user-${name}`, email: `${name}@example.test` });
  await db.insert(accounts).values({
    userId: `user-${name}`,
    type: "oauth",
    provider: "github",
    providerAccountId: `account-${name}`,
  });
}

// User a has a synced key (key-a) and an older key whose session was never
// viewed (key-old); user b shares a's organization and has key-b.
async function seed() {
  const { db } = await freshDb();
  await addUser(db, "a");
  await addUser(db, "b");
  await db.insert(sessions).values({
    sessionToken: "token-a",
    userId: "user-a",
    expires: new Date("2030-01-01T00:00:00.000Z"),
  });
  await db.insert(playgroundGrants).values(
    [
      ["key-a", "account-a"],
      ["key-old", "account-a"],
      ["key-b", "account-b"],
    ].map(([keyId, providerAccountId]) => ({
      keyId: keyId as string,
      provider: "github",
      providerAccountId: providerAccountId as string,
      grantedAt: NOW,
      expiresAt: NOW,
      settledAudioSeconds: 5,
    })),
  );
  await db.insert(playgroundLedger).values({
    provider: "github",
    providerAccountId: "account-a",
    consumedAudioSeconds: 10,
  });
  const [organization] = await db
    .insert(organizations)
    .values({ name: "Organization", slug: "organization" })
    .returning();
  if (!organization) throw new Error("seed organization");
  const [project] = await db
    .insert(projects)
    // API content defaults to Off; this project keeps it for 30 days so its
    // session is history, not an immediate deletion.
    .values({
      name: "P",
      slug: "p",
      organizationId: organization.id,
      contentRetentionSeconds: 2592000,
    })
    .returning();
  if (!project) throw new Error("seed project");
  await db.insert(memberships).values(
    ["user-a", "user-b"].map((userId) => ({
      organizationId: organization.id,
      userId,
      role: "member" as const,
    })),
  );

  const store = new BlobStore();
  store.put("content/v1/7d/key-a/s1/", manifest("s1", "key-a"));
  store.put("content/v1/7d/key-a/s2/", manifest("s2", "key-a"));
  store.put(
    "content/v1/30d/key-old/unviewed/",
    manifest("unviewed", "key-old"),
  );
  store.put("content/v1/7d/key-b/b1/", manifest("b1", "key-b"));
  store.put(
    `content/v1/7d/${project.id}/api1/`,
    manifest("api1", "api-key", { surface: "api", project_id: project.id }),
  );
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
});

describe("content deletion", () => {
  it("deletes one session's blobs through a failure and a late upload", async () => {
    const { db, store } = await seed();
    await syncSessionsForUser("user-a", store);
    const untouched = [...store.blobs.keys()].filter(
      (name) => !name.includes("/s1/"),
    );

    store.deletesBeforeFailure = 1;
    expect(await deleteSession("user-a", "s1", store)).toEqual({
      session_id: "s1",
    });
    // The manifest went first, so the half-deleted directory cannot sync back.
    expect(store.names("content/v1/7d/key-a/s1/")).toHaveLength(2);
    expect(store.blobs.has("content/v1/7d/key-a/s1/manifest.json")).toBe(false);

    store.deletesBeforeFailure = Infinity;
    await retryContentDeletions("user-a", store, NOW);
    expect(store.names("content/v1/7d/key-a/s1/")).toEqual([]);
    const [intent] = await db.select().from(contentDeletions);
    expect(intent).toMatchObject({ attempts: 2, completedAt: null });

    // A worker retry re-uploads after deletion was requested.
    store.put("content/v1/7d/key-a/s1/", manifest("s1", "key-a"));
    await retryContentDeletions("user-a", store, AFTER_GRACE);
    expect(store.names("content/v1/7d/key-a/s1/")).toEqual([]);
    // A pass that found content never completes the intent; only a later
    // pass that lists every tier empty does.
    expect(
      (await db.select().from(contentDeletions))[0]?.completedAt,
    ).toBeNull();
    await retryContentDeletions("user-a", store, AFTER_GRACE);
    expect((await db.select().from(contentDeletions))[0]?.completedAt).toEqual(
      AFTER_GRACE,
    );

    expect([...store.blobs.keys()].sort()).toEqual(untouched.sort());
    const [row] = await db
      .select()
      .from(storedSessions)
      .where(eq(storedSessions.sessionId, "s1"));
    expect(row).toMatchObject({
      transcriptJsonl: null,
      audioSeconds: playgroundManifest.audio_seconds,
    });
    expect(row?.deletedAt).not.toBeNull();
  });

  it("starts no blob work for a cancelled request and keeps the intent", async () => {
    const { db, store } = await seed();
    await syncSessionsForUser("user-a", store);
    store.deletesBeforeFailure = 0;
    await deleteSession("user-a", "s1", store);
    const before = await db.select().from(contentDeletions);
    store.deletesBeforeFailure = Infinity;
    const listings = store.listings.length;

    expect(
      await retryContentDeletionsForOwners(
        ["key-a"],
        store,
        NOW,
        AbortSignal.abort(),
      ),
    ).toEqual({ attempted: 0, failed: 0, pages: 0 });
    expect(store.listings.length).toBe(listings);
    expect(await db.select().from(contentDeletions)).toEqual(before);
  });

  it("erases every playground key of the account and nothing the organization owns", async () => {
    const { db, project, store } = await seed();
    await syncSessionsForUser("user-a", store);
    await syncSessionsForUser("user-b", store);
    const grantsBefore = await db.select().from(playgroundGrants);

    const response = await erase(
      new Request("https://control.example/api/account/content-erasure", {
        method: "POST",
        headers: {
          origin: "https://control.example",
          cookie: "authjs.session-token=token-a",
        },
      }),
    );
    // Without a configured blob client nothing is removed yet.
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: "pending" });
    store.deletesBeforeFailure = 2;
    expect(await requestPlaygroundErasure("user-a", store)).toEqual({
      status: "pending",
    });
    store.deletesBeforeFailure = Infinity;
    // A request retries within three listing pages, one per tier, so the two
    // erased keys take one request each, least recently attempted first.
    // Each request is stamped later, as real ones are.
    await retryContentDeletions("user-a", store, new Date(NOW.valueOf() + 1));
    await retryContentDeletions("user-a", store, new Date(NOW.valueOf() + 2));
    expect(store.names("content/v1/7d/key-a/")).toEqual([]);
    expect(store.names("content/v1/30d/key-old/")).toEqual([]);

    // A session in flight at erasure lands later and is never shown, even when
    // the deletion attempt during that sync fails.
    store.put("content/v1/7d/key-a/late/", manifest("late", "key-a"));
    store.deletesBeforeFailure = 0;
    expect(await syncSessionsForUser("user-a", store)).toEqual({
      status: "complete",
      inserted: 0,
    });
    store.deletesBeforeFailure = Infinity;
    expect(await playgroundErasureStatus("user-a")).toEqual({
      status: "pending",
    });
    // One request per key, and one more to confirm key-a empty after the
    // late upload was deleted.
    for (let request = 0; request < 3; request += 1)
      await retryContentDeletions(
        "user-a",
        store,
        new Date(AFTER_GRACE.valueOf() + request),
      );
    expect(store.names("content/v1/7d/key-a/")).toEqual([]);
    expect(await playgroundErasureStatus("user-a")).toEqual({
      status: "complete",
    });

    expect(store.names("content/v1/7d/key-b/b1/")).toHaveLength(3);
    expect(store.names(`content/v1/7d/${project.id}/api1/`)).toHaveLength(3);
    expect(store.blobs.has("content/usage/2026-09-07.jsonl")).toBe(true);
    expect(store.blobs.has("models/v1/model.onnx")).toBe(true);
    const rows = await db.select().from(storedSessions);
    for (const row of rows) {
      expect(row.deletedAt === null).toBe(
        row.providerAccountId !== "account-a",
      );
    }
    expect(await db.select().from(playgroundGrants)).toEqual(grantsBefore);
    expect((await db.select().from(playgroundLedger))[0]).toMatchObject({
      consumedAudioSeconds: 10,
    });
  });
});
