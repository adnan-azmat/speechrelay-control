import { and, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys, playgroundGrants } from "@/db/schema";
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
 * writer changing the store before the state read here: an API key's
 * `api_keys` row commits after its put, a grant becomes `active` after its
 * put, and a key is revoked in the store before `revoked_at` is set. A
 * playground key's `api_keys` row commits before its put, so the grant decides
 * for it; a `pending` grant may be mid-publication, so it is counted, never
 * claimed.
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
      pendingGrants: number;
    }
  | {
      coverage: "partial";
      missing: "unknown";
      drift: "unknown";
      pendingGrants: number;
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
  const db = getDb();
  const [keys, grants] = await Promise.all([
    // A playground token has an `api_keys` row too, committed before its put,
    // so only the grant says whether that key should be in the store yet.
    db
      .select({
        keyId: apiKeys.keyId,
        revokedAt: apiKeys.revokedAt,
        grant: playgroundGrants.keyId,
      })
      .from(apiKeys)
      .leftJoin(playgroundGrants, eq(playgroundGrants.keyId, apiKeys.keyId)),
    // A NULL expires_at fails the comparison, so it counts as past, as it
    // does for the allowance.
    db
      .select({ keyId: playgroundGrants.keyId, state: playgroundGrants.state })
      .from(playgroundGrants)
      .where(
        and(
          gt(playgroundGrants.expiresAt, now),
          inArray(playgroundGrants.state, ["active", "pending"]),
        ),
      ),
  ]);
  const pendingGrants = grants.filter((g) => g.state === "pending").length;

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
      pendingGrants,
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
    const surface = key.grant === null ? "api" : "playground";
    if (key.revokedAt !== null) {
      const entry = stored.get(key.keyId);
      if (entry?.shape === "credential" && !entry.revoked)
        drift.push({ keyId: key.keyId, surface, expired: entry.expired });
      continue;
    }
    const store = surface === "api" ? storeState(key.keyId) : null;
    if (store) missing.push({ keyId: key.keyId, surface, store });
  }
  for (const grant of grants) {
    if (grant.state !== "active") continue;
    const store = storeState(grant.keyId);
    if (store)
      missing.push({ keyId: grant.keyId, surface: "playground", store });
  }
  return { coverage: "complete", missing, drift, pendingGrants };
}
