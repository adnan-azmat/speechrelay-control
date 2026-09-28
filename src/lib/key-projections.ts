import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { accountDeletions, apiKeys, keyProjections, users } from "@/db/schema";
import { classifyFailure, type ClassifiedFailure } from "@/lib/errors";
import { formatTimestamp, getKeyStore } from "@/lib/keystore";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type QueryDb = Db | Tx;

/**
 * The fence between issuing a key and deleting its owner (#217). Every key id
 * that may reach the worker's store has a `key_projections` row before the
 * store is written, and the row outlives the account. A key is published with
 * `createOnce`, which cannot overwrite a revocation, and becomes `active` only
 * in a later transaction that saw no deletion marker. Every failure resolves
 * to revocation; nothing is ever re-created or reactivated.
 */

/** A token request still `prepared` after this long has ended; routes run for seconds. */
export const ABANDONED_AFTER_MS = 15 * 60 * 1000;
export const REPAIR_LIMIT = 50;
const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 24 * 60 * 60 * 1000;

export async function prepareKey(
  tx: Tx,
  key: {
    keyId: string;
    surface: "api" | "playground";
    ownerUserId: string;
    projectId: string;
  },
) {
  await tx.insert(keyProjections).values({ ...key, state: "prepared" });
}

/**
 * Gives a projection to `api_keys` rows that have none, by the rule of the
 * 0016 backfill: `playground` when a grant has the key id, `active` unless
 * revoked. Such rows come from code that predates the fence; one still
 * running during a rollout must not leave a key the fence cannot see.
 */
export async function adoptUnprojected(db: QueryDb, keyIds?: string[]) {
  if (keyIds?.length === 0) return 0;
  const only = keyIds ? sql`and k.key_id in ${keyIds}` : sql``;
  const result = await db.execute(sql`
    insert into key_projections (key_id, surface, state, owner_user_id, project_id, revoke_stamp, created_at, updated_at)
    select k.key_id,
      case when g.key_id is null then 'api' else 'playground' end,
      case when k.revoked_at is null then 'active' else 'revoked' end,
      k.created_by_user_id,
      k.project_id,
      case when k.revoked_at is null then null
        else to_char(k.revoked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00:00"') end,
      k.created_at,
      now()
    from api_keys k left join playground_grants g on g.key_id = k.key_id
    where not exists (select 1 from key_projections p where p.key_id = k.key_id) ${only}
    on conflict do nothing
    returning key_id`);
  // node-postgres and PGlite both put returned rows in `rows`.
  return (result as unknown as { rows: unknown[] }).rows.length;
}

/**
 * Marks a created key `active` and runs `then` in the same transaction, unless
 * the owner is being deleted or the key has already left `prepared` (a
 * deletion moved it first). Takes the user lock the issuing transaction took.
 */
export async function activateKey(
  keyId: string,
  userId: string,
  then: (tx: Tx) => Promise<void> = async () => {},
): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    const deleting = await tx
      .select({ userId: accountDeletions.userId })
      .from(accountDeletions)
      .where(eq(accountDeletions.userId, userId))
      .limit(1);
    if (deleting[0]) return false;
    const [activated] = await tx
      .update(keyProjections)
      .set({ state: "active", updatedAt: new Date() })
      .where(
        and(
          eq(keyProjections.keyId, keyId),
          eq(keyProjections.state, "prepared"),
        ),
      )
      .returning({ keyId: keyProjections.keyId });
    if (!activated) return false;
    await then(tx);
    return true;
  });
}

/**
 * Moves every matching key that may still be published to `revoke_pending`.
 * The stamp is fixed here, once, so every retry writes the same `revoked_at`.
 */
export async function requestRevocation(
  db: QueryDb,
  where: SQL | undefined,
  now: Date,
): Promise<string[]> {
  const rows = await db
    .update(keyProjections)
    .set({
      state: "revoke_pending",
      revokeStamp: formatTimestamp(now),
      nextAttemptAt: now,
      updatedAt: now,
    })
    .where(and(inArray(keyProjections.state, ["prepared", "active"]), where))
    .returning({ keyId: keyProjections.keyId });
  return rows.map((row) => row.keyId);
}

/**
 * Revokes each listed key that is `revoke_pending` in the store, then records
 * it `revoked` and sets `api_keys.revoked_at`. A failed store call leaves the
 * key pending with a later retry time and the failure's class only.
 */
