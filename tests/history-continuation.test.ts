import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/sessions/route";
import {
  accounts,
  contentDeletions,
  contentScanProgress,
  contentScanRetry,
  memberships,
  organizations,
  playgroundGrants,
  projects,
  sessions,
  storedSessions,
  users,
} from "@/db/schema";
import { ContentTooLargeError } from "@/lib/content-blob";
import {
  LeaseLostError,
  advanceIndex,
  claimScan,
  fenced,
  storageIdentity,
} from "@/lib/content-scan";
import { deleteSession } from "@/lib/sessions";
import { syncSessionsForUser, type SyncResult } from "@/lib/session-sync";
import { BlobStore } from "./helpers/blob-store";
import { freshDb } from "./helpers/db";

// The route builds its client from the environment; this lets one test hand
// it the in-memory store. Every other test passes its store explicitly.
const envClient = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/content-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/content-blob")>()),
  contentBlobClientFromEnv: () => envClient.current,
}));

// Acceptance tests for continuation-safe history discovery (#215), written
// against the real sync, PGlite and an in-memory store with Azure's listing
// shape. They assert persisted rows and markers, not call counts alone. This
// is fixture evidence: it proves nothing about live Azure markers or timing.

const NOW = new Date("2026-09-07T00:00:00.000Z");
const PREFIX = "content/v1/7d/key-a/";

const playgroundManifest = (
  JSON.parse(
    readFileSync(
      join(process.cwd(), "contracts", "v1", "speechrelay-contracts.json"),
      "utf8",
    ),
  ) as { examples: { stored_playground_manifest: Record<string, unknown> } }
).examples.stored_playground_manifest;

const manifest = (sessionId: string, keyId = "key-a") => ({
  ...playgroundManifest,
  session_id: sessionId,
  key_id: keyId,
  retention_seconds: 604800,
  started_utc: NOW.toISOString(),
  ended_utc: NOW.toISOString(),
});

const id = (index: number) => `s${String(index).padStart(3, "0")}`;

async function seed() {
  const { db, client } = await freshDb();
  for (const user of ["user-a", "user-b"]) {
    await db.insert(users).values({ id: user, email: `${user}@example.test` });
    await db.insert(accounts).values({
      userId: user,
      type: "oauth",
      provider: "github",
      providerAccountId: `account-${user}`,
    });
  }
  await db.insert(sessions).values({
    sessionToken: "token-a",
    userId: "user-a",
    expires: new Date("2030-01-01T00:00:00.000Z"),
  });
  await db.insert(playgroundGrants).values([
    { keyId: "key-a", provider: "github", providerAccountId: "account-user-a" },
    { keyId: "key-b", provider: "github", providerAccountId: "account-user-b" },
  ]);
  return { db, client, store: new BlobStore() };
}

type Seeded = Awaited<ReturnType<typeof seed>>;

const sync = (store: BlobStore, signal?: AbortSignal) =>
  syncSessionsForUser("user-a", store, { signal });

async function stored(db: Seeded["db"]) {
  return (
    await db.select({ id: storedSessions.sessionId }).from(storedSessions)
  ).map((row) => row.id);
}

/** Lets cooldowns and retry schedules pass without waiting for them. */
async function makeDue(db: Seeded["db"]) {
  await db.execute(
    sql`update content_scan_progress set next_scan_at = clock_timestamp() - interval '1 minute'`,
  );
  await db.execute(
    sql`update content_scan_retry set next_attempt_at = clock_timestamp() - interval '1 minute'`,
  );
}

async function untilComplete(store: BlobStore, limit: number) {
  const results: SyncResult[] = [];
  for (let request = 0; request < limit; request += 1) {
    const result = await sync(store);
    results.push(result);
    if (result.status === "complete") break;
  }
  return results;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  envClient.current = null;
});

