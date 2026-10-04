import { afterEach, describe, expect, it } from "vitest";
import { POST } from "@/app/api/playground/attempts/route";
import { playgroundAttempts, sessions, users } from "@/db/schema";
import { freshDb } from "./helpers/db";

afterEach(() => {
  delete process.env.PLAYGROUND_ORIGIN;
});

function request(body: BodyInit, init: RequestInit = {}) {
  return new Request("https://control.example/api/playground/attempts", {
    method: "POST",
    body,
    ...init,
    // Every real request to this route arrives through Vercel with a
    // forwarded address. The limiter now refuses a request that has none, so
    // a header-less fixture would be testing a state production cannot reach.
    headers: {
      "content-type": "application/json",
      origin: "https://play.speechrelay.online",
      "x-forwarded-for": "203.0.113.7",
      ...(init.headers ?? {}),
    },
  });
}

function enablePlayground() {
  process.env.PLAYGROUND_ORIGIN = "https://play.speechrelay.online";
}

describe("playground attempts route", () => {
  it("is unavailable when the playground origin is unset", async () => {
    expect((await POST(request('{"reason":"fleet_down"}')))!.status).toBe(404);
  });

  it("rejects a wrong origin", async () => {
    enablePlayground();
    const response = await POST(
      request('{"reason":"fleet_down"}', {
        headers: { origin: "https://attacker.example" },
      }),
    );
    expect(response!.status).toBe(403);
    expect(await response!.json()).toEqual({
      error: { code: "origin_not_allowed", message: "Origin is not allowed" },
    });
  });

  it("rejects a missing origin before recording the attempt", async () => {
    const { db } = await freshDb();
    enablePlayground();
    const response = await POST(
      new Request("https://control.example/api/playground/attempts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.7",
        },
        body: '{"reason":"fleet_down"}',
      }),
    );
    expect(response!.status).toBe(403);
    expect(await db.select().from(playgroundAttempts)).toEqual([]);
  });

  it("records a signed-out fleet-down arrival", async () => {
    const { db } = await freshDb();
    enablePlayground();
    const response = await POST(request('{"reason":"fleet_down"}'));
    expect(response!.status).toBe(200);
    expect(await response!.json()).toEqual({ ok: true });
    expect(await db.select().from(playgroundAttempts)).toEqual([
      expect.objectContaining({ reason: "fleet_down", userId: null }),
    ]);
  });

  it("records an at-capacity arrival", async () => {
    const { db } = await freshDb();
    enablePlayground();
    expect((await POST(request('{"reason":"at_capacity"}')))!.status).toBe(200);
    expect(await db.select().from(playgroundAttempts)).toEqual([
      expect.objectContaining({ reason: "at_capacity" }),
    ]);
  });

  it("rejects an unrecognised reason without inserting a row", async () => {
    const { db } = await freshDb();
    enablePlayground();
    expect((await POST(request('{"reason":"bored"}')))!.status).toBe(400);
    expect(await db.select().from(playgroundAttempts)).toEqual([]);
  });

  it.each(["not json", "null", "[]", '"fleet_down"'])(
    "answers 400 to the body %s without inserting a row",
    async (body) => {
      const { db } = await freshDb();
      enablePlayground();
      const response = (await POST(request(body)))!;
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: { code: "bad_request", message: "Invalid request body" },
      });
      expect(await db.select().from(playgroundAttempts)).toEqual([]);
    },
  );

  it("records the existing session user when one is available", async () => {
    const { db } = await freshDb();
    enablePlayground();
    await db.insert(users).values({ id: "u1", email: "one@example.test" });
    await db.insert(sessions).values({
      sessionToken: "live",
      userId: "u1",
      expires: new Date(Date.now() + 60_000),
    });
    const response = await POST(
      request('{"reason":"fleet_down"}', {
        headers: { cookie: "authjs.session-token=live" },
      }),
    );
    expect(response!.status).toBe(200);
    expect(await db.select().from(playgroundAttempts)).toEqual([
      expect.objectContaining({ userId: "u1" }),
    ]);
  });

  it("rate limits after thirty attempts from one address", async () => {
    const { db } = await freshDb();
    enablePlayground();
    for (let index = 0; index < 30; index += 1) {
      expect(
        (await POST(
          request('{"reason":"fleet_down"}', {
            headers: { "x-forwarded-for": "203.0.113.1" },
          }),
        ))!.status,
      ).toBe(200);
    }
    const response = await POST(
      request('{"reason":"fleet_down"}', {
        headers: { "x-forwarded-for": "203.0.113.1" },
      }),
    );
    expect(response!.status).toBe(429);
    expect(response!.headers.get("retry-after")).not.toBeNull();
    expect(await db.select().from(playgroundAttempts)).toHaveLength(30);
  });
});
