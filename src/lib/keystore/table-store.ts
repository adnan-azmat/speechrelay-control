import { guarded, type KeyRecord, type KeyStore } from "./record";

type TableClient = {
  createEntity(entity: Record<string, unknown>): unknown;
  upsertEntity(
    entity: Record<string, unknown>,
    mode: "Merge" | "Replace",
  ): unknown;
  listEntities?<T extends Record<string, unknown>>(options?: {
    queryOptions?: { filter?: string };
  }): AsyncIterable<T>;
};

/**
 * Verified against real Azure Table Storage on 2026-08-31: the JS SDK accepts
 * camelCase entity keys and serialises them to PascalCase wire names. OData
 * filters deliberately use those PascalCase wire names.
 */
export class TableKeyStore implements KeyStore {
  constructor(private readonly client: TableClient) {}

  async put(record: KeyRecord): Promise<void> {
    await guarded("put", async () => {
      await this.client.upsertEntity(
        { partitionKey: "apikey", rowKey: record.key_id, ...record },
        "Replace",
      );
    });
  }

  // An insert, which the service refuses with 409 when the row exists. A
  // revocation-only row counts, so a create that lands after a revoke of the
  // same key publishes nothing.
  async createOnce(record: KeyRecord): Promise<boolean> {
    return guarded("create", async () => {
      try {
        await this.client.createEntity({
          partitionKey: "apikey",
          rowKey: record.key_id,
          ...record,
        });
        return true;
      } catch (error) {
        if ((error as { statusCode?: unknown }).statusCode === 409)
          return false;
        throw error;
      }
    });
  }

  async revoke(keyId: string, revokedAt: string): Promise<void> {
    await guarded("revoke", async () => {
      await this.client.upsertEntity(
        { partitionKey: "apikey", rowKey: keyId, revoked_at: revokedAt },
        "Merge",
      );
    });
  }

  async list(): Promise<KeyRecord[]> {
    if (!this.client.listEntities) {
      throw new Error("Table client does not support listing key records");
    }
    const listEntities = this.client.listEntities.bind(this.client);
    return guarded("list", async () => {
      const records: KeyRecord[] = [];
      // OData filters refer to Azure Table Storage's PascalCase wire property names.
      for await (const entity of listEntities<KeyRecord>({
        queryOptions: { filter: "PartitionKey eq 'apikey'" },
      })) {
        records.push({
          key_id: entity.key_id,
          label: entity.label,
          created_at: entity.created_at,
          revoked_at: entity.revoked_at,
          last_used_at: entity.last_used_at,
          quota_audio_seconds: entity.quota_audio_seconds ?? null,
          consumed_audio_seconds: entity.consumed_audio_seconds ?? 0,
          expires_at: entity.expires_at ?? null,
          scopes: entity.scopes ?? "",
          project_id: entity.project_id ?? null,
          salt: entity.salt,
          digest: entity.digest,
        });
      }
      return records;
    });
  }
}
