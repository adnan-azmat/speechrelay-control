import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";

const shared = globalThis as { speechrelayDb?: Db };
const poolOf = (db: Db) => (db as unknown as { $client: Pool }).$client;

afterEach(async () => {
  const db = shared.speechrelayDb;
  delete shared.speechrelayDb;
  if (db) await poolOf(db).end();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("getDb (#285)", () => {
  it("shares one pool across calls, module reloads and a cleared override", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://replace-me");
    const client = await import("@/db/client");
    const first = client.getDb();
    expect(client.getDb()).toBe(first);
    expect(poolOf(client.getDb())).toBe(poolOf(first));

    const fake = {} as Db;
    client.setDbForTests(fake);
    expect(client.getDb()).toBe(fake);
    client.setDbForTests(undefined);
    expect(client.getDb()).toBe(first);

    // A dev-server reload evaluates the module again; it must not add a pool.
    vi.resetModules();
    const reloaded = await import("@/db/client");
    expect(reloaded.getDb()).toBe(first);
    // Nothing connected: the pool has no clients.
    expect(poolOf(first).totalCount).toBe(0);
  });

  it("refuses a missing URL without creating a pool", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const client = await import("@/db/client");
    expect(() => client.getDb()).toThrow(/^DATABASE_URL is required$/);
    expect(shared.speechrelayDb).toBeUndefined();
  });

  it("survives an idle client error and logs only its class", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://replace-me");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = await import("@/db/client");
    const pool = poolOf(client.getDb());
    const error = Object.assign(
      new Error("terminating connection postgresql://u:secret@h/db"),
      { code: "57P01" },
    );
    expect(() => pool.emit("error", error)).not.toThrow();
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
