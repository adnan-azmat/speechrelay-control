import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { accounts, memberships, sessions, users } from "@/db/schema";
import { GET, POST } from "@/app/api/test-login/session/route";
import { lookupSessionUser } from "@/lib/auth/session";
import {
  LIMITED_TEST_USER,
  TEST_USER,
  withFixedTestSessions,
} from "@/lib/auth/test-login";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { freshDb } from "./helpers/db";

const SECRET = "s".repeat(48);
const ORIGIN = "https://app.example";
const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };

function request(
  headers: Record<string, string> = {},
  ip = "203.0.113.20",
  query = "",
): Request {
  return new Request(`${ORIGIN}/api/test-login/session${query}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${SECRET}`,
      origin: ORIGIN,
      "x-forwarded-for": ip,
      ...headers,
    },
  });
}

function cookieToken(response: Response): string {
  const match = /__Secure-authjs\.session-token=([^;]+)/.exec(
    response.headers.get("set-cookie") ?? "",
  );
  if (!match?.[1]) throw new Error("no session cookie");
  return match[1];
}

beforeEach(() => {
  process.env.TEST_LOGIN_SECRET = SECRET;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => {
  delete process.env.TEST_LOGIN_SECRET;
  vi.restoreAllMocks();
});

describe("test-only login", () => {
  it("looks like a missing page without a usable secret", async () => {
    const { db } = await freshDb();
    await expect(
      POST(request({ authorization: "Bearer wrong" })),
    ).rejects.toMatchObject(NOT_FOUND);
    await expect(POST(request({ authorization: "" }))).rejects.toMatchObject(
      NOT_FOUND,
    );
    process.env.TEST_LOGIN_SECRET = "too-short";
    await expect(
      POST(request({ authorization: "Bearer too-short" })),
    ).rejects.toMatchObject(NOT_FOUND);
    delete process.env.TEST_LOGIN_SECRET;
    await expect(POST(request())).rejects.toMatchObject(NOT_FOUND);
    expect(() => GET()).toThrow(
      expect.objectContaining(NOT_FOUND) as unknown as Error,
    );
    expect(await db.select().from(sessions)).toEqual([]);
  });

  it("refuses a cross-site request even with the secret", async () => {
    const { db } = await freshDb();
    const response = await POST(request({ origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    const crossSite = await POST(request({ "sec-fetch-site": "cross-site" }));
    expect(crossSite.status).toBe(403);
    expect(await db.select().from(sessions)).toEqual([]);
  });

  it("tells a secret holder to wait once the limit is spent", async () => {
    await freshDb();
    for (let i = 0; i < 10; i += 1)
      expect((await POST(request())).status).toBe(200);
    const limited = await POST(request());
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await POST(request({}, "203.0.113.21"))).status).toBe(200);
  });

  it("keeps Auth.js from extending a test session but not a real one", async () => {
    const { db } = await freshDb();
    const token = cookieToken(await POST(request()));
    await db.insert(users).values({ id: "real", email: "real@example.test" });
    await db.insert(sessions).values({
      sessionToken: "real-session",
      userId: "real",
      expires: new Date(Date.now() + 3_600_000),
    });
    const update = vi.fn(async () => null);
    const adapter = withFixedTestSessions({ updateSession: update });
    const later = new Date(Date.now() + 30 * 86_400_000);
    await adapter.updateSession!({ sessionToken: token, expires: later });
    await adapter.updateSession!({
      sessionToken: "real-session",
      expires: later,
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      sessionToken: "real-session",
      expires: later,
    });
  });

  it("signs in only the isolated test user, one short session at a time", async () => {
    const { db } = await freshDb();
    const first = await POST(request());
    expect(first.status).toBe(200);
    expect(first.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    const second = cookieToken(await POST(request()));

    expect(await lookupSessionUser(cookieToken(first))).toBeNull();
    expect(await lookupSessionUser(second)).toMatchObject({
      id: TEST_USER.id,
      email: TEST_USER.email,
    });
    const [row] = await db.select().from(sessions);
    expect(row!.expires.getTime() - Date.now()).toBeLessThanOrEqual(
      3600 * 1000,
    );
    expect(
      await db
        .select()
        .from(memberships)
        .where(eq(memberships.userId, TEST_USER.id)),
    ).toHaveLength(1);
    expect(await resolvePlaygroundAccount(db, TEST_USER.id)).toEqual({
      provider: TEST_USER.provider,
      providerAccountId: TEST_USER.providerAccountId,
    });
  });

  it("signs in the limited user as its own identity, beside the first", async () => {
    const { db } = await freshDb();
    const first = cookieToken(await POST(request()));
    const limited = cookieToken(
      await POST(request({}, undefined, "?user=limited")),
    );

    expect(await lookupSessionUser(first)).toMatchObject({ id: TEST_USER.id });
    expect(await lookupSessionUser(limited)).toMatchObject({
      id: LIMITED_TEST_USER.id,
      email: LIMITED_TEST_USER.email,
    });
    // Its own ledger identity is what keeps it off the unlimited allowlist.
    expect(await resolvePlaygroundAccount(db, LIMITED_TEST_USER.id)).toEqual({
      provider: LIMITED_TEST_USER.provider,
      providerAccountId: LIMITED_TEST_USER.providerAccountId,
    });
    const update = vi.fn(async () => null);
    await withFixedTestSessions({ updateSession: update }).updateSession!({
      sessionToken: limited,
      expires: new Date(Date.now() + 30 * 86_400_000),
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses an unknown test user without creating anything", async () => {
    const { db } = await freshDb();
    for (const query of ["?user=owner", "?user=", "?user=test-login-user"])
      expect((await POST(request({}, undefined, query))).status).toBe(400);
    expect(await db.select().from(users)).toEqual([]);
  });

  it("refuses the limited user once it shares a linked account's provider", async () => {
    const { db } = await freshDb();
    await POST(request({}, undefined, "?user=limited"));
    await db.insert(accounts).values({
      userId: LIMITED_TEST_USER.id,
      type: "oauth",
      provider: LIMITED_TEST_USER.provider,
      providerAccountId: "someone-else",
    });
    await expect(POST(request({}, undefined, "?user=limited"))).rejects.toThrow(
      "not isolated",
    );
  });

  it("refuses when the test user has gained another linked account", async () => {
    const { db } = await freshDb();
    await POST(request());
    await db.insert(accounts).values({
      userId: TEST_USER.id,
      type: "oauth",
      provider: "github",
      providerAccountId: "123",
    });
    await expect(POST(request())).rejects.toThrow("not isolated");
  });

  it("leaves a real user's session untouched", async () => {
    const { db } = await freshDb();
    await db.insert(users).values({ id: "real", email: "real@example.test" });
    await db.insert(sessions).values({
      sessionToken: "real-session",
      userId: "real",
      expires: new Date(Date.now() + 86_400_000),
    });
    await POST(request());
    expect(await lookupSessionUser("real-session")).toMatchObject({
      id: "real",
    });
  });
});

describe("test-only login proxy", () => {
  const call = (path: string, authorization = `Bearer ${SECRET}`) =>
    proxy(
      new NextRequest(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { authorization },
      }),
    ).headers.get("x-middleware-rewrite");

  it("routes only a request with the secret to the handler", () => {
    expect(call("/api/test-login")).toBe(`${ORIGIN}/api/test-login/session`);
    expect(call("/api/test-login?user=limited")).toBe(
      `${ORIGIN}/api/test-login/session?user=limited`,
    );
    // No rewrite: the request falls through to the genuine 404.
    expect(call("/api/test-login", "Bearer wrong")).toBeNull();
    expect(call("/api/test-login/session", "Bearer wrong")).toBe(
      `${ORIGIN}/api/test-login`,
    );
    delete process.env.TEST_LOGIN_SECRET;
    expect(call("/api/test-login")).toBeNull();
  });
});
