import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { rateLimitHits, rateLimitSalt } from "@/db/schema";
import { clientAddress, takeRateLimit } from "@/lib/rate-limit";
import { freshDb } from "./helpers/db";

describe("database rate limits", () => {
  it.each([
    ["waitlist", 5],
    ["playground_attempts", 30],
  ] as const)(
    "allows %s limit of %i requests and refuses the next",
    async (bucket, limit) => {
      await freshDb();
      for (let index = 0; index < limit; index += 1) {
        await expect(takeRateLimit(bucket, "203.0.113.10")).resolves.toEqual({
          allowed: true,
          retryAfterSeconds: 0,
        });
      }
      const refused = await takeRateLimit(bucket, "203.0.113.10");
      expect(refused.allowed).toBe(false);
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(3600);
    },
  );

  it("gives different addresses separate budgets", async () => {
    await freshDb();
    for (let index = 0; index < 5; index += 1) {
      await takeRateLimit("waitlist", "203.0.113.10");
    }
    expect((await takeRateLimit("waitlist", "203.0.113.10")).allowed).toBe(
      false,
    );
    expect((await takeRateLimit("waitlist", "203.0.113.11")).allowed).toBe(
      true,
    );
  });

  it("separates bucket hashes for the same address", async () => {
    const { db } = await freshDb();
    const address = "203.0.113.10";
    for (let index = 0; index < 5; index += 1) {
      await takeRateLimit("waitlist", address);
    }
    expect((await takeRateLimit("waitlist", address)).allowed).toBe(false);
    await takeRateLimit("playground_attempts", address);
    const hits = await db.select().from(rateLimitHits);
    expect(hits).toHaveLength(6);
    expect(new Set(hits.map((hit) => hit.clientHash)).size).toBe(2);
    for (const hit of hits) {
      expect(hit.clientHash).not.toContain(address);
      expect(hit.clientHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("purges expired hashes before deciding and removes them from storage", async () => {
    const { db } = await freshDb();
    await takeRateLimit("waitlist", "203.0.113.10");
    await db.execute(
      sql`UPDATE rate_limit_hits SET created_at = now() - interval '1 hour' - interval '1 second'`,
    );
    await expect(takeRateLimit("waitlist", "203.0.113.10")).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(await db.select().from(rateLimitHits)).toHaveLength(1);
  });

  it("does not count expired hits when retention has not run", async () => {
    const { db } = await freshDb();
    const address = "203.0.113.10";
    const [salt] = await db.select().from(rateLimitSalt);
    if (!salt) throw new Error("rate limit salt is missing");
    const clientHash = createHash("sha256")
      .update(`${salt.salt}:waitlist:${address}`)
      .digest("hex");
    for (let index = 0; index < 5; index += 1) {
      await db.insert(rateLimitHits).values({
        bucket: "waitlist",
        clientHash,
        createdAt: new Date(Date.now() - 60 * 60 * 1000 - 1000),
      });
    }

    const dbWithoutRetentionDelete = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return async (callback: (tx: typeof db) => Promise<unknown>) =>
            callback(
              new Proxy(db, {
                get(transaction, transactionProperty, transactionReceiver) {
                  if (transactionProperty === "delete") {
                    return () => ({ where: async () => undefined });
                  }
                  return Reflect.get(
                    transaction,
                    transactionProperty,
                    transactionReceiver,
                  );
                },
              }),
            );
        }
        return Reflect.get(target, property, receiver);
      },
    });
    vi.resetModules();
    const { setDbForTests: setFreshDbForTests } = await import("@/db/client");
    setFreshDbForTests(dbWithoutRetentionDelete);
    const { takeRateLimit: freshTakeRateLimit } = await import(
      "@/lib/rate-limit"
    );

    await expect(freshTakeRateLimit("waitlist", address)).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
  });

  it("refuses a missing client address like an ordinary rate-limit refusal", async () => {
    await freshDb();
    const address = "203.0.113.10";
    for (let index = 0; index < 5; index += 1) {
      await takeRateLimit("waitlist", address);
    }
    const ordinaryRefusal = await takeRateLimit("waitlist", address);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const request = new Request("https://example.test");

    expect(clientAddress(request)).toBeNull();
    const refusal = await takeRateLimit("waitlist", clientAddress(request));
    // Same shape and same verdict, not the same number: an ordinary refusal's
    // retryAfterSeconds counts down from the oldest hit, so asserting equality
    // would fail whenever the seeding above took more than a second, which on
    // a loaded shared node it can.
    expect(Object.keys(refusal).sort()).toEqual(
      Object.keys(ordinaryRefusal).sort(),
    );
    expect(refusal.allowed).toBe(ordinaryRefusal.allowed);
    expect(refusal.allowed).toBe(false);
    expect(refusal.retryAfterSeconds).toBeGreaterThan(0);
    expect(refusal.retryAfterSeconds).toBeLessThanOrEqual(60 * 60);
    expect(error).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith("rate_limit.client_address_missing");
    error.mockRestore();
  });

  it("uses x-real-ip when x-forwarded-for is absent", async () => {
    await freshDb();
    const first = clientAddress(
      new Request("https://example.test", {
        headers: { "x-real-ip": "203.0.113.10" },
      }),
    );
    const second = clientAddress(
      new Request("https://example.test", {
        headers: { "x-real-ip": "203.0.113.11" },
      }),
    );
    expect(first).toBe("203.0.113.10");
    expect(second).toBe("203.0.113.11");
    for (let index = 0; index < 5; index += 1) {
      await takeRateLimit("waitlist", first);
    }
    expect((await takeRateLimit("waitlist", first)).allowed).toBe(false);
    expect((await takeRateLimit("waitlist", second)).allowed).toBe(true);
  });

  it("keeps the count when the module cache is reset", async () => {
    vi.resetModules();
    const { freshDb: freshModuleDb } = await import("./helpers/db");
    const { db } = await freshModuleDb();
    const { takeRateLimit: initialTakeRateLimit } = await import(
      "@/lib/rate-limit"
    );
    for (let index = 0; index < 5; index += 1) {
      await initialTakeRateLimit("waitlist", "203.0.113.10");
    }
    vi.resetModules();
    const { setDbForTests } = await import("@/db/client");
    setDbForTests(db);
    const { takeRateLimit: freshTakeRateLimit } = await import(
      "@/lib/rate-limit"
    );
    expect((await freshTakeRateLimit("waitlist", "203.0.113.10")).allowed).toBe(
      false,
    );
  });

  it("does not alter the anonymous playground attempts table", async () => {
    const { db } = await freshDb();
    const result = await db.execute(
      sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'playground_attempts' ORDER BY column_name`,
    );
    expect(result.rows.map((row) => row.column_name)).toEqual([
      "created_at",
      "id",
      "reason",
      "user_id",
    ]);
  });
});