describe("history continuation (#215)", () => {
  it("1. reaches directory 501 behind 500 known ones without reading them", async () => {
    const { db, store } = await seed();
    for (let index = 0; index <= 500; index += 1)
      store.put(`${PREFIX}${id(index)}/`, manifest(id(index)));
    await db.insert(storedSessions).values(
      Array.from({ length: 500 }, (_, index) => ({
        sessionId: id(index),
        surface: "playground",
        keyId: "key-a",
        provider: "github",
        providerAccountId: "account-user-a",
        mode: "transcribe",
        startedAt: NOW,
        endedAt: NOW,
        retentionSeconds: 604800,
        expiresAt: new Date(NOW.valueOf() + 604800000),
      })),
    );
    const results = await untilComplete(store, 6);
    expect(results.at(-1)).toEqual({ status: "complete", inserted: 1 });
    expect(results.slice(0, -1).every((r) => r.status === "partial")).toBe(
      true,
    );
    expect(await stored(db)).toContain(id(500));
    // Only the unknown directory was ever read.
    expect(store.reads.every((name) => name.includes(`/${id(500)}/`))).toBe(
      true,
    );
    // 501 directories through PGlite took 4.84 s on green CI runs and 5.08 s
    // on 2026-09-26, so the default five seconds is not a budget for it.
  }, 60_000);

  it("1. thirty unknown directories: partial at 25, then complete", async () => {
    const { db, store } = await seed();
    for (let index = 0; index < 30; index += 1)
      store.put(`${PREFIX}${id(index)}/`, manifest(id(index)));
    expect(await sync(store)).toEqual({
      status: "partial",
      inserted: 25,
      reason: "budget",
      retryAfterSeconds: 1,
    });
    expect(await sync(store)).toEqual({ status: "complete", inserted: 5 });
    expect(await stored(db)).toHaveLength(30);
  });

  it("2. never moves the stored index past undecided work, whatever the entry", async () => {
    const { db, store } = await seed();
    // 24 unknown valid directories use 24 of 25 attempts; entry 25 is known
    // and costs none, 26 is the 25th attempt, and 27 onward must wait.
    for (let index = 0; index < 24; index += 1)
      store.put(`${PREFIX}${id(index)}/`, manifest(id(index)));
    store.put(`${PREFIX}${id(24)}/`, manifest(id(24)));
    await db.insert(storedSessions).values({
      sessionId: id(24),
      surface: "playground",
      keyId: "key-a",
      provider: "github",
      providerAccountId: "account-user-a",
      mode: "transcribe",
      startedAt: NOW,
      endedAt: NOW,
      retentionSeconds: 604800,
      expiresAt: new Date(NOW.valueOf() + 604800000),
    });
    store.put(`${PREFIX}${id(25)}/`, "not json");
    store.put(`${PREFIX}${id(26)}/`, manifest(id(26)));
    store.blobs.delete(`${PREFIX}${id(27)}/manifest.json`);
    store.blobs.set(`${PREFIX}${id(27)}/audio.wav`, "RIFF");
    store.put(`${PREFIX}${id(28)}/`, manifest(id(28)));
    store.put(`${PREFIX}${id(29)}/`, manifest(id(29)));
    const read = store.readText.bind(store);
    store.readText = async (name: string) => {
      if (name === `${PREFIX}${id(28)}/transcript.jsonl`)
        throw new ContentTooLargeError();
      if (name === `${PREFIX}${id(29)}/manifest.json`)
        throw Object.assign(new Error("reset"), { name: "RestError" });
      return read(name);
    };

    await sync(store);
    const [progress] = await db
      .select()
      .from(contentScanProgress)
      .where(eq(contentScanProgress.tier, "7d"));
    // Page one: 24 inserted and one known, which cost no attempt. Page two
    // was fetched on the key's second turn; its first entry (malformed) used
    // the 25th attempt, so the stored index stops before s026.
    expect(await stored(db)).toHaveLength(25);
    expect(progress?.pageEntries).toHaveLength(5);
    expect(progress?.pageIndex).toBe(1);

    await sync(store);
    const retries = await db
      .select({
        prefix: contentScanRetry.blobPrefix,
        reason: contentScanRetry.reason,
      })
      .from(contentScanRetry);
    expect(
      Object.fromEntries(
        retries.map((r) => [r.prefix.slice(-5, -1), r.reason]),
      ),
    ).toEqual({
      [id(25)]: "malformed",
      [id(27)]: "missing",
      [id(28)]: "oversized",
      [id(29)]: "transient",
    });
    expect(await stored(db)).toContain(id(26));
  });

  it("2. twenty-five invalid directories cannot starve a valid later one", async () => {
    const { db, store } = await seed();
    for (let index = 0; index < 25; index += 1)
      store.put(`${PREFIX}${id(index)}/`, "not json");
    store.put(`${PREFIX}${id(25)}/`, manifest(id(25)));
    expect(await sync(store)).toMatchObject({ status: "partial", inserted: 0 });
    expect(await sync(store)).toMatchObject({
      status: "partial",
      reason: "retry",
      inserted: 1,
    });
    expect(await stored(db)).toEqual([id(25)]);
  });

  it("3. an empty page with a marker is not the end, and a wrap finds late content on both sides", async () => {
    const { db, store } = await seed();
    store.put(`${PREFIX}m1/`, manifest("m1"));
    const page = store.listSessionDirectoryPage.bind(store);
    let first = true;
    store.listSessionDirectoryPage = async (input) => {
      if (first && input.prefix === PREFIX) {
        first = false;
        await page(input);
        return {
          entries: [],
          nextToken: Buffer.from("a").toString("base64url"),
        };
      }
      return page(input);
    };
    expect(await sync(store)).toEqual({ status: "complete", inserted: 1 });
    // The empty page's marker was followed, not taken as the end.
    expect(
      store.listings
        .filter((call) => call.prefix === PREFIX)
        .map((call) => call.token),
    ).toEqual([null, Buffer.from("a").toString("base64url")]);
    // During the cooldown a completed traversal stays complete.
    store.put(`${PREFIX}a0/`, manifest("a0"));
    store.put(`${PREFIX}z9/`, manifest("z9"));
    expect(await sync(store)).toEqual({ status: "complete", inserted: 0 });
    await makeDue(db);
    expect(await sync(store)).toEqual({ status: "complete", inserted: 2 });
    expect((await stored(db)).sort()).toEqual(["a0", "m1", "z9"]);
  });

  it("4. a failed decision leaves the index in place, and the retry inserts once", async () => {
    const { db, client, store } = await seed();
    store.put(`${PREFIX}s1/`, manifest("s1"));
    store.put(`${PREFIX}s2/`, manifest("s2"));
    // Fails the decision transaction's insert. (A constraint rather than a
    // PL/pgSQL raise: PGlite leaves its session aborted after the latter.)
    await client.exec(
      `alter table stored_sessions add constraint fail_s1 check (session_id <> 's1')`,
    );
    expect(await sync(store)).toMatchObject({ status: "failed", inserted: 0 });
    const [progress] = await db
      .select()
      .from(contentScanProgress)
      .where(eq(contentScanProgress.tier, "7d"));
    expect(progress?.pageIndex).toBe(0);
    expect(progress?.pageEntries).toHaveLength(2);
    expect(progress?.leaseId).toBeNull();
    await client.exec(`alter table stored_sessions drop constraint fail_s1`);
    expect(await sync(store)).toEqual({ status: "complete", inserted: 2 });
    expect((await stored(db)).sort()).toEqual(["s1", "s2"]);
  });

  it("4. an exhausted page left by a crash is promoted, not re-listed", async () => {
    const { db, store } = await seed();
    store.put(`${PREFIX}s1/`, manifest("s1"));
    await sync(store);
    const key = {
      purpose: "history" as const,
      storageIdentity: storageIdentity(),
      ownerKind: "playground" as const,
      ownerId: "key-a",
      tier: "7d",
    };
    await db
      .update(contentScanProgress)
      .set({
        pageEntries: [
          { kind: "directory", sessionId: "s1", blobPrefix: `${PREFIX}s1/` },
        ],
        pageIndex: 1,
        completedAt: null,
        nextScanAt: sql`clock_timestamp() - interval '1 minute'`,
      })
      .where(eq(contentScanProgress.tier, "7d"));
    store.listings.length = 0;
    expect(await sync(store)).toEqual({ status: "complete", inserted: 0 });
    expect(store.listings.some((call) => call.prefix === PREFIX)).toBe(false);
    const claim = await claimScan(db, key);
    expect(claim?.completed).toBe(true);
  });

  it("4. an expired or stolen lease cannot commit", async () => {
    const { db, store } = await seed();
    store.put(`${PREFIX}s1/`, manifest("s1"));
    await sync(store);
    const key = {
      purpose: "history" as const,
      storageIdentity: storageIdentity(),
      ownerKind: "playground" as const,
      ownerId: "key-a",
      tier: "7d",
    };
    const first = await claimScan(db, key);
    await db
      .update(contentScanProgress)
      .set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(contentScanProgress.tier, "7d"));
    const thief = await claimScan(db, key);
    expect(thief).not.toBeNull();
    await expect(
      fenced(db, first!, (tx) => advanceIndex(tx, first!)),
    ).rejects.toBeInstanceOf(LeaseLostError);
  });

  it("5. a held lease reports busy, and a failing owner does not stop the others", async () => {
    const { db, store } = await seed();
    await db.insert(playgroundGrants).values({
      keyId: "key-c",
      provider: "github",
      providerAccountId: "account-user-a",
    });
    store.put(`${PREFIX}s1/`, manifest("s1"));
    store.put("content/v1/7d/key-c/c1/", manifest("c1", "key-c"));
    const busy = await claimScan(db, {
      purpose: "history",
      storageIdentity: storageIdentity(),
      ownerKind: "playground",
      ownerId: "key-c",
      tier: "7d",
    });
    expect(busy).not.toBeNull();
    const result = await sync(store);
    expect(result).toMatchObject({ status: "partial", reason: "busy" });
    expect(await stored(db)).toEqual(["s1"]);

    // key-a now fails every listing; key-c still progresses.
    await db
      .update(contentScanProgress)
      .set({ leaseId: null, leaseUntil: null })
      .where(eq(contentScanProgress.ownerId, "key-c"));
    await makeDue(db);
    store.onList = (prefix) => {
      if (prefix.includes("/key-a/")) throw new Error("outage");
    };
    expect(await sync(store)).toMatchObject({ status: "failed" });
    expect((await stored(db)).sort()).toEqual(["c1", "s1"]);
  });

  it("5. a marker error restarts only its scan and keeps deferred work", async () => {
    const { db, store } = await seed();
    for (let index = 0; index < 30; index += 1)
      store.put(
        `${PREFIX}${id(index)}/`,
        index === 0 ? "bad" : manifest(id(index)),
      );
    await sync(store);
    // As after a crash between promoting page one and saving page two: the
    // next turn must list from the stored marker.
    await db
      .update(contentScanProgress)
      .set({ pageEntries: null, pageNextToken: null, pageIndex: 0 })
      .where(eq(contentScanProgress.tier, "7d"));
    store.onList = (prefix, token) => {
      if (prefix === PREFIX && token !== null) throw new Error("bad marker");
    };
    expect(await sync(store)).toMatchObject({
      status: "partial",
      reason: "retry",
    });
    const [progress] = await db
      .select()
      .from(contentScanProgress)
      .where(eq(contentScanProgress.tier, "7d"));
    expect(progress?.restartRequired).toBe(true);
    expect(await db.select().from(contentScanRetry)).toHaveLength(1);
    store.onList = undefined;
    await makeDue(db);
    await untilComplete(store, 4);
    const [restarted] = await db
      .select()
      .from(contentScanProgress)
      .where(eq(contentScanProgress.tier, "7d"));
    expect(restarted?.restartRequired).toBe(false);
    expect(await stored(db)).toHaveLength(29);
    expect(await db.select().from(contentScanRetry)).toHaveLength(1);
  });

  it("6. never lists another account and inserts nothing after access or content is withdrawn mid-read", async () => {
    const { db, store } = await seed();
    const [organization] = await db
      .insert(organizations)
      .values({ name: "O", slug: "o" })
      .returning();
    const [project] = await db
      .insert(projects)
      .values({
        name: "P",
        slug: "p",
        organizationId: organization!.id,
        contentRetentionSeconds: 2592000,
      })
      .returning();
    await db.insert(memberships).values({
      organizationId: organization!.id,
      userId: "user-a",
      role: "member",
    });
    const apiPrefix = `content/v1/7d/${project!.id}/`;
    store.put(`${apiPrefix}api1/`, {
      ...manifest("api1", "api-key"),
      surface: "api",
      project_id: project!.id,
    });
    store.put(`${PREFIX}gone/`, manifest("gone"));
    store.put(`${PREFIX}deleted/`, manifest("deleted"));
    store.put("content/v1/7d/key-b/b1/", manifest("b1", "key-b"));
    store.onRead = async (name) => {
      if (name === `${apiPrefix}api1/manifest.json`)
        await db.delete(memberships).where(eq(memberships.userId, "user-a"));
      if (name === `${PREFIX}deleted/manifest.json`)
        await db.insert(contentDeletions).values({
          owner: "key-a",
          sessionId: "deleted",
          requestedAt: NOW,
          settleAfter: NOW,
        });
      if (name === `${PREFIX}gone/manifest.json`)
        await db.insert(contentDeletions).values({
          owner: "key-a",
          sessionId: "",
          requestedAt: NOW,
          settleAfter: NOW,
        });
    };
    await sync(store);
    expect(await stored(db)).toEqual([]);
    expect(store.listings.some((call) => call.prefix.includes("key-b"))).toBe(
      false,
    );

    // A session deleted after sync never comes back through a wrap.
    const second = await seed();
    second.store.put(`${PREFIX}s1/`, manifest("s1"));
    await syncSessionsForUser("user-a", second.store);
    await deleteSession("user-a", "s1", null);
    second.store.put(`${PREFIX}s1/`, manifest("s1"));
    await makeDue(second.db);
    await syncSessionsForUser("user-a", second.store);
    const [row] = await second.db
      .select()
      .from(storedSessions)
      .where(eq(storedSessions.sessionId, "s1"));
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.transcriptJsonl).toBeNull();
  });

  it("6. a late upload under a completed session intent reopens it", async () => {
    const { db, store } = await seed();
    await db.insert(contentDeletions).values({
      owner: "key-a",
      sessionId: "late",
      requestedAt: NOW,
      settleAfter: NOW,
      completedAt: NOW,
    });
    store.put(`${PREFIX}late/`, manifest("late"));
    const read = store.readText.bind(store);
    store.readText = async (name) => read(name);
    await sync(store);
    expect(await stored(db)).toEqual([]);
    expect(store.reads).toEqual([]);
    const [intent] = await db.select().from(contentDeletions);
    // Reopened for physical removal; the same request's bounded deletion
    // then removes the blobs.
    expect(store.names(`${PREFIX}late/`)).toEqual([]);
    expect(intent?.attempts).toBeGreaterThan(0);
  });

  it("5. a deferred directory that disappears is probed and cleared, and history completes", async () => {
    const { db, store } = await seed();
    store.blobs.set(`${PREFIX}half/audio.wav`, "RIFF");
    expect(await sync(store)).toMatchObject({ reason: "retry" });
    store.blobs.delete(`${PREFIX}half/audio.wav`);
    const results: SyncResult[] = [];
    for (
      let request = 0;
      request < 4 && results.at(-1)?.status !== "complete";
      request += 1
    ) {
      await makeDue(db);
      results.push(await sync(store));
    }
    expect(results.at(-1)).toEqual({ status: "complete", inserted: 0 });
    expect(await db.select().from(contentScanRetry)).toEqual([]);
  });

  it("6. a deferred session stored or deleted meanwhile is settled without a read", async () => {
    const { db, store } = await seed();
    store.put(`${PREFIX}s1/`, manifest("s1"));
    store.put(`${PREFIX}s2/`, manifest("s2"));
    const read = store.readText.bind(store);
    let failing = true;
    store.readText = async (name: string) => {
      if (failing)
        throw Object.assign(new Error("reset"), { name: "RestError" });
      return read(name);
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sync(store)).toMatchObject({ reason: "retry" });
    failing = false;
    // Another tab stored s1; the user deleted s2 before it was ever synced.
    await db.insert(storedSessions).values({
      sessionId: "s1",
      surface: "playground",
      keyId: "key-a",
      provider: "github",
      providerAccountId: "account-user-a",
      mode: "transcribe",
      startedAt: NOW,
      endedAt: NOW,
      retentionSeconds: 604800,
      expiresAt: new Date(NOW.valueOf() + 604800000),
    });
    await db.insert(contentDeletions).values({
      owner: "key-a",
      sessionId: "s2",
      requestedAt: NOW,
      settleAfter: NOW,
      completedAt: NOW,
    });
    await db.execute(
      sql`update content_scan_retry set next_attempt_at = clock_timestamp() - interval '1 minute'`,
    );
    store.reads.length = 0;
    await sync(store);
    expect(store.reads).toEqual([]);
    expect(await db.select().from(contentScanRetry)).toEqual([]);
    // Content still present under a completed intent: removal runs again.
    const [intent] = await db
      .select()
      .from(contentDeletions)
      .where(eq(contentDeletions.sessionId, "s2"));
    expect(intent?.attempts).toBeGreaterThan(0);
  });

  it("6. a deleted stored session whose blobs reappear reopens its intent", async () => {
    const { db, store } = await seed();
    store.put(`${PREFIX}s1/`, manifest("s1"));
    await sync(store);
    await deleteSession("user-a", "s1", null);
    await db
      .update(contentDeletions)
      .set({ completedAt: NOW })
      .where(eq(contentDeletions.sessionId, "s1"));
    await makeDue(db);
    store.reads.length = 0;
    await sync(store);
    expect(store.reads).toEqual([]);
    const [row] = await db
      .select()
      .from(storedSessions)
      .where(eq(storedSessions.sessionId, "s1"));
    expect(row?.deletedAt).not.toBeNull();
    // Reopened, then attempted by the same request's bounded deletion.
    expect(store.names(`${PREFIX}s1/`)).toEqual([]);
  });

  it("6. a stored session id under another owner's directory is an error, not a skip", async () => {
    const { db, store } = await seed();
    await db.insert(storedSessions).values({
      sessionId: "shared",
      surface: "playground",
      keyId: "key-b",
      provider: "github",
      providerAccountId: "account-user-b",
      mode: "transcribe",
      startedAt: NOW,
      endedAt: NOW,
      retentionSeconds: 604800,
      expiresAt: new Date(NOW.valueOf() + 604800000),
    });
    store.put(`${PREFIX}shared/`, manifest("shared"));
    expect(await sync(store)).toMatchObject({
      status: "partial",
      reason: "retry",
    });
    expect(store.reads).toEqual([]);
    const [retry] = await db.select().from(contentScanRetry);
    expect(retry?.reason).toBe("owner_mismatch");
  });

  it("7. an abort or a spent budget leaves safe progress and logs no path", async () => {
    const { db, store } = await seed();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (let index = 0; index < 3; index += 1)
      store.put(`${PREFIX}${id(index)}/`, manifest(id(index)));
    const controller = new AbortController();
    store.onRead = (name) => {
      if (name.includes(id(1))) controller.abort();
    };
    const aborted = await sync(store, controller.signal);
    expect(aborted.status).not.toBe("complete");
    const [progress] = await db
      .select()
      .from(contentScanProgress)
      .where(eq(contentScanProgress.tier, "7d"));
    expect(progress?.pageIndex).toBe(1);
    expect(progress?.leaseId).toBeNull();

    // The clock passes the ten-second budget during a read: nothing starts
    // afterwards, and the unread directory stays for the next request.
    store.onRead = (name) => {
      if (name.includes(id(1))) vi.setSystemTime(NOW.valueOf() + 11_000);
    };
    await sync(store);
    expect(store.reads.filter((name) => name.includes(id(2)))).toEqual([]);
    vi.setSystemTime(NOW);
    store.onRead = undefined;
    expect(await untilComplete(store, 3)).toContainEqual(
      expect.objectContaining({ status: "complete" }),
    );
    expect((await stored(db)).sort()).toEqual([id(0), id(1), id(2)]);
    const logged = errors.mock.calls.flat().join("\n");
    expect(logged).not.toContain("content/");
    expect(logged).not.toContain("key-a");
  });

  it("7. a corrupt stored page fails closed and restarts the scan", async () => {
    const { db, store } = await seed();
    store.put(`${PREFIX}s1/`, manifest("s1"));
    await sync(store);
    await db
      .update(contentScanProgress)
      .set({
        pageEntries: [
          {
            kind: "directory",
            sessionId: "x",
            blobPrefix: "content/v1/7d/key-b/x/",
          },
        ],
        completedAt: null,
        nextScanAt: sql`clock_timestamp() - interval '1 minute'`,
      })
      .where(eq(contentScanProgress.tier, "7d"));
    store.reads.length = 0;
    await untilComplete(store, 2);
    expect(store.reads.some((name) => name.includes("key-b"))).toBe(false);
  });

  it("8. without the scan tables history fails closed and stored rows stay readable", async () => {
    const { db } = await freshDb({ before: "0015_true_scream" });
    await db.insert(users).values({ id: "user-a", email: "a@example.test" });
    await db.insert(sessions).values({
      sessionToken: "token-a",
      userId: "user-a",
      expires: new Date("2030-01-01T00:00:00.000Z"),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await syncSessionsForUser("user-a", new BlobStore())).toEqual({
      status: "failed",
      inserted: 0,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("8. cleanup removes progress for a vanished owner and keeps its tombstone", async () => {
    const { db, store } = await seed();
    store.put(`${PREFIX}s1/`, manifest("s1"));
    await sync(store);
    await db.insert(contentDeletions).values({
      owner: "key-a",
      sessionId: "",
      requestedAt: NOW,
      settleAfter: NOW,
    });
    await db
      .delete(playgroundGrants)
      .where(eq(playgroundGrants.keyId, "key-a"));
    await sync(store);
    expect(await db.select().from(contentScanProgress)).toEqual([]);
    expect(await db.select().from(contentDeletions)).toHaveLength(1);
  });

  it("9. the API keeps legacy sync honest and pages SQL independently", async () => {
    const { store } = await seed();
    for (let index = 0; index < 30; index += 1)
      store.put(`${PREFIX}${id(index)}/`, manifest(id(index)));
    envClient.current = store;
    const call = async () =>
      (await (
        await list(
          new Request("https://control.example/api/sessions", {
            headers: { cookie: "authjs.session-token=token-a" },
          }),
        )
      ).json()) as {
        sessions: unknown[];
        sync: string;
        sync_progress: SyncResult;
        next_cursor: string | null;
      };
    const partial = await call();
    // An old client sees "failed", never a complete empty list.
    expect(partial.sync).toBe("failed");
    expect(partial.sync_progress).toMatchObject({
      status: "partial",
      inserted: 25,
    });
    expect(partial.sessions).toHaveLength(25);
    const complete = await call();
    expect(complete.sync).toBe("complete");
    expect(complete.sync_progress).toEqual({ status: "complete", inserted: 5 });
    expect(complete.sessions).toHaveLength(30);
    expect(complete.next_cursor).toBeNull();
  });

  it("9. an empty complete scope and a failure after inserts report honestly", async () => {
    const { db, store } = await seed();
    expect(await sync(store)).toEqual({ status: "complete", inserted: 0 });

    await db.insert(playgroundGrants).values({
      keyId: "key-z",
      provider: "github",
      providerAccountId: "account-user-a",
    });
    await makeDue(db);
    store.put(`${PREFIX}s1/`, manifest("s1"));
    store.onList = (prefix) => {
      if (prefix.includes("/key-z/")) throw new Error("outage");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sync(store)).toEqual({ status: "failed", inserted: 1 });
    expect(await stored(db)).toEqual(["s1"]);
    expect(await syncSessionsForUser("user-a", null)).toEqual({
      status: "unconfigured",
      inserted: 0,
    });
  });

  it("10. one history load finds a new session behind many older grants (#243)", async () => {
    const { db, store } = await seed();
    // PGlite's clock is the faked Date; each request is stamped a second
    // later, as real ones are, so least-recently-served order is meaningful.
    let clock = NOW.valueOf();
    const request = async () => {
      clock += 1000;
      vi.setSystemTime(clock);
      return sync(store);
    };
    // Every playground token is its own owner with three tiers. Seven earlier
    // grants past their upload window give 21 keys, more than one request's
    // nine listing pages.
    const older = Array.from({ length: 7 }, (_, index) => `key-old-${index}`);
    await db.insert(playgroundGrants).values(
      older.map((keyId) => ({
        keyId,
        provider: "github",
        providerAccountId: "account-user-a",
        grantedAt: sql`clock_timestamp() - interval '3 days'`,
        expiresAt: sql`clock_timestamp() - interval '3 days'`,
      })),
    );
    for (const keyId of older)
      store.put(
        `content/v1/7d/${keyId}/${keyId}-s/`,
        manifest(`${keyId}-s`, keyId),
      );
    for (let requests = 0; (await request()).status !== "complete"; requests++)
      expect(requests).toBeLessThan(10);

    // The new grant is listed while its session is still uploading, so it has
    // been served more recently than most older keys when the upload lands.
    await db.insert(playgroundGrants).values({
      keyId: "key-new",
      provider: "github",
      providerAccountId: "account-user-a",
      grantedAt: sql`clock_timestamp()`,
      expiresAt: sql`clock_timestamp() + interval '10 minutes'`,
    });
    await makeDue(db);
    await request();
    store.put("content/v1/7d/key-new/fresh/", manifest("fresh", "key-new"));
    await makeDue(db);

    expect(await request()).toMatchObject({ inserted: 1 });
    expect(await stored(db)).toContain("fresh");
  });
});
