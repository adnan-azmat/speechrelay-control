import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountDeletions,
  accounts,
  apiKeys,
  contentDeletions,
  keyProjections,
  memberships,
  organizations,
  playgroundGrants,
  playgroundLedger,
  projects,
  sessions,
  storedSessions,
  users,
} from "@/db/schema";
import { POST as deleteAccountRoute } from "@/app/api/account/deletion/route";
import type { ContentBlobClient } from "@/lib/content-blob";
import {
  finalizePendingAccountDeletions,
  requestAccountDeletion,
} from "@/lib/account-deletion";
import { ledgerTotals, reconcileLedger } from "@/lib/playground-ledger";
import { runRetentionSweep } from "@/lib/retention-sweep";
import * as keyStore from "@/lib/keystore";
import { FileKeyStore } from "@/lib/keystore/file-store";
import { digest, formatTimestamp } from "@/lib/keystore";
import { setDbForTests } from "@/db/client";
import { BlobStore } from "./helpers/blob-store";
import { freshDb } from "./helpers/db";

const NOW = new Date("2026-09-18T00:00:00.000Z");
const AFTER_GRACE = new Date(NOW.valueOf() + 24 * 60 * 60 * 1000 + 1);

function keyRecord(keyId: string, secret: string) {
  const salt = "00".repeat(16);
  const stamp = formatTimestamp(NOW);
  return {
    key_id: keyId,
    label: "test",
    created_at: stamp,
    revoked_at: null,
    last_used_at: null,
    quota_audio_seconds: null,
    consumed_audio_seconds: 0,
    expires_at: null,
    scopes: "asr",
    project_id: null,
    salt,
    digest: digest(salt, secret),
  };
}

async function seed() {
  const { db } = await freshDb();
  const keyPath = await mkdtemp(join(tmpdir(), "speechrelay-account-delete-"));
  const storePath = join(keyPath, "keys.json");
  await writeFile(
    storePath,
    JSON.stringify([
      keyRecord("play-key", "a".repeat(32)),
      keyRecord("api-key", "b".repeat(32)),
    ]),
  );
  vi.stubEnv("KEYSTORE_BACKEND", "file");
  vi.stubEnv("KEYSTORE_FILE_PATH", storePath);

  await db.insert(users).values({ id: "user-a", email: "a@example.test" });
  await db.insert(accounts).values({
    userId: "user-a",
    type: "oauth",
    provider: "github",
    providerAccountId: "account-a",
  });
  await db.insert(sessions).values({
    sessionToken: "session-a",
    userId: "user-a",
    expires: new Date("2030-01-01T00:00:00.000Z"),
  });
  await db.insert(playgroundLedger).values({
    provider: "github",
    providerAccountId: "account-a",
    consumedAudioSeconds: 12,
  });
  const [organization] = await db
    .insert(organizations)
    .values({ name: "A", slug: "a" })
    .returning();
  if (!organization) throw new Error("organization seed failed");
  await db.insert(memberships).values({
    organizationId: organization.id,
    userId: "user-a",
    role: "owner",
  });
  const [project] = await db
    .insert(projects)
    .values({
      name: "Default",
      slug: "default",
      organizationId: organization.id,
    })
    .returning();
  if (!project) throw new Error("project seed failed");
  await db.insert(apiKeys).values([
    {
      keyId: "play-key",
      projectId: project.id,
      label: "playground",
      salt: "00".repeat(16),
      digest: "11".repeat(32),
      createdAt: NOW,
      createdByUserId: "user-a",
    },
    {
      keyId: "api-key",
      projectId: project.id,
      label: "api",
      salt: "22".repeat(16),
      digest: "33".repeat(32),
      createdAt: NOW,
      createdByUserId: "user-a",
    },
  ]);
  await db.insert(playgroundGrants).values({
    keyId: "play-key",
    provider: "github",
    providerAccountId: "account-a",
    grantedAt: NOW,
    expiresAt: NOW,
  });
  await db.insert(storedSessions).values([
    {
      sessionId: "play-session",
      surface: "playground",
      keyId: "play-key",
      provider: "github",
      providerAccountId: "account-a",
      projectId: null,
      mode: "mt_asr",
      startedAt: NOW,
      endedAt: NOW,
      audioSeconds: 1,
      retentionSeconds: 604800,
      expiresAt: new Date(NOW.valueOf() + 604800_000),
    },
    {
      sessionId: "api-session",
      surface: "api",
      keyId: "api-key",
      provider: null,
      providerAccountId: null,
      projectId: project.id,
      mode: "mt_asr",
      startedAt: NOW,
      endedAt: NOW,
      audioSeconds: 1,
      retentionSeconds: 604800,
      expiresAt: new Date(NOW.valueOf() + 604800_000),
    },
  ]);
  const store = new BlobStore();
  store.put("content/v1/7d/play-key/play-session/");
  store.put(`content/v1/7d/${project.id}/api-session/`);
  return { db, store, storePath, keyPath, projectId: project.id };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setDbForTests(undefined);
});

