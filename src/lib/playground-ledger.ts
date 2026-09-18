import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { accounts, playgroundGrants, playgroundLedger } from "@/db/schema";
import { getKeyStore } from "@/lib/keystore";

export type LedgerAccount = { provider: string; providerAccountId: string };

export type LedgerTotals = {
  /** Audio a key record has actually been observed to consume. Monotonic. */
  settled: number;
  /** Unredeemed remainder of grants that are still usable. */
  reserved: number;
  /** settled + reserved — what availability must be computed against. */
  charged: number;
};

// PgTransaction extends PgDatabase, so the same functions run inside
// db.transaction as well as against the plain client.
export async function resolvePlaygroundAccount(
  db: Db,
  userId: string,
): Promise<LedgerAccount | null> {
  // A user may have more than one linked OAuth account; order by provider then
  // providerAccountId and take the first so the same human always maps to one
  // ledger row, deterministically.
  const rows = await db
    .select({
      provider: accounts.provider,
      providerAccountId: accounts.providerAccountId,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId))
    .orderBy(asc(accounts.provider), asc(accounts.providerAccountId))
    .limit(1);
  return rows[0] ?? null;
}

type Grant = typeof playgroundGrants.$inferSelect;
type Observed = { consumed_audio_seconds: number } | undefined;

/**
 * What one grant has settled and what it still reserves. This is the whole
 * arithmetic of the playground allowance, and it lives here alone so that the
 * figure a user is shown (`ledgerTotals`) is the figure issuance enforces
 * (`reconcileLedger`) — two implementations would be free to drift, and a
 * balance that disagrees with the gate is worse than no balance at all.
 */
function settleGrant(grant: Grant, observedRecord: Observed, now: Date) {
  // Key-store records are CUMULATIVE, never deltas: take the maximum ever
  // observed, never sum observations. A record that has disappeared must
  // never reduce a settled value, so observed falls back to settled.
  const observed =
    observedRecord?.consumed_audio_seconds ?? grant.settledAudioSeconds;
  const settled = Math.max(grant.settledAudioSeconds, observed);
  const outstanding =
    grant.state !== "settled" &&
    grant.state !== "released" &&
    grant.expiresAt !== null &&
    grant.expiresAt > now;
  // A grant that ends with no audio (the fleet refused or never ran the
  // session) is released and does not count toward the daily limit (#154).
  // A worker session can outlive its token and write usage up to one
  // write-back interval later, so the state is re-derived on every pass: a
  // released grant that later shows audio becomes settled and counts again.
  const state = outstanding
    ? grant.state
    : settled > 0
      ? "settled"
      : "released";
  const reserved = outstanding
    ? Math.max(0, (grant.quotaAudioSeconds ?? 0) - settled)
    : 0;
  return { settled, reserved, state };
}

async function loadGrants(db: Db, account: LedgerAccount) {
  const grants = await db
    .select()
    .from(playgroundGrants)
    .where(
      and(
        eq(playgroundGrants.provider, account.provider),
        eq(playgroundGrants.providerAccountId, account.providerAccountId),
      ),
    );
  // An O(n) scan over every key record, accepted at playground scale. The
  // place to optimise later is a keyed lookup — NOT by widening the vendored
  // KeyStore interface, which is the cross-repo seam with dicon_serve.
  const records = await (await getKeyStore()).list();
  const byKeyId = new Map(records.map((record) => [record.key_id, record]));
  return { grants, byKeyId };
}

/**
 * The same totals `reconcileLedger` computes, without its row lock and without
 * writing anything. This exists so a page can show a visitor how much of their
 * allowance is left (#197) without taking the lock that serialises issuance,
 * which every playground page load would then contend for.
 *
 * It persists nothing, so a grant whose state has moved on is reflected in the
 * number returned but not yet in the row; the next issuance settles that.
 */
export async function ledgerTotals(
  db: Db,
  account: LedgerAccount,
  now: Date,
): Promise<LedgerTotals> {
  const { grants, byKeyId } = await loadGrants(db, account);
  let settled = 0;
  let reserved = 0;
  for (const grant of grants) {
    const totals = settleGrant(grant, byKeyId.get(grant.keyId), now);
    settled += totals.settled;
    reserved += totals.reserved;
  }
  return { settled, reserved, charged: settled + reserved };
}

export async function reconcileLedger(
  db: Db,
  account: LedgerAccount,
  now: Date,
): Promise<LedgerTotals> {
  // This row lock is the per-identity serialization point for issuance.
  await db
    .insert(playgroundLedger)
    .values({
      provider: account.provider,
      providerAccountId: account.providerAccountId,
      consumedAudioSeconds: 0,
    })
    .onConflictDoNothing();
  await db
    .select()
    .from(playgroundLedger)
    .where(
      and(
        eq(playgroundLedger.provider, account.provider),
        eq(playgroundLedger.providerAccountId, account.providerAccountId),
      ),
    )
    .for("update");
  const { grants, byKeyId } = await loadGrants(db, account);
  let settledTotal = 0;
  let reserved = 0;
  for (const grant of grants) {
    const totals = settleGrant(grant, byKeyId.get(grant.keyId), now);
    reserved += totals.reserved;
    if (
      totals.settled !== grant.settledAudioSeconds ||
      totals.state !== grant.state
    ) {
      await db
        .update(playgroundGrants)
        .set({ settledAudioSeconds: totals.settled, state: totals.state })
        .where(eq(playgroundGrants.keyId, grant.keyId));
    }
    settledTotal += totals.settled;
  }
  await db
    .insert(playgroundLedger)
    .values({
      provider: account.provider,
      providerAccountId: account.providerAccountId,
      consumedAudioSeconds: settledTotal,
    })
    .onConflictDoUpdate({
      target: [playgroundLedger.provider, playgroundLedger.providerAccountId],
      set: {
        consumedAudioSeconds: sql`greatest(${playgroundLedger.consumedAudioSeconds}, ${settledTotal})`,
        updatedAt: new Date(),
      },
    });
  return { settled: settledTotal, reserved, charged: settledTotal + reserved };
}

export function remainingSeconds(
  lifetimeSeconds: number,
  consumed: number,
): number {
  return Math.max(0, lifetimeSeconds - consumed);
}
