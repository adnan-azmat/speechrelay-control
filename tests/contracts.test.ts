import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { KeyRecord } from "@/lib/keystore/record";

const root = join(process.cwd(), "contracts", "v1");
const fixtureBytes = readFileSync(join(root, "speechrelay-contracts.json"));
const fixture = JSON.parse(fixtureBytes.toString()) as {
  supplier_revision: string;
  examples: {
    token_record: KeyRecord;
    public_error_codes: string[];
    playground_entitlement_policy: Record<string, unknown>;
  };
};
const metadata = JSON.parse(
  readFileSync(join(root, "metadata.json"), "utf8"),
) as Record<string, unknown>;
const policy = fixture.examples.playground_entitlement_policy;
const requiredTokenFields = [
  "key_id",
  "label",
  "created_at",
  "revoked_at",
  "last_used_at",
  "quota_audio_seconds",
  "consumed_audio_seconds",
  "expires_at",
  "scopes",
  "project_id",
  "salt",
  "digest",
];

function assertTokenRecordContract(record: Record<string, unknown>) {
  expect(Object.keys(record).sort()).toEqual([...requiredTokenFields].sort());
  expect(record.scopes).toBe("asr,mode_mt,speakers_2,surface_playground");
}

function assertPlaygroundEntitlementPolicy(value: Record<string, unknown>) {
  expect(value).toEqual({
    allowed_modes: ["mt_asr"],
    audio_seconds_per_grant: 300,
    grants_per_day: 5,
    issued_scopes: [
      "asr",
      "mode_mt",
      "speakers_2",
      "store_content",
      "surface_playground",
    ],
    lifetime_audio_seconds: 3600,
    max_expected_speakers: 2,
    scope: "asr",
    store_content: true,
    token_ttl_seconds: 600,
    unlimited_account_quota: null,
  });
}

function deriveIssuedScopes(value: Record<string, unknown>) {
  const { allowed_modes, max_expected_speakers, scope, store_content } = value;
  if (
    !Array.isArray(allowed_modes) ||
    !allowed_modes.every((mode) => typeof mode === "string") ||
    typeof max_expected_speakers !== "number" ||
    typeof scope !== "string" ||
    typeof store_content !== "boolean"
  ) {
    throw new Error("invalid playground entitlement policy");
  }

  const modeScopes = allowed_modes.map((mode) => {
    if (mode === "mt_asr") return "mode_mt";
    if (mode === "ts_asr") return "mode_ts";
    throw new Error(`unsupported playground mode: ${mode}`);
  });
  return [
    scope,
    ...modeScopes,
    `speakers_${max_expected_speakers}`,
    ...(store_content ? ["store_content"] : []),
    // Every grant this policy issues is a playground grant (#103).
    "surface_playground",
  ];
}

describe("pinned supplier contract", () => {
  it("verifies its local canonical bytes without another checkout or network", () => {
    expect(createHash("sha256").update(fixtureBytes).digest("hex")).toBe(
      metadata.fixture_sha256,
    );
    expect(fixture.supplier_revision).toBe(metadata.supplier_git_revision);
    expect(metadata.canonicalization).toEqual(
      expect.objectContaining({ algorithm: "sha256", encoding: "utf-8" }),
    );
  });

  it("matches the projected key record and established playground outcomes", () => {
    const expectedFields: Record<keyof KeyRecord, true> = {
      key_id: true,
      label: true,
      created_at: true,
      revoked_at: true,
      last_used_at: true,
      quota_audio_seconds: true,
      consumed_audio_seconds: true,
      expires_at: true,
      scopes: true,
      project_id: true,
      salt: true,
      digest: true,
    };
    expect(Object.keys(expectedFields).sort()).toEqual(
      [...requiredTokenFields].sort(),
    );
    assertTokenRecordContract(fixture.examples.token_record);
    expect(fixture.examples.public_error_codes).toEqual(
      expect.arrayContaining([
        "playground_grant_limit",
        "playground_lifetime_exhausted",
        "projection_failed",
      ]),
    );
    assertPlaygroundEntitlementPolicy(policy);
    const issuedScopes = policy.issued_scopes;
    expect(issuedScopes).toEqual(deriveIssuedScopes(policy));
    expect(
      (issuedScopes as unknown[]).every(
        (scope) => typeof scope === "string" && /^[a-z0-9_]+$/.test(scope),
      ),
    ).toBe(true);
    expect(
      deriveIssuedScopes({ ...policy, max_expected_speakers: 3 }),
    ).not.toEqual(issuedScopes);
  });

  it("rejects missing token fields and entitlement drift in memory", () => {
    const missingDigest = { ...fixture.examples.token_record };
    delete (missingDigest as Partial<KeyRecord>).digest;
    expect(() => assertTokenRecordContract(missingDigest)).toThrow();
    expect(() =>
      assertPlaygroundEntitlementPolicy({
        ...policy,
        max_expected_speakers: 3,
      }),
    ).toThrow();
    const missingIssuedScopes = { ...policy };
    delete missingIssuedScopes.issued_scopes;
    expect(() =>
      assertPlaygroundEntitlementPolicy(missingIssuedScopes),
    ).toThrow();
    expect(() =>
      assertPlaygroundEntitlementPolicy({
        ...policy,
        issued_scopes: ["asr", "mode_mt", "speakers_4"],
      }),
    ).toThrow();
  });
});
