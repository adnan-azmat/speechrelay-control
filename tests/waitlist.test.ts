import { afterEach, describe, expect, it, vi } from "vitest";
import { apiAccessWaitlist } from "@/db/schema";
import { POST } from "@/app/api/waitlist/route";
import { resetWaitlistRateLimitForTests } from "@/lib/waitlist/rate-limit";
import { freshDb } from "./helpers/db";

function request(body: object, ip = "203.0.113.10") {
  return new Request("http://x/api/waitlist", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

afterEach(() => resetWaitlistRateLimitForTests());

describe("API access waitlist", () => {
  it("stores a valid signup, returns only a plain success shape, and never logs its email", async () => {
    const { db } = await freshDb();
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const email = "four@example.test";
    const response = await POST(
      request({
        email,
        companyOrUseCase: "Conference transcription",
        needsFourSpeakers: true,
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(await db.select().from(apiAccessWaitlist)).toEqual([
      expect.objectContaining({
        email,
        companyOrUseCase: "Conference transcription",
        needsFourSpeakers: true,
        source: "api_access_waitlist",
      }),
    ]);
    expect(JSON.stringify(info.mock.calls)).not.toContain(email);
    expect(info).toHaveBeenCalledWith("waitlist_signup", { count: 1 });
    info.mockRestore();
  });

  it("updates a duplicate email instead of adding another row", async () => {
    const { db } = await freshDb();
    await POST(
      request({ email: "same@example.test", companyOrUseCase: "first" }),
    );
    await POST(
      request({
        email: "SAME@example.test",
        companyOrUseCase: "second",
        needsFourSpeakers: true,
      }),
    );
    expect(await db.select().from(apiAccessWaitlist)).toEqual([
      expect.objectContaining({
        email: "same@example.test",
        companyOrUseCase: "second",
        needsFourSpeakers: true,
      }),
    ]);
  });

  it("rejects invalid email without writing", async () => {
    const { db } = await freshDb();
    const response = await POST(request({ email: "not an email" }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: { code: "invalid_email", message: "A valid email is required" },
    });
    expect(await db.select().from(apiAccessWaitlist)).toEqual([]);
  });

  it("bounds repeated submissions from one IP", async () => {
    await freshDb();
    for (let index = 0; index < 5; index += 1) {
      expect(
        (await POST(request({ email: `person${index}@example.test` }))).status,
      ).toBe(200);
    }
    const response = await POST(request({ email: "blocked@example.test" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3600");
  });
});
