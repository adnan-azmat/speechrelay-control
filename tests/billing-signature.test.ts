import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyStripeSignature } from "@/lib/billing/signature";

const secret = "whsec_test";
const now = 1_700_000_000;
const payload = '{"id":"evt_1"}';

function signature(value = payload, signingSecret = secret, timestamp = now) {
  return createHmac("sha256", signingSecret)
    .update(`${timestamp}.${value}`)
    .digest("hex");
}

function verify(header: string, value = payload, signingSecret = secret) {
  return verifyStripeSignature({
    payload: value,
    header,
    secret: signingSecret,
    nowSeconds: now,
  });
}

describe("verifyStripeSignature", () => {
  it("accepts a valid signature", () => {
    expect(verify(`t=${now},v1=${signature()}`)).toBe(true);
  });

  it("rejects a tampered payload", () => {
    expect(verify(`t=${now},v1=${signature()}`, '{"id":"evt_2"}')).toBe(false);
  });

  it("rejects a wrong secret", () => {
    expect(verify(`t=${now},v1=${signature()}`, payload, "whsec_wrong")).toBe(
      false,
    );
  });

  it("rejects stale and too-far-future timestamps", () => {
    expect(
      verify(`t=${now - 301},v1=${signature(payload, secret, now - 301)}`),
    ).toBe(false);
    expect(
      verify(`t=${now + 301},v1=${signature(payload, secret, now + 301)}`),
    ).toBe(false);
  });

  it("rejects malformed headers without throwing", () => {
    for (const header of [
      "",
      `v1=${signature()}`,
      `t=${now}`,
      `t=not-a-number,v1=${signature()}`,
      `t=${now},v1=not-hex`,
    ]) {
      expect(() => verify(header)).not.toThrow();
      expect(verify(header)).toBe(false);
    }
  });

  it("checks every v1 candidate", () => {
    expect(verify(`t=${now},v1=${"0".repeat(64)},v1=${signature()}`)).toBe(
      true,
    );
  });
});
