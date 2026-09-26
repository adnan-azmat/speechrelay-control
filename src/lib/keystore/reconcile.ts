import { getDb } from "@/db/client";
import { keyProjections } from "@/db/schema";
import type { ClassifiedFailure } from "@/lib/errors";
import {
  scanKeyInventory,
  type InventoryBounds,
  type InventoryEntry,
  type InventoryStop,
  type InventoryTableClient,
} from "./inventory";

/**
 * The database's side of the key-store comparison (#218): keys the database
 * treats as live that the store has no credential for, and keys the database
 * has revoked that the store still accepts.
 *
 * Read-only, and it repairs nothing. Absence can only be claimed from a scan
 * of the whole table, so this runs the scan itself from the first row and
 * answers "unknown" for anything short of complete coverage; a partial scan
 * never makes a key "missing".
 *
 * The database is read before the scan starts. A key committed while the scan
 * runs is then simply not asked about, instead of being reported missing
 * because the scan passed its row before it was written. That relies on every
 * writer changing the store before the state read here, which `key_projections`
 * guarantees (#217): a key becomes `active` only after its create, and
 * `revoked` only after its store revocation. A `prepared` or `revoke_pending`
 * key is in flight, so it is counted, never claimed.
 *
 * Only a key id and its surface leave this module; the store's own claims
 * (project, label, verifier material) are never compared or returned.
 */

export type StoreState = "absent" | "partial_tombstone" | "malformed";

export type MissingKey = {
  keyId: string;
  surface: "api" | "playground";
  store: StoreState;
};

/** Revoked in `api_keys`, still an unrevoked credential in the store. */
export type RevocationDrift = {
  keyId: string;
  surface: "api" | "playground";
  expired: boolean;
};

export type DatabaseKeyCheck =
  | {
      coverage: "complete";
      missing: MissingKey[];
      drift: RevocationDrift[];
      inFlight: number;
    }
  | {
      coverage: "partial";
      missing: "unknown";
      drift: "unknown";
      inFlight: number;
      stopped: InventoryStop;
      error?: ClassifiedFailure;
    };

export async function checkDatabaseKeys(
  client: InventoryTableClient,
  options: {
    bounds?: Partial<InventoryBounds>;
    signal?: AbortSignal;
    now?: Date;
  } = {},
): Promise<DatabaseKeyCheck> {
  const now = options.now ?? new Date();
  const keys = await getDb()
    .select({
      keyId: keyProjections.keyId,
      surface: keyProjections.surface,
      state: keyProjections.state,
    })
    .from(keyProjections);
  const inFlight = keys.filter(
    (key) => key.state === "prepared" || key.state === "revoke_pending",
  ).length;

  const scan = await scanKeyInventory(client, {
    bounds: options.bounds,
    signal: options.signal,
    now,
  });
  if (scan.coverage !== "complete") {
    return {
      coverage: "partial",
      missing: "unknown",
      drift: "unknown",
      inFlight,
      stopped: scan.stopped,
      ...(scan.error ? { error: scan.error } : {}),
    };
  }

  const stored = new Map<string, InventoryEntry>();
  for (const entry of scan.entries)
    if (entry.keyId) stored.set(entry.keyId, entry);
  const storeState = (keyId: string): StoreState | null => {
    const entry = stored.get(keyId);
    if (!entry) return "absent";
    return entry.shape === "credential" ? null : entry.shape;
  };

  const missing: MissingKey[] = [];
  const drift: RevocationDrift[] = [];
  for (const key of keys) {
    const surface = key.surface as MissingKey["surface"];
    if (key.state === "revoked") {
      const entry = stored.get(key.keyId);
      if (entry?.shape === "credential" && !entry.revoked)
        drift.push({ keyId: key.keyId, surface, expired: entry.expired });
    } else if (key.state === "active") {
      const store = storeState(key.keyId);
      if (store) missing.push({ keyId: key.keyId, surface, store });
    }
  }
  return { coverage: "complete", missing, drift, inFlight };
}
