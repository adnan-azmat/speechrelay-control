import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as runCron } from "@/app/api/cron/content-retention/route";
import { POST } from "@/app/api/playground/token/route";
import { getDb } from "@/db/client";
import {
  accounts,
  keyProjections,
  memberships,
  organizations,
  playgroundGrants,
  sessions,
  users,
} from "@/db/schema";
import { requestAccountDeletion } from "@/lib/account-deletion";
import {
  completeRevocations,
  repairKeyProjections,
  requestRevocation,
} from "@/lib/key-projections";
import * as keyStore from "@/lib/keystore";
import { FileKeyStore } from "@/lib/keystore/file-store";
import { freshDb } from "./helpers/db";

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.PLAYGROUND_ORIGIN;
});

async function fileStore() {
  const path = join(await mkdtemp(join(tmpdir(), "srk-fence-")), "keys.json");
  return { path, store: new FileKeyStore(path) };
}

/** What a console call would show, objects included. */
const printed = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value);

const written = async (path: string) =>
  JSON.parse(await readFile(path, "utf8")) as Array<Record<string, unknown>>;

/** A signed-in owner of a one-person organization, as production has them. */
async function seed() {
  const { db } = await freshDb();
  await db.insert(users).values({ id: "u1", email: "one@example.test" });
  await db.insert(accounts).values({
    userId: "u1",
    type: "oauth",
    provider: "google",
    providerAccountId: "google-u1",
  });
  const [org] = await db
    .insert(organizations)
    .values({ name: "One", slug: "one" })
    .returning();
  await db
    .insert(memberships)
    .values({ organizationId: org!.id, userId: "u1", role: "owner" });
  await db.insert(sessions).values({
    sessionToken: "live",
    userId: "u1",
    expires: new Date(Date.now() + 60_000),
  });
  process.env.PLAYGROUND_ORIGIN = "https://play.speechrelay.online";
  return db;
}

const tokenRequest = () =>
  new Request("https://control.example/api/playground/token", {
    method: "POST",
    headers: {
      origin: "https://play.speechrelay.online",
      cookie: "authjs.session-token=live",
    },
  });

/** Runs the account's deletion at one point inside the token route's create. */
function deleteDuring(store: FileKeyStore, when: "before" | "after") {
  const remove = () => requestAccountDeletion("u1", null);
  vi.spyOn(keyStore, "getKeyStore").mockResolvedValue({
    list: () => store.list(),
    put: (record) => store.put(record),
    revoke: (keyId, stamp) => store.revoke(keyId, stamp),
    createOnce: async (record) => {
      if (when === "before") await remove();
      const created = await store.createOnce(record);
      if (when === "after") await remove();
      return created;
    },
  });
}