describe("account deletion", () => {
  it("revokes keys first, then lets the retention sweep finish durable deletion", async () => {
    const { db, store, storePath, keyPath, projectId } = await seed();
    store.deletesBeforeFailure = 0;

    expect(await requestAccountDeletion("user-a", store, NOW)).toEqual({
      status: "pending",
    });
    expect(store.names("content/v1/7d/play-key/").length).toBeGreaterThan(0);
    expect(await db.select().from(playgroundGrants)).toHaveLength(1);
    expect((await db.select().from(accountDeletions)).length).toBe(1);
    expect(
      new Set(
        (await db.select().from(contentDeletions)).map((row) => row.owner),
      ),
    ).toEqual(new Set(["play-key", projectId]));

    const revoked = JSON.parse(await readFile(storePath, "utf8")) as Array<{
      key_id: string;
      revoked_at: string | null;
    }>;
    expect(revoked.every((record) => record.revoked_at)).toBe(true);

    store.deletesBeforeFailure = Infinity;
    // Bounded deletion never completes an intent from a page it just deleted
    // from (#216): the blobs go on this run, and the next run's empty
    // listing confirms them before the account is removed.
    const first = await runRetentionSweep(store, AFTER_GRACE);
    expect(first.accountDeletionsFinalized).toBe(0);
    expect(store.names("content/v1/7d/play-key/")).toEqual([]);
    expect(store.names(`content/v1/7d/${projectId}/`)).toEqual([]);
    const result = await runRetentionSweep(store, AFTER_GRACE);
    expect(result.accountDeletionsFinalized).toBe(1);
    expect(await db.select().from(users)).toEqual([]);
    expect(await db.select().from(sessions)).toEqual([]);
    expect(await db.select().from(playgroundGrants)).toEqual([]);
    expect(await db.select().from(apiKeys)).toEqual([]);
    expect(await db.select().from(organizations)).toEqual([]);
    expect(await db.select().from(accountDeletions)).toEqual([]);
    expect(await db.select().from(playgroundLedger)).toHaveLength(1);
    expect(
      (await db.select().from(storedSessions)).every((row) => row.deletedAt),
    ).toBe(true);

    await rm(keyPath, { recursive: true, force: true });
  });

  it("bounds one request's blob work and leaves the rest to later passes (#287)", async () => {
    const { db, store, keyPath, projectId } = await seed();
    for (let i = 0; i < 340; i += 1)
      store.put(`content/v1/30d/play-key/bulk-${String(i).padStart(3, "0")}/`);
    const deletes = vi.spyOn(store, "deleteBlob");
    const pages = vi.spyOn(store, "listBlobNamePage");

    expect(await requestAccountDeletion("user-a", store, NOW)).toEqual({
      status: "pending",
    });
    expect(pages.mock.calls.length).toBeLessThanOrEqual(3);
    expect(deletes.mock.calls.length).toBeLessThanOrEqual(25);

    // A second press from settings reaches the owner the first one did not:
    // each intent takes a page per tier, so one request attempts one owner.
    await requestAccountDeletion("user-a", store, new Date(NOW.valueOf() + 1));
    const attempts = await db
      .select({
        owner: contentDeletions.owner,
        attempts: contentDeletions.attempts,
      })
      .from(contentDeletions);
    expect(new Set(attempts.map((row) => row.owner))).toEqual(
      new Set(["play-key", projectId]),
    );
    expect(attempts.every((row) => row.attempts >= 1)).toBe(true);
    expect(deletes.mock.calls.length).toBeLessThanOrEqual(50);
    expect(store.names("content/v1/30d/play-key/").length).toBeGreaterThan(0);

    let finalized = 0;
    for (let run = 0; run < 100 && finalized === 0; run += 1) {
      const at = new Date(AFTER_GRACE.valueOf() + run);
      finalized = (await runRetentionSweep(store, at))
        .accountDeletionsFinalized;
    }
    expect(finalized).toBe(1);
    expect(store.names("content/v1/")).toEqual([]);
    expect(await db.select().from(users)).toEqual([]);

    await rm(keyPath, { recursive: true, force: true });
  });

  it("refuses to strand an owned organization's other member", async () => {
    const { db, store, keyPath } = await seed();
    await db.insert(users).values({ id: "user-b", email: "b@example.test" });
    const [organization] = await db.select().from(organizations);
    if (!organization) throw new Error("organization missing");
    await db.insert(memberships).values({
      organizationId: organization.id,
      userId: "user-b",
      role: "member",
    });

    expect(await requestAccountDeletion("user-a", store, NOW)).toEqual({
      status: "blocked",
      reason: "organization_members",
    });
    expect(await db.select().from(users)).toHaveLength(2);
    expect(await db.select().from(accountDeletions)).toEqual([]);
    await rm(keyPath, { recursive: true, force: true });
  });

  it("can finalize a request without a second browser request", async () => {
    const { db, store, keyPath } = await seed();
    store.deletesBeforeFailure = 0;
    await requestAccountDeletion("user-a", store, NOW);
    store.deletesBeforeFailure = Infinity;
    await db
      .update(contentDeletions)
      .set({ completedAt: AFTER_GRACE })
      .where(eq(contentDeletions.owner, "play-key"));
    await db
      .update(contentDeletions)
      .set({ completedAt: AFTER_GRACE })
      .where(
        eq(
          contentDeletions.owner,
          (await db.select({ id: projects.id }).from(projects))[0]!.id,
        ),
      );
    expect(await finalizePendingAccountDeletions(AFTER_GRACE)).toEqual({
      finalized: 1,
      pending: 0,
      blocked: 0,
    });
    expect(await db.select().from(users)).toEqual([]);
    await rm(keyPath, { recursive: true, force: true });
  });

  it("waits for a revocation the store refused, then keeps the key ids", async () => {
    const { db, store, storePath, keyPath, projectId } = await seed();
    const files = new FileKeyStore(storePath);
    const refuse = vi
      .spyOn(files, "revoke")
      .mockRejectedValue(Object.assign(new Error("x"), { statusCode: 503 }));
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(files);
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await requestAccountDeletion("user-a", store, NOW)).toEqual({
      status: "pending",
    });
    expect(
      (await db.select().from(keyProjections)).map((row) => row.state),
    ).toEqual(["revoke_pending", "revoke_pending"]);

    expect(await db.select().from(contentDeletions)).toEqual([]);

    // The daily sweep completes the revocations and then records the content
    // deletion the refused request skipped, with no request from anyone.
    refuse.mockRestore();
    const sweep = await runRetentionSweep(store, AFTER_GRACE);
    expect(sweep.keyRepair).toMatchObject({ revoked: 2, failed: 0 });
    const intents = await db
      .select({ owner: contentDeletions.owner })
      .from(contentDeletions)
      .where(eq(contentDeletions.sessionId, ""));
    expect(new Set(intents.map((row) => row.owner))).toEqual(
      new Set(["play-key", projectId]),
    );
    expect(
      (await db.select().from(storedSessions)).every((row) => row.deletedAt),
    ).toBe(true);
    expect(sweep.accountDeletionsFinalized).toBe(0);
    await db.update(contentDeletions).set({ completedAt: AFTER_GRACE });
    expect(await finalizePendingAccountDeletions(AFTER_GRACE)).toMatchObject({
      finalized: 1,
    });
    expect(await db.select().from(users)).toEqual([]);
    // The fence outlives the account, with the owner link gone.
    expect(
      await db
        .select({
          keyId: keyProjections.keyId,
          state: keyProjections.state,
          ownerUserId: keyProjections.ownerUserId,
          projectId: keyProjections.projectId,
        })
        .from(keyProjections)
        .orderBy(keyProjections.keyId),
    ).toEqual(
      ["api-key", "play-key"].map((keyId) => ({
        keyId,
        state: "revoked",
        ownerUserId: null,
        projectId: null,
      })),
    );
    vi.restoreAllMocks();
    await rm(keyPath, { recursive: true, force: true });
  });

  it("clears the session cookie and redirects after an empty account is deleted", async () => {
    const { db, keyPath } = await seed();
    await db
      .insert(users)
      .values({ id: "user-empty", email: "empty@example.test" });
    await db.insert(sessions).values({
      sessionToken: "session-empty",
      userId: "user-empty",
      expires: new Date("2030-01-01T00:00:00.000Z"),
    });

    const response = await deleteAccountRoute(
      new Request("https://control.example/api/account/deletion", {
        method: "POST",
        headers: {
          origin: "https://control.example",
          cookie: "authjs.session-token=session-empty",
        },
        body: JSON.stringify({ confirmation: "DELETE" }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "deleted",
      redirect_to: "/signin?deleted=1",
    });
    expect(response.headers.get("set-cookie")).toContain(
      "authjs.session-token=;",
    );
    expect(await db.select().from(users)).toHaveLength(1);
    // An account that never used the playground leaves no ledger row behind.
    expect(await db.select().from(playgroundLedger)).toHaveLength(1);
    await rm(keyPath, { recursive: true, force: true });
  });
});

describe("lifetime playground consumption across account deletion (#283)", () => {
  const IDENTITY = { provider: "github", providerAccountId: "account-a" };

  async function observe(storePath: string, keyId: string, seconds: number) {
    const files = new FileKeyStore(storePath);
    const record = (await files.list()).find((item) => item.key_id === keyId);
    if (!record) throw new Error(`no key-store record for ${keyId}`);
    await files.put({ ...record, consumed_audio_seconds: seconds });
  }

  /** Delete through the real request and sweep path, as production does. */
  async function deleteAccount(userId: string, store: BlobStore, at: Date) {
    await requestAccountDeletion(userId, store, at);
    const later = new Date(at.valueOf() + 24 * 60 * 60 * 1000 + 1);
    let finalized = 0;
    for (let run = 0; run < 2; run += 1) {
      finalized += (await runRetentionSweep(store, later))
        .accountDeletionsFinalized;
    }
    expect(finalized).toBe(1);
  }

  /** The same OAuth identity signs in again and is given one new grant. */
  async function recreate(
    db: Awaited<ReturnType<typeof seed>>["db"],
    storePath: string,
    userId: string,
    keyId: string,
    at: Date,
  ) {
    await db
      .insert(users)
      .values({ id: userId, email: `${userId}@example.test` });
    await db.insert(accounts).values({ userId, type: "oauth", ...IDENTITY });
    const [organization] = await db
      .insert(organizations)
      .values({ name: userId, slug: userId })
      .returning();
    const [project] = await db
      .insert(projects)
      .values({
        name: "Default",
        slug: "default",
        organizationId: organization!.id,
      })
      .returning();
    await db
      .insert(memberships)
      .values({ organizationId: organization!.id, userId, role: "owner" });
    await db.insert(apiKeys).values({
      keyId,
      projectId: project!.id,
      label: "playground",
      salt: "00".repeat(16),
      digest: "11".repeat(32),
      createdAt: at,
      createdByUserId: userId,
    });
    await db.insert(playgroundGrants).values({
      keyId,
      ...IDENTITY,
      grantedAt: at,
      quotaAudioSeconds: 300,
      expiresAt: new Date(at.valueOf() + 60 * 60 * 1000),
      state: "active",
    });
    await new FileKeyStore(storePath).put(keyRecord(keyId, "c".repeat(32)));
  }

  it("keeps consumption through deletion, recreation and a second deletion", async () => {
    const { db, store, storePath, keyPath } = await seed();
    store.deletesBeforeFailure = Infinity;
    // The seed's ledger already holds 12 s from grants that no longer exist.
    // The worker then reports 200 s on the remaining grant that no issuance
    // has reconciled yet: finalization must fold it in before the grant goes.
    await observe(storePath, "play-key", 200);
    await deleteAccount("user-a", store, NOW);
    expect(await db.select().from(playgroundGrants)).toEqual([]);
    expect(await ledgerTotals(db, IDENTITY, AFTER_GRACE)).toEqual({
      settled: 212,
      reserved: 0,
      charged: 212,
    });

    const RECREATED = new Date(AFTER_GRACE.valueOf() + 60_000);
    await recreate(db, storePath, "user-b", "play-key-b", RECREATED);
    await observe(storePath, "play-key-b", 50);
    const expected = { settled: 262, reserved: 250, charged: 512 };
    expect(await ledgerTotals(db, IDENTITY, RECREATED)).toEqual(expected);
    for (let pass = 0; pass < 2; pass += 1) {
      expect(
        await db.transaction((tx) => reconcileLedger(tx, IDENTITY, RECREATED)),
      ).toEqual(expected);
    }
    expect(
      (await db.select().from(playgroundLedger))[0]?.consumedAudioSeconds,
    ).toBe(262);

    await observe(storePath, "play-key-b", 80);
    await deleteAccount("user-b", store, RECREATED);
    expect(await ledgerTotals(db, IDENTITY, RECREATED)).toEqual({
      settled: 292,
      reserved: 0,
      charged: 292,
    });
    await rm(keyPath, { recursive: true, force: true });
  });

  it("waits when the final consumption cannot be read", async () => {
    const { db, store, storePath, keyPath } = await seed();
    store.deletesBeforeFailure = Infinity;
    await observe(storePath, "play-key", 200);
    await requestAccountDeletion("user-a", store, NOW);
    await db.update(contentDeletions).set({ completedAt: AFTER_GRACE });
    const files = new FileKeyStore(storePath);
    const unreadable = vi
      .spyOn(files, "list")
      .mockRejectedValue(Object.assign(new Error("x"), { statusCode: 503 }));
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(files);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await finalizePendingAccountDeletions(AFTER_GRACE)).toMatchObject({
      finalized: 0,
      pending: 1,
    });
    expect(logged).toHaveBeenCalledWith(
      "account_delete.finalize_failed",
      expect.anything(),
    );
    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(playgroundGrants)).toHaveLength(1);

    unreadable.mockRestore();
    expect(await finalizePendingAccountDeletions(AFTER_GRACE)).toMatchObject({
      finalized: 1,
    });
    expect(
      (await db.select().from(playgroundLedger))[0]?.consumedAudioSeconds,
    ).toBe(212);
    vi.restoreAllMocks();
    await rm(keyPath, { recursive: true, force: true });
  });
});
