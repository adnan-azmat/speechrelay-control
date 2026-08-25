import type { KeyRecord, KeyStore } from "./record";

type TableClient = {
  upsertEntity(
    entity: Record<string, unknown>,
    mode: "Merge" | "Replace",
  ): unknown;
};

/** UNVERIFIED against real Azure Table Storage, matching the worker's equivalent backend. */
export class TableKeyStore implements KeyStore {
  constructor(private readonly client: TableClient) {}

  async put(record: KeyRecord): Promise<void> {
    await this.client.upsertEntity(
      { PartitionKey: "apikey", RowKey: record.key_id, ...record },
      "Replace",
    );
  }

  async revoke(keyId: string, revokedAt: string): Promise<void> {
    await this.client.upsertEntity(
      { PartitionKey: "apikey", RowKey: keyId, revoked_at: revokedAt },
      "Merge",
    );
  }
}
