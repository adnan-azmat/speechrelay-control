import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { guarded, type KeyRecord, type KeyStore } from "./record";

/**
 * Single-process, dev and test only. This mutex does not coordinate across
 * processes like the worker's flock; production uses the Table backend.
 */
export class FileKeyStore implements KeyStore {
  private mutations: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async put(record: KeyRecord): Promise<void> {
    await this.mutate("put", async () => {
      const records = await this.read();
      const found = records.findIndex((item) => item.key_id === record.key_id);
      if (found >= 0) records[found] = record;
      else records.push(record);
      await this.write(records);
    });
  }

  async createOnce(record: KeyRecord): Promise<boolean> {
    return this.mutate("create", async () => {
      const records = await this.read();
      if (records.some((item) => item.key_id === record.key_id)) return false;
      records.push(record);
      await this.write(records);
      return true;
    });
  }

  // Revoking an absent key leaves a revocation-only entry, as Azure Table's
  // Merge does, so a later createOnce of that key writes nothing (#217).
  async revoke(keyId: string, revokedAt: string): Promise<void> {
    await this.mutate("revoke", async () => {
      const records = await this.read();
      const record = records.find((item) => item.key_id === keyId);
      if (record?.revoked_at) return;
      if (record) record.revoked_at = revokedAt;
      else records.push({ key_id: keyId, revoked_at: revokedAt } as KeyRecord);
      await this.write(records);
    });
  }

  // A JSON parse error quotes the text it failed on, which is the records.
  async list(): Promise<KeyRecord[]> {
    return guarded("list", () => this.read());
  }

  private async mutate<T>(
    name: "put" | "create" | "revoke",
    operation: () => Promise<T>,
  ): Promise<T> {
    const next = this.mutations.then(operation, operation);
    this.mutations = next.then(
      () => undefined,
      () => undefined,
    );
    return guarded(name, () => next);
  }

  private async read(): Promise<KeyRecord[]> {
    const { readFile } = await import("node:fs/promises");
    let records: KeyRecord[] = [];
    try {
      const parsed = JSON.parse(
        await readFile(this.path, "utf8"),
      ) as KeyRecord[];
      // Match the worker's decode/rewrite behavior: file projections drop fields
      // they do not own, unlike Azure Table MERGE in the production backend.
      records = parsed.map((record) =>
        // A revocation-only entry stays exactly that; filling in defaults
        // would make it look like a half-written credential.
        record.salt === undefined
          ? ({
              key_id: record.key_id,
              revoked_at: record.revoked_at,
            } as KeyRecord)
          : {
              key_id: record.key_id,
              label: record.label,
              created_at: record.created_at,
              revoked_at: record.revoked_at,
              last_used_at: record.last_used_at,
              // `??` rather than a plain copy: a record written before these fields
              // existed has them undefined, and the worker's own decode defaults the
              // same way (null quota = unlimited, zero consumed). Omitting them here
              // would drop a customer's accrued consumption on every read-then-write.
              quota_audio_seconds: record.quota_audio_seconds ?? null,
              consumed_audio_seconds: record.consumed_audio_seconds ?? 0,
              expires_at: record.expires_at ?? null,
              scopes: record.scopes ?? "",
              project_id: record.project_id ?? null,
              salt: record.salt,
              digest: record.digest,
            },
      );
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return records;
  }
  private async write(records: KeyRecord[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temp = join(
      dirname(this.path),
      `.keystore-${randomBytes(8).toString("hex")}`,
    );
    await writeFile(temp, JSON.stringify(records), { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, this.path);
    await chmod(this.path, 0o600);
  }
}