export async function completeRevocations(
  keyIds: string[],
  now: Date,
  expired: () => boolean = () => false,
): Promise<{
  revoked: number;
  failed: number;
  lastFailure?: ClassifiedFailure;
}> {
  const result: {
    revoked: number;
    failed: number;
    lastFailure?: ClassifiedFailure;
  } = { revoked: 0, failed: 0 };
  if (keyIds.length === 0) return result;
  const db = getDb();
  const found = await db
    .select({
      keyId: keyProjections.keyId,
      revokeStamp: keyProjections.revokeStamp,
      attempts: keyProjections.attempts,
    })
    .from(keyProjections)
    .where(
      and(
        inArray(keyProjections.keyId, keyIds),
        eq(keyProjections.state, "revoke_pending"),
      ),
    );
  if (found.length === 0) return result;
  // In the caller's order: the repair pass lists the longest-due key first,
  // and re-sorting by id let a key that fails on every pass spend the budget
  // ahead of keys waiting behind it, day after day (#218).
  const byId = new Map(found.map((row) => [row.keyId, row]));
  const rows = keyIds.flatMap((keyId) => {
    const row = byId.get(keyId);
    byId.delete(keyId);
    return row ? [row] : [];
  });
  const store = await getKeyStore();
  for (const row of rows) {
    if (expired()) break;
    const pending = and(
      eq(keyProjections.keyId, row.keyId),
      eq(keyProjections.state, "revoke_pending"),
    );
    try {
      // The check constraint guarantees a stamp in this state.
      await store.revoke(row.keyId, row.revokeStamp!);
    } catch (cause) {
      result.failed += 1;
      result.lastFailure = classifyFailure(cause);
      const attempts = row.attempts + 1;
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempts);
      await db
        .update(keyProjections)
        .set({
          attempts,
          nextAttemptAt: new Date(now.getTime() + delay),
          lastErrorClass: result.lastFailure.class,
          updatedAt: now,
        })
        .where(pending);
      continue;
    }
    await db.transaction(async (tx) => {
      await tx
        .update(keyProjections)
        .set({
          state: "revoked",
          nextAttemptAt: null,
          lastErrorClass: null,
          updatedAt: now,
        })
        .where(pending);
      await tx
        .update(apiKeys)
        .set({ revokedAt: now })
        .where(and(eq(apiKeys.keyId, row.keyId), isNull(apiKeys.revokedAt)));
    });
    result.revoked += 1;
  }
  return result;
}

/**
 * Gives up on a key whose request failed after its first transaction: the
 * create may or may not have landed, so the key is revoked, never retried.
 * Best effort; whatever fails here is left for the repair pass.
 */
export async function abandonKey(keyId: string, now = new Date()) {
  try {
    await requestRevocation(getDb(), eq(keyProjections.keyId, keyId), now);
    await completeRevocations([keyId], now);
  } catch (cause) {
    console.error("key_projection.abandon_failed", classifyFailure(cause));
  }
}

/**
 * The daily revoke-only repair (#217): abandoned `prepared` keys become
 * `revoke_pending`, then up to `limit` due pending keys are revoked. It never
 * creates, replaces or reactivates a key. Counts only leave this function.
 */
export async function repairKeyProjections(
  now: Date,
  expired: () => boolean = () => false,
  limit = REPAIR_LIMIT,
) {
  const db = getDb();
  const adopted = await adoptUnprojected(db);
  const abandoned = await requestRevocation(
    db,
    and(
      eq(keyProjections.state, "prepared"),
      lt(
        keyProjections.createdAt,
        new Date(now.getTime() - ABANDONED_AFTER_MS),
      ),
    ),
    now,
  );
  const due = await db
    .select({ keyId: keyProjections.keyId })
    .from(keyProjections)
    .where(
      and(
        eq(keyProjections.state, "revoke_pending"),
        or(
          isNull(keyProjections.nextAttemptAt),
          lte(keyProjections.nextAttemptAt, now),
        ),
      ),
    )
    .orderBy(asc(keyProjections.nextAttemptAt), asc(keyProjections.keyId))
    .limit(limit);
  const revocations = await completeRevocations(
    due.map((row) => row.keyId),
    now,
    expired,
  );
  return { adopted, abandoned: abandoned.length, ...revocations };
}
