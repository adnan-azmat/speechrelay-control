import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountDeletions,
  contentDeletions,
  contentScanProgress,
  contentSweepState,
  playgroundGrants,
  playgroundSettings,
  storedSessions,
  users,
} from "@/db/schema";
import { finalizePendingAccountDeletions } from "@/lib/account-deletion";
import { ContentTooLargeError } from "@/lib/content-blob";
import { RETENTION_7_DAYS, RETENTION_90_DAYS } from "@/lib/retention";
import { runRetentionSweep } from "@/lib/retention-sweep";
import { BlobStore } from "./helpers/blob-store";
import { freshDb } from "./helpers/db";

// Acceptance tests for bounded, resumable retention discovery (#216), written
// against the real sweep, PGlite and the in-memory store with Azure's listing
// shape. Fixture evidence only: nothing here proves live Azure behaviour.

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

/** A 90-day session started ten days ago: expired under a 7-day setting. */
const expired = (sessionId: string, keyId: string) => ({
  ...playgroundManifest,
  session_id: sessionId,
  key_id: keyId,
  project_id: null,
  retention_seconds: RETENTION_90_DAYS,
  started_utc: new Date(NOW.valueOf() - 10 * DAY).toISOString(),
  ended_utc: new Date(NOW.valueOf() - 10 * DAY + 60_000).toISOString(),
});

const id = (index: number) => `s${String(index).padStart(3, "0")}`;

/** Playground grants whose accounts keep content for seven days. */
async function seed(keys: string[]) {
  const { db } = await freshDb();
  for (const key of keys) {
    await db.insert(playgroundGrants).values({
      keyId: key,
      provider: "github",
      providerAccountId: `account-${key}`,
      grantedAt: NOW,
      expiresAt: NOW,
    });
    await db.insert(playgroundSettings).values({
      provider: "github",
      providerAccountId: `account-${key}`,
      retentionSeconds: RETENTION_7_DAYS,
    });
  }
  return { db, store: new BlobStore() };
}

type Db = Awaited<ReturnType<typeof seed>>["db"];

async function intents(db: Db) {
  return (await db.select().from(contentDeletions))
    .map((row) => `${row.owner}/${row.sessionId}`)
    .sort();
}

