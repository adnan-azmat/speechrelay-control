import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST, OPTIONS } from "@/app/api/playground/token/route";
import {
  accounts,
  apiKeys,
  memberships,
  organizations,
  playgroundGrants,
  projects,
  sessions,
  users,
} from "@/db/schema";
import { freshDb } from "./helpers/db";
import { getPlaygroundConfig } from "@/lib/playground";
import * as keyStore from "@/lib/keystore";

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

async function seed(withMembership = true) {
  const { db } = await freshDb();
  await db.insert(users).values({ id: "u1", email: "one@example.test" });
  await db.insert(accounts).values({
    userId: "u1",
    type: "oauth",
    provider: "google",
    providerAccountId: "google-u1",
  });
  if (withMembership) {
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
  }
  await db.insert(sessions).values({
    sessionToken: "live",
    userId: "u1",
    expires: new Date(Date.now() + 60_000),
  });
  return db;
}

function request(init?: RequestInit) {
  return new Request("https://control.example/api/playground/token", {
    method: "POST",
    ...init,
    headers: {
      origin: "https://play.speechrelay.online",
      cookie: "authjs.session-token=live",
      ...(init?.headers ?? {}),
    },
  });
}

async function enableStore() {
  const directory = await mkdtemp(join(tmpdir(), "srk-playground-"));
  process.env.KEYSTORE_FILE_PATH = join(directory, "keys.json");
  process.env.PLAYGROUND_ORIGIN = "https://play.speechrelay.online";
  return join(directory, "keys.json");
}

async function applyUnlimitedGrantMigration(
  db: Awaited<ReturnType<typeof seed>>,
) {
  await db.execute(
    sql`ALTER TABLE playground_grants ALTER COLUMN quota_audio_seconds DROP NOT NULL`,
  );
}