describe("the key fence (#217)", () => {
  it("activates a key only after it is created", async () => {
    const db = await seed();
    const { path, store } = await fileStore();
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(store);

    const response = await POST(tokenRequest());
    expect(response!.status).toBe(201);
    const [record] = await written(path);
    expect(record).toMatchObject({ revoked_at: null });
    expect(await db.select().from(keyProjections)).toEqual([
      expect.objectContaining({
        keyId: record!.key_id,
        surface: "playground",
        state: "active",
        ownerUserId: "u1",
      }),
    ]);
  });

  it("a deletion that revokes before the create lands leaves nothing published", async () => {
    const db = await seed();
    const { path, store } = await fileStore();
    deleteDuring(store, "before");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await POST(tokenRequest());
    expect(response!.status).toBe(500);
    expect(await response!.text()).not.toContain("srk_");
    // Only the deletion's revocation is in the store: the late create wrote
    // nothing over it.
    const [grant] = await db.select().from(playgroundGrants);
    expect(await written(path)).toEqual([
      { key_id: grant!.keyId, revoked_at: expect.any(String) },
    ]);
    expect(grant!.state).toBe("pending");
    expect(await db.select().from(keyProjections)).toEqual([
      expect.objectContaining({ state: "revoked" }),
    ]);
    expect(logged).toHaveBeenCalledWith("playground_token_projection_failed", {
      stage: "key_store",
      class: "not_published",
    });
  });

  it("a deletion between the create and the activation revokes the key", async () => {
    const db = await seed();
    const { path, store } = await fileStore();
    deleteDuring(store, "after");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await POST(tokenRequest());
    expect(response!.status).toBe(500);
    const [record] = await written(path);
    expect(record).toMatchObject({ salt: expect.any(String) });
    expect(record!.revoked_at).toEqual(expect.any(String));
    const [grant] = await db.select().from(playgroundGrants);
    expect(grant!.state).toBe("pending");
    expect(await db.select().from(keyProjections)).toEqual([
      expect.objectContaining({ state: "revoked" }),
    ]);
  });

  it("repair revokes an abandoned prepared key and never publishes one", async () => {
    const { db } = await freshDb();
    const { path, store } = await fileStore();
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(store);
    const now = new Date("2026-09-26T12:00:00Z");
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    await db.insert(keyProjections).values([
      {
        keyId: "a".repeat(16),
        surface: "playground",
        state: "prepared",
        createdAt: ago(16),
      },
      {
        keyId: "b".repeat(16),
        surface: "playground",
        state: "prepared",
        createdAt: ago(1),
      },
    ]);

    expect(await repairKeyProjections(now)).toEqual({
      adopted: 0,
      abandoned: 1,
      revoked: 1,
      failed: 0,
    });
    expect(await written(path)).toEqual([
      {
        key_id: "a".repeat(16),
        revoked_at: "2026-09-26T12:00:00.000000+00:00",
      },
    ]);
    const states = await db
      .select({ keyId: keyProjections.keyId, state: keyProjections.state })
      .from(keyProjections)
      .orderBy(keyProjections.keyId);
    expect(states.map((row) => row.state)).toEqual(["revoked", "prepared"]);
  });

  it("a retried revocation writes the stamp fixed on the first attempt", async () => {
    const { db } = await freshDb();
    const { path, store } = await fileStore();
    const keyId = "c".repeat(16);
    await db
      .insert(keyProjections)
      .values({ keyId, surface: "api", state: "active" });
    const first = new Date("2026-09-26T12:00:00Z");
    const later = new Date("2026-09-26T13:00:00Z");
    const revoke = vi
      .spyOn(store, "revoke")
      .mockRejectedValueOnce(
        Object.assign(new Error("x"), { statusCode: 503 }),
      );
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(store);

    await requestRevocation(db, eq(keyProjections.keyId, keyId), first);
    expect(await completeRevocations([keyId], first)).toMatchObject({
      failed: 1,
      lastFailure: { class: "service_unavailable", status: 503 },
    });
    const [pending] = await db.select().from(keyProjections);
    expect(pending).toMatchObject({ state: "revoke_pending", attempts: 1 });
    expect(pending!.nextAttemptAt!.getTime()).toBeGreaterThan(first.getTime());

    await requestRevocation(db, eq(keyProjections.keyId, keyId), later);
    expect(await completeRevocations([keyId], later)).toEqual({
      revoked: 1,
      failed: 0,
    });
    expect(revoke).toHaveBeenLastCalledWith(
      keyId,
      "2026-09-26T12:00:00.000000+00:00",
    );
    expect(await written(path)).toEqual([
      { key_id: keyId, revoked_at: "2026-09-26T12:00:00.000000+00:00" },
    ]);
  });
});

