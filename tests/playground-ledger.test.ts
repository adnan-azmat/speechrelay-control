import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { POST } from "@/app/api/playground/token/route";
import {
  accounts,
  apiKeys,
  memberships,
  organizations,
  playgroundGrants,
  playgroundLedger,
  sessions,
  users,
} from "@/db/schema";
import { freshDb } from "./helpers/db";
import { formatTimestamp, getKeyStore } from "@/lib/keystore";
import {
  ledgerTotals,
  reconcileLedger,
  remainingSeconds,
  resolvePlaygroundAccount,
  type LedgerAccount,
} from "@/lib/playground-ledger";

const ACCOUNT: LedgerAccount = {
  provider: "google",
  providerAccountId: "g-123",
};
const NOW = new Date("2026-09-01T00:00:00.000Z");

afterEach(() => {
  delete process.env.KEYSTORE_FILE_PATH;
  delete process.env.KEYSTORE_BACKEND;
  delete process.env.PLAYGROUND_ORIGIN;
  delete process.env.PLAYGROUND_TOKEN_TTL_SECONDS;
  delete process.env.PLAYGROUND_AUDIO_SECONDS;
  delete process.env.PLAYGROUND_GRANTS_PER_DAY;
  delete process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS;
  delete process.env.PLAYGROUND_UNLIMITED_ACCOUNTS;
});

async function seed(userId = "u1") {
  const { db } = await freshDb();
  await db.insert(users).values({ id: userId, email: "one@example.test" });
  await db.insert(accounts).values({
    userId,
    type: "oauth",
    provider: ACCOUNT.provider,
    providerAccountId: ACCOUNT.providerAccountId,
  });
  const org = (
    await db
      .insert(organizations)
      .values({ name: "One", slug: "one" })
      .returning()
  )[0];
  if (!org) throw new Error("seed org");
  await db
    .insert(memberships)
    .values({ organizationId: org.id, userId, role: "member" });
  await db.insert(sessions).values({
    sessionToken: "live",
    userId,
    expires: new Date(Date.now() + 60_000),
  });
  return { db, organizationId: org.id };
}

function request() {
  return new Request("https://control.example/api/playground/token", {
    method: "POST",
    headers: {
      origin: "https://play.speechrelay.online",
      cookie: "authjs.session-token=live",
    },
  });
}

async function enableStore() {
  const directory = await mkdtemp(join(tmpdir(), "srk-ledger-"));
  process.env.KEYSTORE_FILE_PATH = join(directory, "keys.json");
  process.env.PLAYGROUND_ORIGIN = "https://play.speechrelay.online";
}

// Simulates the worker reporting cumulative processed audio for a key.
async function observe(keyId: string, consumedSeconds: number) {
  const store = await getKeyStore();
  const record = (await store.list()).find((item) => item.key_id === keyId);
  if (!record) throw new Error(`no key-store record for ${keyId}`);
  await store.put({ ...record, consumed_audio_seconds: consumedSeconds });
}

async function putRecord(
  keyId: string,
  consumedSeconds: number,
  quotaSeconds: number | null,
) {
  const stamp = formatTimestamp(new Date("2026-08-31T00:00:00.000Z"));
  await (
    await getKeyStore()
  ).put({
    key_id: keyId,
    label: "playground",
    created_at: stamp,
    revoked_at: null,
    last_used_at: null,
    quota_audio_seconds: quotaSeconds,
    consumed_audio_seconds: consumedSeconds,
    expires_at: null,
    scopes: "asr",
    project_id: null,
    salt: "00".repeat(16),
    digest: "00".repeat(32),
  });
}

async function issueGrant(): Promise<string> {
  const response = await POST(request());
  expect(response!.status).toBe(201);
  const body = (await response!.json()) as { token: string };
  const keyId = /^srk_([a-z2-7]{16})_/.exec(body.token)?.[1];
  if (!keyId) throw new Error("unparseable token");
  return keyId;
}

async function applyUnlimitedGrantMigration(
  db: Awaited<ReturnType<typeof seed>>["db"],
) {
  await db.execute(
    sql`ALTER TABLE playground_grants ALTER COLUMN quota_audio_seconds DROP NOT NULL`,
  );
}

