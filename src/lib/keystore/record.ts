import { classifyFailure, KeyStoreError } from "@/lib/errors";

export type KeyRecord = {
  key_id: string;
  label: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  // The worker reads these for quota admission (speechrelay#27). They MUST be
  // present on every record this repo writes: TableKeyStore.put uses "Replace"
  // semantics, so omitting them from a put on an existing key would wipe a
  // customer's accrued consumption and silently reset their billed usage.
  // null quota means unlimited, which is what the worker assumes for a record
  // written before these fields existed.
  quota_audio_seconds: number | null;
  consumed_audio_seconds: number;
  // A null expiry never expires. scopes is a comma-separated string because
  // Azure Table Storage has no list type; an empty string is unrestricted for
  // backward compatibility with every key issued before this field existed.
  expires_at: string | null;
  scopes: string;
  // null means unattributed, which is what the worker assumes for a record
  // written before this field existed.
  project_id: string | null;
  salt: string;
  digest: string;
};

export interface KeyStore {
  put(record: KeyRecord): Promise<void>;
  /**
   * Writes the record only if no row has its key id, and says whether it did
   * (#217). `false` means nothing was written: a revocation got there first,
   * so the key must be treated as unpublished and revoked, never retried.
   */
  createOnce(record: KeyRecord): Promise<boolean>;
  revoke(keyId: string, revokedAt: string): Promise<void>;
  list(): Promise<KeyRecord[]>;
}

/** Runs one store operation, replacing any failure with a KeyStoreError. */
export async function guarded<T>(
  operation: KeyStoreError["operation"],
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new KeyStoreError(operation, classifyFailure(error));
  }
}

export function formatTimestamp(date = new Date()): string {
  const micros = date.getUTCMilliseconds() * 1000;
  return `${date.toISOString().slice(0, 19)}.${String(micros).padStart(6, "0")}+00:00`;
}
