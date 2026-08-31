import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { accounts, playgroundGrants, playgroundLedger } from "@/db/schema";
import { getKeyStore } from "@/lib/keystore";

export type LedgerAccount = { provider: string; providerAccountId: string };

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

export async function reconcileLedger(
  db: Db,
  account: LedgerAccount,
): Promise<number> {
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
  let total = 0;
  for (const grant of grants) {
    // Key-store records are CUMULATIVE, never deltas: take the maximum ever
    // observed, never sum observations. A record that has disappeared must
    // never reduce a settled value, so observed falls back to settled.
    const observed =
      byKeyId.get(grant.keyId)?.consumed_audio_seconds ??
      grant.settledAudioSeconds;
    const settled = Math.max(grant.settledAudioSeconds, observed);
    if (settled !== grant.settledAudioSeconds) {
      await db
        .update(playgroundGrants)
        .set({ settledAudioSeconds: settled })
        .where(eq(playgroundGrants.keyId, grant.keyId));
    }
    total += settled;
  }
  await db
    .insert(playgroundLedger)
    .values({
      provider: account.provider,
      providerAccountId: account.providerAccountId,
      consumedAudioSeconds: total,
    })
    .onConflictDoUpdate({
      target: [playgroundLedger.provider, playgroundLedger.providerAccountId],
      set: { consumedAudioSeconds: total, updatedAt: new Date() },
    });
  return total;
}

export function remainingSeconds(
  lifetimeSeconds: number,
  consumed: number,
): number {
  return Math.max(0, lifetimeSeconds - consumed);
}
