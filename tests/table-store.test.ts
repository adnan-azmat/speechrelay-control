import { describe, expect, it } from "vitest";
import { TableKeyStore } from "@/lib/keystore/table-store";

const record = {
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
};

describe("Azure Table encoding", () => {
  it("uses worker entity names", async () => {
    const entities: Array<{ entity: Record<string, unknown>; mode: string }> =
      [];
    const store = new TableKeyStore({
      upsertEntity(entity, mode) {
        entities.push({ entity, mode });
      },
    });

    await store.put(record);
    await store.revoke("abc", "2026-08-26T00:00:00.000000+00:00");

    expect(entities).toEqual([
      {
        entity: { partitionKey: "apikey", rowKey: "abc", ...record },
        mode: "Replace",
      },
      {
        entity: {
          partitionKey: "apikey",
          rowKey: "abc",
          revoked_at: "2026-08-26T00:00:00.000000+00:00",
        },
        mode: "Merge",
      },
    ]);
  });

  it("put sends camelCase keys", async () => {
    let entity: Record<string, unknown> | undefined;
    const store = new TableKeyStore({
      upsertEntity(value) {
        entity = value;
      },
    });
    await store.put(record);

    expect(entity).toMatchObject({
      partitionKey: "apikey",
      rowKey: record.key_id,
    });
    expect(entity).not.toHaveProperty("PartitionKey");
    expect(entity).not.toHaveProperty("RowKey");
  });

  it("revoke sends camelCase keys and uses Merge", async () => {
    const entities: Array<{ entity: Record<string, unknown>; mode: string }> =
      [];
    const store = new TableKeyStore({
      upsertEntity(entity, mode) {
        entities.push({ entity, mode });
      },
    });

    await store.revoke("abc", "2026-08-26T00:00:00.000000+00:00");
    expect(entities).toHaveLength(1);
    const entry = entities[0];
    if (!entry) {
      throw new Error("Expected revoke to upsert an entity");
    }
    expect(entry).toMatchObject({ mode: "Merge" });
    expect(entry.entity).toMatchObject({
      partitionKey: "apikey",
      rowKey: "abc",
      revoked_at: "2026-08-26T00:00:00.000000+00:00",
    });
    expect(entry.entity).not.toHaveProperty("PartitionKey");
    expect(entry.entity).not.toHaveProperty("RowKey");
  });

  it("put uses Replace", async () => {
    let mode: string | undefined;
    const store = new TableKeyStore({
      upsertEntity(_entity, value) {
        mode = value;
      },
    });
    await store.put(record);

    expect(mode).toBe("Replace");
  });

  it("put preserves every KeyRecord field on Replace", async () => {
    let entity: Record<string, unknown> | undefined;
    const store = new TableKeyStore({
      upsertEntity(value) {
        entity = value;
      },
    });
    await store.put(record);

    expect(entity).toEqual({
      partitionKey: "apikey",
      rowKey: record.key_id,
      ...record,
    });
  });

  it("list filters on the PascalCase wire property name", async () => {
    let filter: string | undefined;
    const store = new TableKeyStore({
      upsertEntity() {},
      async *listEntities(options) {
        filter = options?.queryOptions?.filter;
        yield* [] as never[];
      },
    });

    await store.list();
    expect(filter).toContain("PartitionKey eq 'apikey'");
  });
});
