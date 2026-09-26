import { describe, expect, it } from "vitest";
import { KeyStoreError } from "@/lib/errors";
import { TableKeyStore } from "@/lib/keystore/table-store";
import { offlineTableClient, tableError } from "./helpers/table-transport";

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
      createEntity() {},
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
      createEntity() {},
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
      createEntity() {},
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
      createEntity() {},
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
      createEntity() {},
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
      createEntity() {},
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

describe("createOnce over the installed SDK", () => {
  it("inserts rather than upserts, and reports the write", async () => {
    const { client, requests } = offlineTableClient(() => ({ status: 204 }));
    expect(await new TableKeyStore(client).createOnce(record)).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    expect(JSON.parse(String(requests[0]!.body))).toMatchObject({
      PartitionKey: "apikey",
      RowKey: "abc",
      salt: "00",
    });
  });

  it("answers false, not an error, when the row exists", async () => {
    const { client } = offlineTableClient(() => ({
      status: 409,
      body: tableError(
        "EntityAlreadyExists",
        "The specified entity already exists.",
      ),
    }));
    expect(await new TableKeyStore(client).createOnce(record)).toBe(false);
  });

  it("throws a KeyStoreError that carries none of the record", async () => {
    const { client } = offlineTableClient(() => ({
      status: 400,
      body: tableError("InvalidInput", `bad entity ${JSON.stringify(record)}`),
    }));
    const error = await new TableKeyStore(client)
      .createOnce({ ...record, salt: "5a17" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(KeyStoreError);
    expect(error).toMatchObject({
      operation: "create",
      failure: { status: 400 },
    });
    expect(String((error as Error).message)).not.toContain("5a17");
  });
});
