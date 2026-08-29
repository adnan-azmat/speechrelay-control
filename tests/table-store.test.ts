import { describe, expect, it } from "vitest";
import { TableKeyStore } from "@/lib/keystore/table-store";
describe("Azure Table encoding", () => {
  it("uses worker entity names", async () => {
    const entities: Array<{ entity: Record<string, unknown>; mode: string }> =
      [];
    const store = new TableKeyStore({
      upsertEntity(entity, mode) {
        entities.push({ entity, mode });
      },
    });
    await store.put({
      key_id: "abc",
      label: "x",
      created_at: "2026-08-25T00:00:00.000000+00:00",
      revoked_at: null,
      last_used_at: null,
      quota_audio_seconds: null,
      consumed_audio_seconds: 0,
      expires_at: null,
      scopes: "",
      project_id: null,
      salt: "00",
      digest: "11",
    });
    await store.revoke("abc", "2026-08-26T00:00:00.000000+00:00");
    expect(entities).toEqual([
      {
        entity: {
          PartitionKey: "apikey",
          RowKey: "abc",
          key_id: "abc",
          label: "x",
          created_at: "2026-08-25T00:00:00.000000+00:00",
          revoked_at: null,
          last_used_at: null,
          quota_audio_seconds: null,
          consumed_audio_seconds: 0,
          expires_at: null,
          scopes: "",
          project_id: null,
          salt: "00",
          digest: "11",
        },
        mode: "Replace",
      },
      {
        entity: {
          PartitionKey: "apikey",
          RowKey: "abc",
          revoked_at: "2026-08-26T00:00:00.000000+00:00",
        },
        mode: "Merge",
      },
    ]);
  });
});