describe("the revoke-only repair (#218)", () => {
  const now = new Date("2026-09-28T03:00:00Z");
  const hoursAgo = (hours: number) =>
    new Date(now.getTime() - hours * 60 * 60 * 1000);

  async function pending(keyId: string, nextAttemptAt: Date, attempts = 0) {
    await getDb().insert(keyProjections).values({
      keyId,
      surface: "api",
      state: "revoke_pending",
      revokeStamp: "2026-09-20T00:00:00.000000+00:00",
      nextAttemptAt,
      attempts,
    });
  }

  it("a key that keeps failing cannot starve one due before it", async () => {
    await freshDb();
    const { path, store } = await fileStore();
    // "a…" sorts first by id, fails every day, and has backed off to the
    // 24-hour cap, so each daily pass finds it due again. "b…" has been due
    // since yesterday. The pass's budget allows one store call.
    const failing = "a".repeat(16);
    const waiting = "b".repeat(16);
    await pending(failing, now, 12);
    await pending(waiting, hoursAgo(23));
    let calls = 0;
    const revoke = store.revoke.bind(store);
    vi.spyOn(store, "revoke").mockImplementation(async (keyId, stamp) => {
      calls += 1;
      if (keyId === failing)
        throw Object.assign(new Error("x"), { statusCode: 503 });
      return revoke(keyId, stamp);
    });
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(store);

    expect(await repairKeyProjections(now, () => calls >= 1)).toMatchObject({
      revoked: 1,
      failed: 0,
    });
    expect(await written(path)).toEqual([
      { key_id: waiting, revoked_at: "2026-09-20T00:00:00.000000+00:00" },
    ]);
  });

  it("a crash after the store revoke is replayed with the same stamp", async () => {
    const { db } = await freshDb();
    const { path, store } = await fileStore();
    const keyId = "c".repeat(16);
    await pending(keyId, hoursAgo(1));
    const revoke = vi.spyOn(store, "revoke");
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(store);
    // The store write lands, then the transaction that records it fails.
    vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("lost"));

    await expect(repairKeyProjections(now)).rejects.toThrow("lost");
    const [stuck] = await db.select().from(keyProjections);
    expect(stuck).toMatchObject({ state: "revoke_pending", attempts: 0 });

    expect(await repairKeyProjections(now)).toMatchObject({ revoked: 1 });
    expect(revoke.mock.calls).toEqual([
      [keyId, "2026-09-20T00:00:00.000000+00:00"],
      [keyId, "2026-09-20T00:00:00.000000+00:00"],
    ]);
    expect(await written(path)).toEqual([
      { key_id: keyId, revoked_at: "2026-09-20T00:00:00.000000+00:00" },
    ]);
    const [done] = await db.select().from(keyProjections);
    expect(done).toMatchObject({ state: "revoked", nextAttemptAt: null });
  });

  it("a failing store's error text reaches neither the log nor the response", async () => {
    await freshDb();
    const keyId = "d".repeat(16);
    await pending(keyId, hoursAgo(1));
    const secret =
      "DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=c2VjcmV0LWtleQ==";
    const token = `srk_${keyId}_${"e".repeat(32)}`;
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue({
      list: async () => [],
      put: async () => {},
      createOnce: async () => true,
      revoke: async () => {
        throw Object.assign(new Error(`${secret} rejected ${token}`), {
          statusCode: 403,
        });
      },
    });
    vi.stubEnv("CRON_SECRET", "test-secret");
    const output = [
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "log").mockImplementation(() => {}),
    ];

    const response = await runCron(
      new Request("https://control.example/api/cron/content-retention", {
        headers: { authorization: "Bearer test-secret" },
      }),
    );
    const body = await response.text();
    expect(JSON.parse(body).keyRepair).toMatchObject({
      failed: 1,
      lastFailure: { class: "unauthorized", status: 403 },
    });
    const everything = [
      body,
      ...output.flatMap((spy) => spy.mock.calls.flat().map(printed)),
    ].join("\n");
    for (const leaked of [secret, "AccountKey", token, "srk_", keyId])
      expect(everything).not.toContain(leaked);
  });
});

