import { inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys, playgroundGrants } from "@/db/schema";
import type { InventoryEntry, InventoryResult } from "./inventory";

/**
 * Who, if anyone, the database says a key record belongs to (#218).
 *
 * Read-only: two lookups by key id, nothing written. Only a key row in
 * `api_keys` or `playground_grants` makes a record known. A `project_id` in
 * the store record is the record's own claim, and the store is the side a
 * failed or delayed write can leave behind, so it only separates a
 * project-only orphan from a record nobody claims. Neither proves who owns the
 * key, and this never guesses one.
 *
 * It answers only for the entries it is given. Whether a database key is
 * missing from the store is a different question, and one partial scan cannot
 * answer it, so this does not ask it; `coverage` is passed through so a count
 * from a partial scan is read as a lower bound.
 */

export type Attribution =
  | "known_api"
  | "known_playground"
  | "project_orphan"
  | "unmanaged";

export type AttributedInventory = {
  coverage: InventoryResult["coverage"];
  entries: (InventoryEntry & { attribution: Attribution })[];
  counts: Record<Attribution, number>;
};

export async function attributeInventory(
  inventory: Pick<InventoryResult, "entries" | "coverage">,
): Promise<AttributedInventory> {
  const ids = [
    ...new Set(
      inventory.entries.flatMap((entry) => (entry.keyId ? [entry.keyId] : [])),
    ),
  ];
  const db = getDb();
  // The scan bounds entries at 5000, well inside Postgres's parameter limit.
  const [api, playground] =
    ids.length === 0
      ? [[], []]
      : await Promise.all([
          db
            .select({ keyId: apiKeys.keyId })
            .from(apiKeys)
            .where(inArray(apiKeys.keyId, ids)),
          db
            .select({ keyId: playgroundGrants.keyId })
            .from(playgroundGrants)
            .where(inArray(playgroundGrants.keyId, ids)),
        ]);
  const apiIds = new Set(api.map((row) => row.keyId));
  const playgroundIds = new Set(playground.map((row) => row.keyId));

  const counts: Record<Attribution, number> = {
    known_api: 0,
    known_playground: 0,
    project_orphan: 0,
    unmanaged: 0,
  };
  const entries = inventory.entries.map((entry) => {
    let attribution: Attribution;
    // A playground token has an `api_keys` row as well, so the grant decides.
    if (entry.keyId && playgroundIds.has(entry.keyId))
      attribution = "known_playground";
    else if (entry.keyId && apiIds.has(entry.keyId)) attribution = "known_api";
    else if (entry.attributed) attribution = "project_orphan";
    else attribution = "unmanaged";
    counts[attribution] += 1;
    return { ...entry, attribution };
  });
  return { coverage: inventory.coverage, entries, counts };
}
