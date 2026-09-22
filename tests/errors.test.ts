import { describe, expect, it } from "vitest";
import { describeError, redact } from "@/lib/errors";

// #198 added logging to catches that used to discard their error. The whole
// point of this helper is that turning an outage into a log line must not turn
// a credential into one, so the redaction is the part worth testing.

describe("describeError (#198)", () => {
  it("names the failure so a key-store outage can be told from a database one", () => {
    const failure = new TypeError("Table client could not reach the account");
    expect(describeError(failure)).toEqual({
      name: "TypeError",
      message: "Table client could not reach the account",
    });
    expect(describeError("not an error object")).toEqual({
      name: "string",
      message: "not an error object",
    });
  });

  it("removes credential shapes an SDK might have put in its message", () => {
    const cases = [
      "connect failed: AccountName=x;AccountKey=abc123def456==;Table=y",
      "denied for SharedAccessSignature=sv=2024&sig=Zm9vYmFy%3D",
      "GET https://t.table.core.windows.net/x?sv=2024&se=2026-09-30&sig=SECRETSIG",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
    ];
    for (const message of cases) {
      const safe = redact(message);
      for (const secret of [
        "abc123def456==",
        "Zm9vYmFy%3D",
        "SECRETSIG",
        "eyJhbGciOiJIUzI1NiJ9.payload.signature",
      ]) {
        expect(safe, message).not.toContain(secret);
      }
      expect(safe).toContain("[redacted]");
    }
  });

  it("never lets a customer token through, which is returned once and never stored", () => {
    // The shape from the key-record contract: srk_<16>_<32> over the base32
    // alphabet. If this ever appeared in a log the token would be recoverable.
    const token = `srk_${"a".repeat(16)}_${"b".repeat(32)}`;
    const safe = describeError(new Error(`issuing ${token} failed`)).message;
    expect(safe).not.toContain(token);
    expect(safe).toBe("issuing [redacted] failed");
  });

  it("leaves an innocent message alone, so the log stays readable", () => {
    expect(redact("ECONNREFUSED 10.0.0.1:443")).toBe(
      "ECONNREFUSED 10.0.0.1:443",
    );
  });

  it("drops the bound values Drizzle appends to a failed query", () => {
    // What DrizzleQueryError's message looks like when provisioning fails: the
    // bound values include the slug built from the email local part.
    const wrapped = new Error(
      'Failed query: insert into "organizations" ("name", "slug") values ($1, $2)\nparams: Personal,alice.example',
    );
    const safe = describeError(wrapped).message;
    expect(safe).toContain("Failed query");
    expect(safe).not.toContain("alice.example");
    expect(safe).not.toContain("params:");
  });
});