describe("token route failure boundaries (#217)", () => {
  type Boundary = {
    name: string;
    inject: (db: Awaited<ReturnType<typeof seed>>, store: FileKeyStore) => void;
    /** The store after the request, as `[revoked?]` per record. */
    store: boolean[];
    projection: string[];
  };

  // The first transaction records the grant and the prepared projection; a
  // second one activates. A lost COMMIT acknowledgement is the transaction
  // committing and the driver reporting an error anyway.
  const boundaries: Boundary[] = [
    {
      name: "the first transaction fails",
      inject: (db) => {
        vi.spyOn(db, "transaction").mockRejectedValueOnce(
          Object.assign(new Error("connection reset"), { code: "08006" }),
        );
      },
      store: [],
      projection: [],
    },
    {
      name: "the first COMMIT's acknowledgement is lost",
      inject: (db) => {
        const real = db.transaction.bind(db);
        vi.spyOn(db, "transaction").mockImplementationOnce(async (run) => {
          await real(run);
          throw Object.assign(new Error("connection reset"), { code: "08006" });
        });
      },
      store: [],
      projection: ["prepared"],
    },
    {
      name: "the create writes, then throws",
      inject: (_db, store) => {
        const create = store.createOnce.bind(store);
        vi.spyOn(store, "createOnce").mockImplementationOnce(async (record) => {
          await create(record);
          // An SDK error can echo the entity it was sent.
          throw Object.assign(
            new Error(`insert failed: ${JSON.stringify(record)}`),
            { code: "ECONNRESET" },
          );
        });
      },
      store: [true],
      projection: ["revoked"],
    },
    {
      name: "the activation fails",
      inject: (db) => {
        const real = db.transaction.bind(db);
        vi.spyOn(db, "transaction")
          .mockImplementationOnce((run) => real(run))
          .mockRejectedValueOnce(
            Object.assign(new Error("deadlock"), { code: "40P01" }),
          );
      },
      store: [true],
      projection: ["revoked"],
    },
  ];

  it.each(boundaries)(
    "$name: no token, the key ends revoked or unpublished, nothing secret logged",
    async ({ inject, store: expectedStore, projection }) => {
      const db = await seed();
      const { path, store } = await fileStore();
      vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(store);
      const records: Array<{ salt: string; digest: string }> = [];
      const create = store.createOnce.bind(store);
      vi.spyOn(store, "createOnce").mockImplementation(async (record) => {
        records.push(record);
        return create(record);
      });
      inject(db, store);
      const output = [
        vi.spyOn(console, "error").mockImplementation(() => {}),
        vi.spyOn(console, "info").mockImplementation(() => {}),
        vi.spyOn(console, "warn").mockImplementation(() => {}),
        vi.spyOn(console, "log").mockImplementation(() => {}),
      ];

      const response = await POST(tokenRequest());
      expect(response!.status).toBe(500);
      const body = await response!.text();
      const stored = await written(path).catch(() => []);
      expect(stored.map((record) => record.revoked_at !== null)).toEqual(
        expectedStore,
      );
      expect(
        (await db.select().from(keyProjections)).map((row) => row.state),
      ).toEqual(projection);

      const everything = [
        body,
        ...output.flatMap((spy) => spy.mock.calls.flat().map(printed)),
      ].join("\n");
      expect(everything).not.toContain("srk_");
      for (const record of records) {
        expect(everything).not.toContain(record.salt);
        expect(everything).not.toContain(record.digest);
      }
    },
  );

  it("a key whose COMMIT acknowledgement was lost is revoked by the repair, never published", async () => {
    const db = await seed();
    const { path, store } = await fileStore();
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(store);
    boundaries[1]!.inject(db, store);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await POST(tokenRequest()))!.status).toBe(500);

    const later = new Date(Date.now() + 16 * 60 * 1000);
    expect(await repairKeyProjections(later)).toMatchObject({
      abandoned: 1,
      revoked: 1,
    });
    const [grant] = await db.select().from(playgroundGrants);
    expect(await written(path)).toEqual([
      { key_id: grant!.keyId, revoked_at: expect.any(String) },
    ]);
    // The grant stays charged until it expires; nothing released it early.
    expect(grant!.state).toBe("pending");
  });
});
