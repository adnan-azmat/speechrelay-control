import { afterEach, describe, expect, it } from "vitest";
import { requestOriginFailure } from "@/lib/request-origin";

afterEach(() => {
  delete process.env.AUTH_URL;
});

function request(
  origin?: string,
  headers: Record<string, string> = {},
  url = "https://control.example/api/mutate",
) {
  return new Request(url, {
    method: "POST",
    headers: {
      ...(origin === undefined ? {} : { origin }),
      ...headers,
    },
  });
}

describe("request origin guard", () => {
  it("accepts the control request origin and an exact configured allowlist entry", () => {
    expect(requestOriginFailure(request("https://control.example"))).toBeNull();
    expect(
      requestOriginFailure(request("https://play.example"), [
        "https://play.example",
      ]),
    ).toBeNull();
  });

  it("uses the configured control origin instead of the request host", () => {
    process.env.AUTH_URL = "https://app.speechrelay.online";
    expect(
      requestOriginFailure(
        request("https://app.speechrelay.online", {}, "https://internal/api"),
      ),
    ).toBeNull();
    expect(
      requestOriginFailure(
        request("https://internal", {}, "https://internal/api"),
      ),
    ).not.toBeNull();
  });

  it("refuses missing, foreign, malformed and cross-site origins", async () => {
    for (const candidate of [
      request(),
      request("https://attacker.example"),
      request("not-an-origin"),
      request("https://control.example", { "sec-fetch-site": "cross-site" }),
      request("https://control.example", { "sec-fetch-site": "none" }),
    ]) {
      const failure = requestOriginFailure(candidate);
      if (!failure) throw new Error("origin guard accepted an unsafe request");
      expect(failure.status).toBe(403);
      await expect(failure.json()).resolves.toEqual({
        error: { code: "origin_not_allowed", message: "Origin is not allowed" },
      });
    }
  });
});
