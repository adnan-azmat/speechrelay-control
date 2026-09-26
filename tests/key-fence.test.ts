import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/playground/token/route";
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