describe("playground token route", () => {
  it("rejects invalid numeric playground configuration", () => {
    expect(() =>
      getPlaygroundConfig({
        NODE_ENV: "test",
        PLAYGROUND_ORIGIN: "https://play.speechrelay.online",
        PLAYGROUND_TOKEN_TTL_SECONDS: "0",
      }),
    ).toThrow("PLAYGROUND_TOKEN_TTL_SECONDS");
    expect(() =>
      getPlaygroundConfig({
        NODE_ENV: "test",
        PLAYGROUND_ORIGIN: "https://play.speechrelay.online",
        PLAYGROUND_AUDIO_SECONDS: "NaN",
      }),
    ).toThrow("PLAYGROUND_AUDIO_SECONDS");
  });

  it("parses a case-normalized, deduplicated account allowlist and rejects malformed entries", () => {
    const config = getPlaygroundConfig({
      NODE_ENV: "test",
      PLAYGROUND_ORIGIN: "https://play.speechrelay.online",
      PLAYGROUND_UNLIMITED_ACCOUNTS:
        " Google:123,google:123,github:CaseSensitiveId ",
    });
    expect(config?.unlimitedAccounts).toEqual(
      new Set(["google:123", "github:CaseSensitiveId"]),
    );
    expect(() =>
      getPlaygroundConfig({
        NODE_ENV: "test",
        PLAYGROUND_ORIGIN: "https://play.speechrelay.online",
        PLAYGROUND_UNLIMITED_ACCOUNTS: "google",
      }),
    ).toThrow("PLAYGROUND_UNLIMITED_ACCOUNTS");
    expect(() =>
      getPlaygroundConfig({
        NODE_ENV: "test",
        PLAYGROUND_ORIGIN: "https://play.speechrelay.online",
        PLAYGROUND_UNLIMITED_ACCOUNTS: "google:",
      }),
    ).toThrow("PLAYGROUND_UNLIMITED_ACCOUNTS");
  });

  it("requires a signed-in user before minting", async () => {
    const { db } = await freshDb();
    process.env.PLAYGROUND_ORIGIN = "https://play.speechrelay.online";
    expect(
      (await POST(new Request("http://x", { method: "POST" })))!.status,
    ).toBe(403);
    expect(
      (await POST(
        new Request("http://x", {
          method: "POST",
          headers: { origin: "https://play.speechrelay.online" },
        }),
      ))!.status,
    ).toBe(401);
    expect(await db.select().from(apiKeys)).toEqual([]);
  });

  it("returns a distinct error for a user with no organization", async () => {
    await seed(false);
    const path = await enableStore();
    const response = await POST(request());
    expect(response!.status).toBe(403);
    expect(await response!.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "no_organization" }),
      }),
    );
  });

  it("mints an expiring ASR-only token without exposing stored secrets", async () => {
    const db = await seed();
    const path = await enableStore();
    process.env.PLAYGROUND_TOKEN_TTL_SECONDS = "600";
    process.env.PLAYGROUND_AUDIO_SECONDS = "321";
    const before = Date.now();
    const response = await POST(
      request({ headers: { origin: "https://play.speechrelay.online" } }),
    );
    expect(response!.status).toBe(201);
    const body = (await response!.json()) as {
      token: string;
      expires_at: string;
    };
    expect(body.token).toMatch(/^srk_/);
    expect(body.expires_at).toMatch(/\+00:00$/);
    expect(new Date(body.expires_at).getTime()).toBeGreaterThan(before);
    expect(JSON.stringify(body)).not.toContain("salt");
    expect(JSON.stringify(body)).not.toContain("digest");
    const record = (
      JSON.parse(await readFile(path, "utf8")) as Array<Record<string, unknown>>
    )[0];
    expect(record).toEqual(
      expect.objectContaining({
        scopes: "asr,surface_playground",
        quota_audio_seconds: 321,
        expires_at: body.expires_at,
      }),
    );
    expect(record?.expires_at).not.toBeNull();
    expect(record?.salt).toBeDefined();
    expect(record?.digest).toBeDefined();
    const row = (await db.select().from(apiKeys))[0];
    expect(record?.project_id).toBe(row?.projectId);
    expect(row?.salt).toBe(record?.salt);
    expect(row?.digest).toBe(record?.digest);
    expect((await db.select().from(projects))[0]).toEqual(
      expect.objectContaining({ name: "Playground", slug: "playground" }),
    );
  });

  it("limits grants in a rolling 24-hour window", async () => {
    const db = await seed();
    await enableStore();
    process.env.PLAYGROUND_GRANTS_PER_DAY = "2";
    expect((await POST(request()))!.status).toBe(201);
    expect((await POST(request()))!.status).toBe(201);
    const response = await POST(request());
    expect(response!.status).toBe(429);
    expect(response!.headers.get("retry-after")).toBe("86400");
    expect(await db.select().from(apiKeys)).toHaveLength(2);
  });

  it("keeps a failed key-store projection pending and charged", async () => {
    const db = await seed();
    await enableStore();
    process.env.PLAYGROUND_LIFETIME_AUDIO_SECONDS = "300";
    process.env.PLAYGROUND_AUDIO_SECONDS = "300";
    process.env.PLAYGROUND_GRANTS_PER_DAY = "5";
    const store = await keyStore.getKeyStore();
    const put = vi.spyOn(keyStore, "getKeyStore").mockResolvedValue({
      list: store.list.bind(store),
      put: async () => {
        throw new Error("projection failed");
      },
      revoke: store.revoke.bind(store),
    } as Awaited<ReturnType<typeof keyStore.getKeyStore>>);

    const failed = await POST(request());
    expect(failed!.status).toBe(500);
    expect(await failed!.json()).toEqual({
      error: { code: "projection_failed", message: "Unable to issue key" },
    });
    expect((await db.select().from(playgroundGrants))[0]).toEqual(
      expect.objectContaining({ state: "pending" }),
    );

    put.mockRestore();
    const refused = await POST(request());
    expect(refused!.status).toBe(403);
    expect(await refused!.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "playground_lifetime_exhausted",
        }),
      }),
    );
  });

  it.each([undefined, ""])(
    "treats an %s allowlist as empty for the daily grant limit",
    async (allowlist) => {
      const db = await seed();
      await enableStore();
      await applyUnlimitedGrantMigration(db);
      process.env.PLAYGROUND_GRANTS_PER_DAY = "1";
      if (allowlist === undefined) {
        delete process.env.PLAYGROUND_UNLIMITED_ACCOUNTS;
      } else {
        process.env.PLAYGROUND_UNLIMITED_ACCOUNTS = allowlist;
      }
      expect((await POST(request()))!.status).toBe(201);
      const response = await POST(request());
      expect(response!.status).toBe(429);
      expect(await db.select().from(apiKeys)).toHaveLength(1);
    },
  );

  it("is inert without an allowed origin and rejects other origins without CORS", async () => {
    await seed();
    let response = await POST(request());
    expect(response!.status).toBe(404);
    expect(response!.headers.get("access-control-allow-origin")).toBeNull();
    await enableStore();
    response = await POST(
      request({ headers: { origin: "https://attacker.example" } }),
    );
    expect(response!.status).toBe(403);
    expect(response!.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers allowed preflights with the exact origin", async () => {
    process.env.PLAYGROUND_ORIGIN = "https://play.speechrelay.online";
    const response = await OPTIONS(
      new Request("http://x", {
        method: "OPTIONS",
        headers: { origin: "https://play.speechrelay.online" },
      }),
    );
    expect(response!.status).toBe(204);
    expect(response!.headers.get("access-control-allow-origin")).toBe(
      "https://play.speechrelay.online",
    );
    expect(response!.headers.get("access-control-allow-origin")).not.toBe("*");
    expect(response!.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );
    expect(response!.headers.get("access-control-allow-methods")).toBe(
      "POST, OPTIONS",
    );
    expect(response!.headers.get("access-control-allow-headers")).toBe(
      "content-type",
    );
    expect(response!.headers.get("vary")).toBe("Origin");
  });
});
