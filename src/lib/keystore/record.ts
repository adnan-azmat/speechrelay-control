export type KeyRecord = {
  key_id: string;
  label: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  salt: string;
  digest: string;
};

export interface KeyStore {
  put(record: KeyRecord): Promise<void>;
  revoke(keyId: string, revokedAt: string): Promise<void>;
}
export function formatTimestamp(date = new Date()): string {
  const micros = date.getUTCMilliseconds() * 1000;
  return `${date.toISOString().slice(0, 19)}.${String(micros).padStart(6, "0")}+00:00`;
}