describe("playground lifetime ledger", () => {
  it("refuses further grants once the lifetime budget is consumed", async () => {
    const { db } = await seed();
    await enableStore();
    process.env.PLAYGROUND_GRANTS_PER_DAY = "20";
    // 12 grants of 300 s each = 3600 s, the whole default lifetime budget.
    for (let grant = 0; grant < 12; grant += 1) {
      const keyId = await issueGrant();
      await observe(keyId, 300);
    }
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(response!.headers.get("access-control-allow-origin")).toBe(
      "https://play.speechrelay.online",
    );
    expect(await response!.json()).toEqual({
      error: {
        code: "playground_lifetime_exhausted",
        message:
          "You have used all 3600 seconds of free playground audio for this account.",
      },
    });
    expect(await db.select().from(playgroundLedger)).toEqual([
      expect.objectContaining({
        provider: "google",
        providerAccountId: "g-123",
        consumedAudioSeconds: 3600,
      }),
    ]);
  });

  it.each([undefined, ""])(
    "treats an %s allowlist as empty for the lifetime limit",
    async (allowlist) => {
      const { db } = await seed();
      await enableStore();
      process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
      if (allowlist === undefined) {
        delete process.env.PLAYGROUND_UNLIMITED_ACCOUNTS;
      } else {
        process.env.PLAYGROUND_UNLIMITED_ACCOUNTS = allowlist;
      }
      const keyId = await issueGrant();
      await observe(keyId, 300);
      const response = await POST(request());
      expect(response!.status).toBe(403);
      expect(await response!.json()).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({
            code: "playground_lifetime_exhausted",
          }),
        }),
      );
      expect(await db.select().from(apiKeys)).toHaveLength(1);
    },
  );

  it("issues unlimited grants for an allowlisted provider account and still records usage", async () => {
    const { db } = await seed();
    await enableStore();
    await applyUnlimitedGrantMigration(db);
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
    process.env.PLAYGROUND_GRANTS_PER_DAY = "1";
    process.env.PLAYGROUND_UNLIMITED_ACCOUNTS = "GoOgLe:g-123";
    const firstKeyId = await issueGrant();
    await observe(firstKeyId, 300);
    const keyId = await issueGrant();
    const record = (await (await getKeyStore()).list()).find(
      (item) => item.key_id === keyId,
    );
    expect(record?.quota_audio_seconds).toBeNull();
    const grant = (
      await db
        .select()
        .from(playgroundGrants)
        .where(eq(playgroundGrants.keyId, keyId))
    )[0];
    expect(grant?.quotaAudioSeconds).toBeNull();
    expect(await db.select().from(playgroundGrants)).toHaveLength(2);
    expect(await db.select().from(playgroundLedger)).toEqual([
      expect.objectContaining({ consumedAudioSeconds: 300 }),
    ]);
  });

  it("does not exempt a non-allowlisted account when the allowlist is non-empty", async () => {
    const { db } = await seed();
    await enableStore();
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
    process.env.PLAYGROUND_UNLIMITED_ACCOUNTS = "google:someone-else";
    const keyId = await issueGrant();
    await observe(keyId, 300);
    expect((await POST(request()))!.status).toBe(403);

    const { db: dailyDb } = await seed();
    await enableStore();
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "3600";
    process.env.PLAYGROUND_GRANTS_PER_DAY = "1";
    expect((await POST(request()))!.status).toBe(201);
    expect((await POST(request()))!.status).toBe(429);
    expect(await db.select().from(apiKeys)).toHaveLength(1);
    expect(await dailyDb.select().from(apiKeys)).toHaveLength(1);
  });

  it("does not match an email placed in the provider-account allowlist entry", async () => {
    const { db } = await seed();
    await enableStore();
    await applyUnlimitedGrantMigration(db);
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
    process.env.PLAYGROUND_UNLIMITED_ACCOUNTS = "google:one@example.test";
    const keyId = await issueGrant();
    await observe(keyId, 300);
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(await response!.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "playground_lifetime_exhausted",
        }),
      }),
    );
  });

  it("does not reset the ledger when the user changes email", async () => {
    const { db } = await seed();
    await enableStore();
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
    const keyId = await issueGrant();
    await observe(keyId, 300);
    expect((await POST(request()))!.status).toBe(403);
    await db
      .update(users)
      .set({ email: "changed@example.test" })
      .where(eq(users.id, "u1"));
    expect(await db.select().from(playgroundLedger)).toEqual([
      expect.objectContaining({
        provider: "google",
        providerAccountId: "g-123",
        consumedAudioSeconds: 300,
      }),
    ]);
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(await response!.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "playground_lifetime_exhausted",
        }),
      }),
    );
  });

  it("does not reset the ledger when the users row is deleted and recreated", async () => {
    const { db, organizationId } = await seed();
    await enableStore();
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
    const keyId = await issueGrant();
    await observe(keyId, 300);
    expect((await POST(request()))!.status).toBe(403);
    // Deleting the users row cascades accounts, sessions and memberships, but
    // playground_ledger and playground_grants carry no foreign key to users.
    await db.delete(users).where(eq(users.id, "u1"));
    await db.insert(users).values({ id: "u2", email: "one@example.test" });
    await db.insert(accounts).values({
      userId: "u2",
      type: "oauth",
      provider: "google",
      providerAccountId: "g-123",
    });
    await db
      .insert(memberships)
      .values({ organizationId, userId: "u2", role: "member" });
    await db.insert(sessions).values({
      sessionToken: "live",
      userId: "u2",
      expires: new Date(Date.now() + 60_000),
    });
    expect(await resolvePlaygroundAccount(db, "u2")).toEqual({
      provider: "google",
      providerAccountId: "g-123",
    });
    // The acceptance assertion for speechrelay#74: same (provider,
    // providerAccountId), different users.id — the lifetime total survives.
    expect(await db.select().from(playgroundLedger)).toEqual([
      expect.objectContaining({
        provider: "google",
        providerAccountId: "g-123",
        consumedAudioSeconds: 300,
      }),
    ]);
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(await response!.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "playground_lifetime_exhausted",
        }),
      }),
    );
  });

  it("charges grants removed by account deletion against the next grant (#283)", async () => {
    const { db } = await seed();
    await enableStore();
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
    await observe(await issueGrant(), 100);
    // What account deletion finalization does: settle, then remove the grants.
    await db.transaction((tx) => reconcileLedger(tx, ACCOUNT, new Date()));
    await db.delete(playgroundGrants);
    expect(await ledgerTotals(db, ACCOUNT, new Date())).toEqual({
      settled: 100,
      reserved: 0,
      charged: 100,
    });

    const second = await issueGrant();
    const record = (await (await getKeyStore()).list()).find(
      (item) => item.key_id === second,
    );
    expect(record?.quota_audio_seconds).toBe(200);
    await observe(second, 200);
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(await response!.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "playground_lifetime_exhausted",
        }),
      }),
    );
  });

  // #197 shows a visitor what is left. The figure comes from ledgerTotals,
  // which skips the row lock that serialises issuance, while the refusal comes
  // from reconcileLedger. Two readings of one allowance is exactly how a
  // balance starts disagreeing with the gate that enforces it, so they are
  // pinned to each other here rather than trusted to stay in step.
  it("reads the same allowance without the lock as issuance enforces with it", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values([
      {
        keyId: "settled-1",
        provider: "google",
        providerAccountId: "g-123",
        quotaAudioSeconds: 300,
        settledAudioSeconds: 0,
      },
      {
        keyId: "outstanding-1",
        provider: "google",
        providerAccountId: "g-123",
        quotaAudioSeconds: 300,
        settledAudioSeconds: 0,
        state: "active",
        expiresAt: new Date(NOW.getTime() + 60_000),
      },
    ]);
    await putRecord("settled-1", 120, 300);
    await putRecord("outstanding-1", 40, 300);

    const read = await ledgerTotals(db, ACCOUNT, NOW);
    const enforced = await reconcileLedger(db, ACCOUNT, NOW);
    expect(read).toEqual(enforced);
    // Not a vacuous pair of zeroes: one grant has settled and the other still
    // reserves the rest of its grant.
    expect(read.settled).toBe(160);
    expect(read.reserved).toBe(260);
  });

  it("reports the allowance without writing, so a page view cannot settle a grant", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "k1",
      provider: "google",
      providerAccountId: "g-123",
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
    });
    await putRecord("k1", 100, 300);

    expect(await ledgerTotals(db, ACCOUNT, NOW)).toMatchObject({
      settled: 100,
    });
    // The grant row and the ledger row are untouched: reading a balance is not
    // a reconciliation, and the account route is called on every page load.
    expect(
      (await db.select().from(playgroundGrants))[0]?.settledAudioSeconds,
    ).toBe(0);
    expect(await db.select().from(playgroundLedger)).toHaveLength(0);
  });

  it("settles cumulative records by maximum, never by sum", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "k1",
      provider: "google",
      providerAccountId: "g-123",
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
    });
    await putRecord("k1", 100, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 100,
    });
    await putRecord("k1", 250, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 250,
    });
    // A lower observation must never reduce the settled value.
    await putRecord("k1", 200, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 250,
    });
    const grant = (await db.select().from(playgroundGrants))[0];
    expect(grant?.settledAudioSeconds).toBe(250);
  });

  it("settles a fractional observation and preserves it in the grant", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "fractional-key",
      provider: "google",
      providerAccountId: "g-123",
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
    });
    await putRecord("fractional-key", 10.9945625, 300);

    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 10.9945625,
    });
    const grant = (await db.select().from(playgroundGrants))[0];
    expect(grant?.settledAudioSeconds).toBe(10.9945625);
  });

  it("settles fractional cumulative records by maximum, never by sum", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "fractional-max-key",
      provider: "google",
      providerAccountId: "g-123",
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
    });

    await putRecord("fractional-max-key", 10.9945625, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 10.9945625,
    });
    await putRecord("fractional-max-key", 32.789875, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 32.789875,
    });
    await putRecord("fractional-max-key", 20.5, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 32.789875,
    });
    const grant = (await db.select().from(playgroundGrants))[0];
    expect(grant?.settledAudioSeconds).toBe(32.789875);
  });

  it("clamps the issued quota to the remaining lifetime budget", async () => {
    const { db } = await seed();
    await enableStore();
    // 3400 s already settled on an earlier key; only 200 s remain.
    await db.insert(playgroundGrants).values({
      keyId: "old-key",
      provider: "google",
      providerAccountId: "g-123",
      quotaAudioSeconds: 3600,
      settledAudioSeconds: 3400,
    });
    const keyId = await issueGrant();
    const record = (await (await getKeyStore()).list()).find(
      (item) => item.key_id === keyId,
    );
    expect(record?.quota_audio_seconds).toBe(200);
    const grant = (
      await db
        .select()
        .from(playgroundGrants)
        .where(eq(playgroundGrants.keyId, keyId))
    )[0];
    expect(grant?.quotaAudioSeconds).toBe(200);
  });

  it("clamps the issued quota to a fractional remaining lifetime budget", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "old-fractional-key",
      provider: "google",
      providerAccountId: "g-123",
      quotaAudioSeconds: 3600,
      settledAudioSeconds: 3400.125,
    });

    const keyId = await issueGrant();
    const record = (await (await getKeyStore()).list()).find(
      (item) => item.key_id === keyId,
    );
    expect(record?.quota_audio_seconds).toBe(199.875);
    const grant = (
      await db
        .select()
        .from(playgroundGrants)
        .where(eq(playgroundGrants.keyId, keyId))
    )[0];
    expect(grant?.quotaAudioSeconds).toBe(199.875);
  });

  it("treats a null quota as unlimited, never as zero", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "k-null",
      provider: "google",
      providerAccountId: "g-123",
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
    });
    await putRecord("k-null", 250, null);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 250,
    });
    expect(await db.select().from(playgroundLedger)).toEqual([
      expect.objectContaining({ consumedAudioSeconds: 250 }),
    ]);
  });

  it("charges outstanding grants against the lifetime allowance", async () => {
    await seed();
    await enableStore();
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "600";
    process.env.PLAYGROUND_AUDIO_SECONDS = "300";
    process.env.PLAYGROUND_GRANTS_PER_DAY = "5";
    expect((await POST(request()))!.status).toBe(201);
    expect((await POST(request()))!.status).toBe(201);
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(await response!.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "playground_lifetime_exhausted",
        }),
      }),
    );
  });

  it("shrinks a reservation as its key is redeemed without double charging", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "reserved-key",
      provider: ACCOUNT.provider,
      providerAccountId: ACCOUNT.providerAccountId,
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
      expiresAt: new Date("2026-09-02T00:00:00.000Z"),
      state: "active",
    });
    await putRecord("reserved-key", 120, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toEqual({
      settled: 120,
      reserved: 180,
      charged: 300,
    });
  });

  it("releases an expired unredeemed reservation durably and idempotently", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "expired-key",
      provider: ACCOUNT.provider,
      providerAccountId: ACCOUNT.providerAccountId,
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
      expiresAt: new Date("2026-08-31T00:00:00.000Z"),
      state: "active",
    });
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toEqual({
      settled: 0,
      reserved: 0,
      charged: 0,
    });
    expect((await db.select().from(playgroundGrants))[0]?.state).toBe(
      "released",
    );
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toEqual({
      settled: 0,
      reserved: 0,
      charged: 0,
    });
  });

  it("keeps settled usage monotonic after a key record disappears", async () => {
    const { db } = await seed();
    const path = await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "disappearing-key",
      provider: ACCOUNT.provider,
      providerAccountId: ACCOUNT.providerAccountId,
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
    });
    await putRecord("disappearing-key", 200, 300);
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 200,
    });
    process.env.KEYSTORE_FILE_PATH = `${path}.gone`;
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      settled: 200,
    });
    expect(
      (await db.select().from(playgroundLedger))[0]?.consumedAudioSeconds,
    ).toBe(200);
  });

  it("treats a legacy null expiry as already past", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "legacy-key",
      provider: ACCOUNT.provider,
      providerAccountId: ACCOUNT.providerAccountId,
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
      expiresAt: null,
      state: "active",
    });
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toMatchObject({
      reserved: 0,
    });
  });

  it("counts a pending grant as outstanding", async () => {
    const { db } = await seed();
    await enableStore();
    await db.insert(playgroundGrants).values({
      keyId: "pending-key",
      provider: ACCOUNT.provider,
      providerAccountId: ACCOUNT.providerAccountId,
      quotaAudioSeconds: 300,
      settledAudioSeconds: 0,
      expiresAt: new Date("2026-09-02T00:00:00.000Z"),
      state: "pending",
    });
    expect(await reconcileLedger(db, ACCOUNT, NOW)).toEqual({
      settled: 0,
      reserved: 300,
      charged: 300,
    });
  });

  it("refuses a signed-in user with no OAuth account", async () => {
    const { db } = await freshDb();
    await db.insert(users).values({ id: "u1", email: "one@example.test" });
    const org = (
      await db
        .insert(organizations)
        .values({ name: "One", slug: "one" })
        .returning()
    )[0];
    if (!org) throw new Error("seed org");
    await db
      .insert(memberships)
      .values({ organizationId: org.id, userId: "u1", role: "member" });
    await db.insert(sessions).values({
      sessionToken: "live",
      userId: "u1",
      expires: new Date(Date.now() + 60_000),
    });
    await enableStore();
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(response!.headers.get("access-control-allow-origin")).toBe(
      "https://play.speechrelay.online",
    );
    expect(await response!.json()).toEqual({
      error: {
        code: "playground_account_unverified",
        message: "Playground access requires signing in with Google or GitHub.",
      },
    });
    expect(await db.select().from(apiKeys)).toEqual([]);
  });

  describe("a refused session is free (#154)", () => {
    async function expire(db: Awaited<ReturnType<typeof seed>>["db"]) {
      await db
        .update(playgroundGrants)
        .set({ expiresAt: new Date(Date.now() - 1000) });
    }

    it("frees a grant that expires with no audio, but not before it expires", async () => {
      const { db } = await seed();
      await enableStore();
      process.env.PLAYGROUND_GRANTS_PER_DAY = "1";
      await issueGrant();
      // #87: while the token is still usable, reloading gets no second one.
      expect((await POST(request()))!.status).toBe(429);
      await expire(db);
      await issueGrant();
      expect((await POST(request()))!.status).toBe(429);
      expect(
        (await db.select().from(playgroundGrants)).map((g) => g.state).sort(),
      ).toEqual(["active", "released"]);
    });

    it("still charges a session that transcribed audio", async () => {
      const { db } = await seed();
      await enableStore();
      process.env.PLAYGROUND_GRANTS_PER_DAY = "1";
      const keyId = await issueGrant();
      await observe(keyId, 4.5);
      await expire(db);
      expect((await POST(request()))!.status).toBe(429);
      expect((await db.select().from(playgroundGrants))[0]?.state).toBe(
        "settled",
      );
    });

    it("counts a released grant again when usage is written after expiry", async () => {
      const { db } = await seed();
      await enableStore();
      process.env.PLAYGROUND_GRANTS_PER_DAY = "2";
      const keyId = await issueGrant();
      await expire(db);
      expect(await reconcileLedger(db, ACCOUNT, new Date())).toMatchObject({
        settled: 0,
      });
      // The worker's periodic write-back lands after the token expired.
      await observe(keyId, 30);
      await issueGrant();
      expect((await POST(request()))!.status).toBe(429);
      const states = await db
        .select({
          keyId: playgroundGrants.keyId,
          state: playgroundGrants.state,
        })
        .from(playgroundGrants)
        .where(eq(playgroundGrants.keyId, keyId));
      expect(states[0]?.state).toBe("settled");
    });
  });

  it("computes remaining seconds without going negative", () => {
    expect(remainingSeconds(3600, 100)).toBe(3500);
    expect(remainingSeconds(3600, 3600)).toBe(0);
    expect(remainingSeconds(3600, 4000)).toBe(0);
  });
});
