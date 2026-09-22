import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import {
  contentDeletions,
  contentScanProgress,
  contentScanRetry,
  contentSweepState,
  storedSessions,
} from "@/db/schema";
import { freshDb } from "./helpers/db";

// #215: the continuation tables are an additive migration. Production applies
// it before the code that uses it, so it must replay over a database that
// already holds history, tombstones and the legacy sweep cursor, and leave
// every one of those rows and queries as they were.
const MIGRATION = "0015_true_scream";
const identity = "a".repeat(64);
const key = {
  purpose: "history",
  storageIdentity: identity,
  ownerKind: "playground",
  ownerId: "keyid000000000001",
  tier: "90d",
};

async function populatedThenMigrated() {
  const { client, db } = await freshDb({ before: MIGRATION });
  const now = new Date("2026-09-23T00:00:00.000Z");
  await db.insert(storedSessions).values({
    sessionId: "s-existing",
    surface: "playground",
    keyId: key.ownerId,
    provider: "google",
    providerAccountId: "g-1",
    mode: "mt_asr",
    startedAt: now,
    endedAt: now,
    retentionSeconds: 2592000,
    expiresAt: new Date(now.valueOf() + 2592000_000),
  });
  await db.insert(contentDeletions).values({
    owner: key.ownerId,
    sessionId: "",
    requestedAt: now,
    settleAfter: now,
    completedAt: now,
  });
  await db
    .insert(contentSweepState)
    .values({ id: "retention", ownerCursor: "owner-b", updatedAt: now });
  const before = JSON.stringify([
    await db.select().from(storedSessions),
    await db.select().from(contentDeletions),
    await db.select().from(contentSweepState),
  ]);
  const migration = await readFile(
    resolve(process.cwd(), "drizzle", `${MIGRATION}.sql`),
    "utf8",
  );
  const statements = migration
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);
  // Only new objects: the one ALTER adds the retry table's own foreign key.
  for (const statement of statements) {
    expect(statement).toMatch(
      /^(CREATE TABLE "content_scan_(progress|retry)"|CREATE INDEX "content_scan_\w+" ON "content_scan_(progress|retry)"|ALTER TABLE "content_scan_retry" ADD CONSTRAINT)/,
    );
    await client.exec(statement);
  }
  return { db, before };
}

// Any error would satisfy a bare rejects.toThrow(), including a missing
// column; name the constraint that must do the refusing.
async function refusedBy(write: Promise<unknown>, constraint: string) {
  const failure = await write.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(String((failure as { cause?: unknown })?.cause)).toContain(
    `"${constraint}"`,
  );
}

describe("content scan progress schema (#215)", () => {
  it("replays over populated history without changing existing rows", async () => {
    const { db, before } = await populatedThenMigrated();
    expect(
      JSON.stringify([
        await db.select().from(storedSessions),
        await db.select().from(contentDeletions),
        await db.select().from(contentSweepState),
      ]),
    ).toBe(before);

    await db.insert(contentScanProgress).values({
      ...key,
      pageEntries: [{ kind: "invalid", blobPrefix: "p/x/" }],
      pageIndex: 1,
      pageNextToken: "opaque",
    });
    await db.insert(contentScanRetry).values({
      ...key,
      blobPrefix: "p/x/",
      reason: "malformed",
      nextAttemptAt: new Date(),
      firstSeenAt: new Date(),
      lastSeenGeneration: 0,
    });
    // Deleting a scan's state takes its retries with it and nothing else.
    await db
      .delete(contentScanProgress)
      .where(eq(contentScanProgress.ownerId, key.ownerId));
    expect(await db.select().from(contentScanRetry)).toEqual([]);
    expect(await db.select().from(contentDeletions)).toHaveLength(1);
  });

  it.each([
    ["an unknown purpose", "purpose", { purpose: "billing" }],
    [
      "a storage identity that is not a digest",
      "storage_identity",
      { storageIdentity: "acct" },
    ],
    [
      "an index past the stored page",
      "page",
      { pageEntries: [], pageIndex: 1 },
    ],
    ["an index with no stored page", "page", { pageIndex: 1 }],
    ["a next token with no stored page", "page", { pageNextToken: "opaque" }],
    ["a page over 25 entries", "page", { pageEntries: Array(26).fill({}) }],
    [
      "a page that is not an array",
      "page",
      { pageEntries: { kind: "invalid" } },
    ],
    ["a lease id without an expiry", "lease", { leaseId: crypto.randomUUID() }],
  ])("refuses %s", async (_name, constraint, change) => {
    const { db } = await populatedThenMigrated();
    await refusedBy(
      db.insert(contentScanProgress).values({ ...key, ...change }),
      `content_scan_progress_${constraint}`,
    );
  });

  it("refuses a retry without its scan or with an unbounded reason", async () => {
    const { db } = await populatedThenMigrated();
    const retry = {
      ...key,
      blobPrefix: "p/x/",
      reason: "missing",
      nextAttemptAt: new Date(),
      firstSeenAt: new Date(),
      lastSeenGeneration: 0,
    };
    await refusedBy(
      db.insert(contentScanRetry).values(retry),
      "content_scan_retry_progress_fk",
    );
    await db.insert(contentScanProgress).values(key);
    await refusedBy(
      db
        .insert(contentScanRetry)
        .values({ ...retry, reason: "Error: token=abc" }),
      "content_scan_retry_reason",
    );
    await db.insert(contentScanRetry).values(retry);
  });
});
