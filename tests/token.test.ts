import { describe, expect, it } from "vitest";
import { digest, formatTimestamp, generateToken } from "@/lib/keystore";
describe("key format", () => {
  it("generates 5000 valid unique token IDs", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const value = generateToken();
      expect(value.token).toMatch(/^srk_[a-z2-7]{16}_[a-z2-7]{32}$/);
      ids.add(value.keyId);
    }
    expect(ids.size).toBe(5000);
  });
  it("formats worker-compatible UTC microseconds", () => {
    const value = formatTimestamp(new Date("2026-08-25T06:26:52.225Z"));
    expect(value).toBe("2026-08-25T06:26:52.225000+00:00");
    expect(value).not.toContain("Z");
    expect(value).toMatch(/\.\d{6}\+00:00$/);
  });
  it("digests raw salt bytes", () => {
    const salt = "00112233445566778899aabbccddeeff";
    const secret = "abcdefghijklmnopqrstuvwxyz234567";
    expect(digest(salt, secret)).toBe(
      "5b2d8e3857c712c964806a715d32c2261c5c182372b72cf132e0af86c09b139a",
    );
    expect(digest(salt, secret)).not.toBe(
      "c4d66888b0e5aeb0e0cb23685fa3e2fa2d681fee70600ef9f3fb26f2b267a780",
    );
  });
});
