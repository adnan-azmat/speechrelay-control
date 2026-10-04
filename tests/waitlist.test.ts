import { describe, expect, it, vi } from "vitest";
import { apiAccessWaitlist } from "@/db/schema";
import { OPTIONS, POST } from "@/app/api/waitlist/route";
import { freshDb } from "./helpers/db";

const WWW_ORIGIN = "https://www.speechrelay.online";

function request(
  body: object | string,
  { ip = "203.0.113.10", origin }: { ip?: string; origin?: string } = {},
) {
  return new Request("http://x/api/waitlist", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip,
      ...(origin ? { origin } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("API access waitlist", () => {
  it("stores a signup but logs only a count, never the name or email", async () => {
    const { db } = await freshDb();
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const email = "four@example.test";
    const response = await POST(
      request({
        email,
        name: "Ada Lovelace",
        organization: "Analytical Engines",
        companyOrUseCase: "Conference transcription",
        needsFourSpeakers: true,
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(await db.select().from(apiAccessWaitlist)).toEqual([
      expect.objectContaining({
        email,
        name: "Ada Lovelace",
        organization: "Analytical Engines",
        companyOrUseCase: "Conference transcription",
        needsFourSpeakers: true,
        source: "api_access_waitlist",
      }),
    ]);
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain(email);
    expect(logged).not.toContain("Ada");
    expect(info).toHaveBeenCalledWith("waitlist_signup", { count: 1 });
    info.mockRestore();
  });

  it.each(["null", "[]", "42", "not json"])(
    "answers 400 to the body %s without storing anything",
    async (body) => {
      const { db } = await freshDb();
      const response = await POST(request(body, { origin: WWW_ORIGIN }));
      expect(response.status).toBe(400);
      expect(response.headers.get("access-control-allow-origin")).toBe(
        WWW_ORIGIN,
      );
      await expect(response.json()).resolves.toEqual({
        error: { code: "bad_request", message: "Invalid request body" },
      });
      expect(await db.select().from(apiAccessWaitlist)).toEqual([]);
    },
  );

  it("updates a duplicate email instead of adding another row", async () => {
    const { db } = await freshDb();
    await POST(request({ email: "same@example.test", name: "First Name" }));
    await POST(
      request({
        email: "SAME@example.test",
        name: "Second Name",
        organization: "Second Org",
      }),
    );
    expect(await db.select().from(apiAccessWaitlist)).toEqual([
      expect.objectContaining({
        email: "same@example.test",
        name: "Second Name",
        organization: "Second Org",
      }),
    ]);
  });

  it("requires a name and a valid email, and writes nothing when either fails", async () => {
    const { db } = await freshDb();
    const noName = await POST(
      request({ email: "person@example.test", name: "   " }),
    );
    expect(noName.status).toBe(400);
    await expect(noName.json()).resolves.toEqual({
      error: { code: "invalid_name", message: "A name is required" },
    });
    const badEmail = await POST(
      request({ email: "not an email", name: "Ada Lovelace" }),
    );
    expect(badEmail.status).toBe(400);
    await expect(badEmail.json()).resolves.toEqual({
      error: {
        code: "invalid_email",
        message: "A valid email is required",
      },
    });
    expect(await db.select().from(apiAccessWaitlist)).toEqual([]);
  });

  it("bounds repeated submissions from one IP", async () => {
    await freshDb();
    for (let index = 0; index < 5; index += 1) {
      expect(
        (
          await POST(
            request({
              email: `person${index}@example.test`,
              name: "Ada Lovelace",
            }),
          )
        ).status,
      ).toBe(200);
    }
    const response = await POST(
      request({ email: "blocked@example.test", name: "Ada Lovelace" }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3600");
  });

  it("answers only the marketing origin, before any work", async () => {
    const { db } = await freshDb();
    const forbidden = await POST(
      request(
        { email: "person@example.test", name: "Ada Lovelace" },
        { origin: "https://example.com" },
      ),
    );
    expect(forbidden.status).toBe(403);
    await expect(forbidden.json()).resolves.toEqual({
      error: { code: "origin_not_allowed", message: "Origin is not allowed" },
    });
    expect(await db.select().from(apiAccessWaitlist)).toEqual([]);

    const allowed = await POST(
      request(
        { email: "person@example.test", name: "Ada Lovelace" },
        { origin: WWW_ORIGIN },
      ),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(WWW_ORIGIN);
    expect(allowed.headers.get("vary")).toBe("Origin");
  });

  it("answers the preflight with the allowed method, and refuses any other origin", async () => {
    const allowed = await OPTIONS(
      new Request("http://x/api/waitlist", {
        method: "OPTIONS",
        headers: { origin: WWW_ORIGIN },
      }),
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(WWW_ORIGIN);
    expect(allowed.headers.get("access-control-allow-methods")).toContain(
      "POST",
    );

    const foreign = await OPTIONS(
      new Request("http://x/api/waitlist", {
        method: "OPTIONS",
        headers: { origin: "https://example.com" },
      }),
    );
    expect(foreign.status).toBe(403);
  });

  it("exposes Retry-After so a cross-origin form can render the wait", async () => {
    await freshDb();
    for (let index = 0; index < 5; index += 1) {
      await POST(
        request(
          { email: `person${index}@example.test`, name: "Ada Lovelace" },
          { origin: WWW_ORIGIN },
        ),
      );
    }
    const response = await POST(
      request(
        { email: "blocked@example.test", name: "Ada Lovelace" },
        { origin: WWW_ORIGIN },
      ),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3600");
    expect(response.headers.get("access-control-expose-headers")).toBe(
      "Retry-After",
    );
    expect(response.headers.get("access-control-allow-origin")).toBe(
      WWW_ORIGIN,
    );
  });
});