/** A day passes between cron runs; cooldowns and retry schedules are due. */
async function nextDay(db: Db) {
  await db.execute(
    sql`update content_scan_progress set next_scan_at = clock_timestamp() - interval '1 minute'`,
  );
  await db.execute(
    sql`update content_scan_retry set next_attempt_at = clock_timestamp() - interval '1 minute'`,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("retention continuation (#216)", () => {
  it("#212: a failed middle owner is retried on the next run, not skipped", async () => {
    const { db, store } = await seed(["key-a", "key-b", "key-c"]);
    for (const key of ["key-a", "key-b", "key-c"])
      store.put(`content/v1/90d/${key}/s-${key}/`, expired(`s-${key}`, key));
    // Old binaries still read the legacy owner cursor during a rollback.
    await db.insert(contentSweepState).values({
      id: "singleton",
      ownerCursor: "playground:key-b",
      updatedAt: NOW,
    });
    let failB = true;
    store.onList = (prefix) => {
      if (failB && prefix.startsWith("content/v1/90d/key-b/"))
        throw new Error("injected listing failure");
    };

    const first = await runRetentionSweep(store, NOW);
    expect(await intents(db)).toEqual(["key-a/s-key-a", "key-c/s-key-c"]);
    expect(first.progress.scanStatus).toBe("failed");
    expect(first.errors).toBeGreaterThan(0);

    failB = false;
    await nextDay(db);
    const second = await runRetentionSweep(store, NOW);
    expect(await intents(db)).toContain("key-b/s-key-b");
    expect(second).toMatchObject({
      ownersScanned: 3,
      ownersPending: 0,
      progress: { scanStatus: "complete", deferredDirectories: 0 },
    });
    expect(await db.select().from(contentSweepState)).toEqual([
      { id: "singleton", ownerCursor: "playground:key-b", updatedAt: NOW },
    ]);
  });

  it("#212: a deadline that passes during listing starts no further I/O", async () => {
    const { db, store } = await seed(["key-a"]);
    store.put("content/v1/90d/key-a/s1/", expired("s1", "key-a"));
    store.put("content/v1/90d/key-a/s2/", expired("s2", "key-a"));
    store.onList = (prefix) => {
      if (!prefix.startsWith("content/v1/90d/")) return;
      store.onList = undefined;
      vi.setSystemTime(NOW.valueOf() + 51_000);
    };

    await runRetentionSweep(store, NOW);

    expect(store.reads).toEqual([]);
    expect(store.names("content/v1/90d/key-a/")).toHaveLength(6);
    expect(await intents(db)).toEqual([]);
    // Nothing is checkpointed after the deadline either: the page is fetched
    // again next run.
    const [progress] = await db
      .select()
      .from(contentScanProgress)
      .where(eq(contentScanProgress.tier, "90d"));
    expect(progress?.pageEntries ?? null).toBeNull();
  });

  it("a permanently failing first owner never holds back the owners after it", async () => {
    const { db, store } = await seed(["key-a", "key-b", "key-c"]);
    for (const key of ["key-a", "key-b", "key-c"])
      store.put(`content/v1/90d/${key}/s-${key}/`, expired(`s-${key}`, key));
    store.onList = (prefix) => {
      if (prefix.startsWith("content/v1/90d/key-a/"))
        throw new Error("injected listing failure");
    };

    await runRetentionSweep(store, NOW);
    await nextDay(db);
    const again = await runRetentionSweep(store, NOW);

    expect(await intents(db)).toEqual(["key-b/s-key-b", "key-c/s-key-c"]);
    expect(again).toMatchObject({
      ownersScanned: 2,
      ownersPending: 1,
      progress: { scanStatus: "failed" },
    });
  });

  it("walks past 500 stored sessions and finishes the unsynced ones across bounded runs", async () => {
    const { db, store } = await seed(["key-a"]);
    const prefix = "content/v1/90d/key-a/";
    for (let index = 0; index < 500; index += 1)
      store.put(`${prefix}${id(index)}/`, expired(id(index), "key-a"));
    // Stored and still inside their promise: the SQL pass keeps them, and the
    // scan must move past them without a read.
    await db.insert(storedSessions).values(
      Array.from({ length: 500 }, (_, index) => ({
        sessionId: id(index),
        surface: "playground",
        keyId: "key-a",
        provider: "github",
        providerAccountId: "account-key-a",
        mode: "transcribe",
        startedAt: NOW,
        endedAt: NOW,
        retentionSeconds: RETENTION_7_DAYS,
        expiresAt: new Date(NOW.valueOf() + RETENTION_7_DAYS * 1000),
      })),
    );
    for (let index = 500; index < 705; index += 1)
      store.put(`${prefix}${id(index)}/`, expired(id(index), "key-a"));

    const first = await runRetentionSweep(store, NOW);
    expect(first.intentsRecorded).toBe(200);
    expect(first.progress).toMatchObject({
      scanStatus: "partial",
      directoryAttempts: 200,
      budgetExhausted: true,
    });
    // One listing page per turn: twenty pages of stored sessions and eight
    // of unknown ones before the 200-attempt cap stopped the run.
    expect(first.progress.ownerTiersVisited).toBeGreaterThanOrEqual(28);

    const second = await runRetentionSweep(store, NOW);
    expect(second.intentsRecorded).toBe(5);
    expect(second.progress.scanStatus).toBe("complete");
    expect(await intents(db)).toHaveLength(205);
    expect(
      store.reads.every(
        (name) =>
          name.endsWith("/manifest.json") &&
          Number(name.slice(prefix.length + 1, prefix.length + 4)) >= 500,
      ),
    ).toBe(true);
    // 705 directories over two runs through PGlite need more than the
    // default five seconds on a loaded host.
  }, 60_000);

  it("defers unreadable and mismatched directories, keeps going, and retries them", async () => {
    const { db, store } = await seed(["key-a"]);
    const prefix = "content/v1/90d/key-a/";
    store.put(`${prefix}a/`, expired("a", "key-a"));
    store.put(`${prefix}b/`, expired("b", "key-a"));
    store.put(`${prefix}c/`, expired("not-c", "key-a"));
    store.put(`${prefix}d/`, expired("d", "key-other"));
    store.put(`${prefix}e/`, expired("e", "key-a"));
    store.put(`${prefix}f/`, "not json");
    store.put(`${prefix}g/`, expired("g", "key-a"));
    let failB = true;
    store.onRead = (name) => {
      if (failB && name === `${prefix}b/manifest.json`)
        throw new Error("injected read failure");
      if (name === `${prefix}e/manifest.json`) throw new ContentTooLargeError();
    };

    const first = await runRetentionSweep(store, NOW);
    expect(await intents(db)).toEqual(["key-a/a", "key-a/g"]);
    expect(first.progress).toMatchObject({
      scanStatus: "partial",
      deferredDirectories: 5,
    });
    const reasons = (
      (await db.execute(
        sql`select blob_prefix, reason from content_scan_retry order by blob_prefix`,
      )) as { rows: { blob_prefix: string; reason: string }[] }
    ).rows.map((row) => `${row.blob_prefix.slice(prefix.length)}${row.reason}`);
    expect(reasons).toEqual([
      "b/transient",
      "c/malformed",
      "d/owner_mismatch",
      "e/oversized",
      "f/malformed",
    ]);
    // The sweep reads manifests only, never a transcript.
    expect(store.reads.every((name) => name.endsWith("/manifest.json"))).toBe(
      true,
    );

    failB = false;
    await nextDay(db);
    const second = await runRetentionSweep(store, NOW);
    expect(await intents(db)).toEqual(["key-a/a", "key-a/b", "key-a/g"]);
    expect(second.progress).toMatchObject({
      scanStatus: "partial",
      deferredDirectories: 4,
    });
  });

  it("leaves a session that history stored during the read to the SQL pass", async () => {
    const { db, store } = await seed(["key-a"]);
    store.put("content/v1/90d/key-a/s1/", {
      ...expired("s1", "key-a"),
      started_utc: NOW.toISOString(),
    });
    // Raise the setting so the stored row stays visible; the manifest the
    // sweep already holds is expired only under the old 7-day setting.
    store.onRead = async () => {
      await db.insert(storedSessions).values({
        sessionId: "s1",
        surface: "playground",
        keyId: "key-a",
        provider: "github",
        providerAccountId: "account-key-a",
        mode: "transcribe",
        startedAt: NOW,
        endedAt: NOW,
        retentionSeconds: RETENTION_90_DAYS,
        expiresAt: new Date(NOW.valueOf() + RETENTION_90_DAYS * 1000),
      });
    };
    vi.setSystemTime(NOW.valueOf() + 8 * 24 * 60 * 60 * 1000);

    const result = await runRetentionSweep(
      store,
      new Date(NOW.valueOf() + 8 * DAY),
    );

    // Recorded once, by the SQL pass that hid the row, not a second time as
    // an unsynced session.
    expect(result.intentsRecorded).toBe(0);
    expect(await intents(db)).toEqual([]);
    const [row] = await db
      .select()
      .from(storedSessions)
      .where(eq(storedSessions.sessionId, "s1"));
    expect(row?.deletedAt).toBeNull();
  });

  it("honours a retention setting raised while the manifest was being read", async () => {
    const { db, store } = await seed(["key-a"]);
    store.put("content/v1/90d/key-a/s1/", expired("s1", "key-a"));
    store.onRead = async () => {
      await db
        .update(playgroundSettings)
        .set({ retentionSeconds: RETENTION_90_DAYS })
        .where(eq(playgroundSettings.providerAccountId, "account-key-a"));
    };

    await runRetentionSweep(store, NOW);

    expect(await intents(db)).toEqual([]);
    expect(store.names("content/v1/90d/key-a/s1/")).toHaveLength(3);
  });

  it("a deadline that passes during a read commits nothing and starts nothing", async () => {
    const { db, store } = await seed(["key-a"]);
    store.put("content/v1/90d/key-a/s1/", expired("s1", "key-a"));
    store.put("content/v1/90d/key-a/s2/", expired("s2", "key-a"));
    store.onRead = () => {
      store.onRead = undefined;
      vi.setSystemTime(NOW.valueOf() + 51_000);
    };

    const result = await runRetentionSweep(store, NOW);

    expect(store.reads).toHaveLength(1);
    expect(await intents(db)).toEqual([]);
    const [progress] = await db.select().from(contentScanProgress);
    expect(progress).toMatchObject({ pageIndex: 0, leaseId: null });
    expect(result.progress.budgetExhausted).toBe(true);
  });

  it("a deadline that passes during deletion deletes nothing more and skips finalization", async () => {
    const { db, store } = await seed([]);
    store.put("content/v1/7d/gone/s1/");
    await db.insert(contentDeletions).values({
      owner: "gone",
      sessionId: "s1",
      requestedAt: NOW,
      settleAfter: NOW,
    });
    await db.insert(users).values({ id: "leaving", email: "l@example.test" });
    await db
      .insert(accountDeletions)
      .values({ userId: "leaving", requestedAt: NOW });
    store.onList = () => {
      store.onList = undefined;
      vi.setSystemTime(NOW.valueOf() + 51_000);
    };

    const result = await runRetentionSweep(store, NOW);

    expect(store.names("content/v1/7d/gone/s1/")).toHaveLength(3);
    expect(store.listings).toHaveLength(1);
    expect(result.accountDeletionsFinalized).toBe(0);
    expect(await db.select().from(users)).toHaveLength(1);
    const [intent] = await db.select().from(contentDeletions);
    expect(intent?.completedAt).toBeNull();
  });

  it("shares one page allowance between discovery and deletion", async () => {
    const keys = Array.from({ length: 100 }, (_, index) => `key-${id(index)}`);
    const { db, store } = await seed(keys);
    for (let index = 0; index < 20; index += 1) {
      store.put(`content/v1/7d/gone-${index}/s/`);
      await db.insert(contentDeletions).values({
        owner: `gone-${index}`,
        sessionId: "s",
        requestedAt: NOW,
        settleAfter: NOW,
      });
    }

    const result = await runRetentionSweep(store, NOW);

    // 200 empty owner tiers want a page each; discovery stops at 160 and
    // deletion gets the other 40, one page per tier per intent.
    expect(result.progress).toMatchObject({
      pagesListed: 200,
      budgetExhausted: true,
      scanStatus: "partial",
    });
    expect(store.listings).toHaveLength(200);
    expect(
      store.listings.filter((listing) => listing.prefix.includes("/gone-")),
    ).toHaveLength(40);
    expect(result.deletionsAttempted).toBe(14);
  });

  it("finalizes at most twenty account deletions, oldest first, without storage", async () => {
    const { db } = await seed([]);
    for (let index = 0; index < 21; index += 1) {
      await db
        .insert(users)
        .values({ id: `u${id(index)}`, email: `${index}@example.test` });
      await db.insert(accountDeletions).values({
        userId: `u${id(index)}`,
        requestedAt: new Date(NOW.valueOf() - (21 - index) * 60_000),
      });
    }

    const result = await runRetentionSweep(null, NOW);

    expect(result.accountDeletionsFinalized).toBe(20);
    expect(result.progress.scanStatus).toBe("unconfigured");
    expect((await db.select().from(users)).map((user) => user.id)).toEqual([
      `u${id(20)}`,
    ]);
  });
  it("starts no further account finalization once the deadline has passed", async () => {
    const { db } = await seed([]);
    for (const user of ["u1", "u2", "u3"]) {
      await db
        .insert(users)
        .values({ id: user, email: `${user}@example.test` });
      await db
        .insert(accountDeletions)
        .values({ userId: user, requestedAt: NOW });
    }
    let checks = 0;

    const result = await finalizePendingAccountDeletions(NOW, 20, () => {
      checks += 1;
      return checks > 1;
    });

    expect(result).toEqual({ finalized: 1, pending: 0, blocked: 0 });
    expect(await db.select().from(accountDeletions)).toHaveLength(2);
  });
});
