import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import {
  accountDeletions,
  accounts,
  apiKeys,
  contentDeletions,
  contentScanProgress,
  keyProjections,
  memberships,
  organizations,
  playgroundGrants,
  playgroundSettings,
  projects,
  storedSessions,
  users,
} from "@/db/schema";
import {
  contentBlobClientFromEnv,
  type ContentBlobClient,
} from "@/lib/content-blob";
import { classifyFailure } from "@/lib/errors";
import {
  adoptUnprojected,
  completeRevocations,
  requestRevocation,
} from "@/lib/key-projections";
import { reconcileLedger } from "@/lib/playground-ledger";
import {
  LATE_UPLOAD_GRACE_MS,
  retryContentDeletionsForOwners,
} from "@/lib/content-deletion";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type QueryDb = Db | Tx;

export const ACCOUNT_DELETION_CONFIRMATION = "DELETE";
export const ACCOUNT_DELETION_REDIRECT = "/signin?deleted=1";

export type AccountDeletionResult =
  | { status: "deleted"; redirectTo: string }
  | { status: "pending" }
  | { status: "blocked"; reason: "organization_members" };

type AccountRef = { provider: string; providerAccountId: string };

type DeletionScope = {
  accountRefs: AccountRef[];
  ownedOrganizationIds: string[];
  ownedProjectIds: string[];
  playgroundKeyIds: string[];
  apiKeyIds: string[];
  apiKeyRows: { keyId: string; revokedAt: Date | null }[];
  owners: string[];
  blocked: boolean;
};

/**
 * Begins or resumes account deletion. The marker is written before the key
 * store calls so a retry cannot issue a new credential while an earlier
 * revocation was interrupted. The same transaction moves every key of the
 * account to revoke_pending, so a token request that committed before the
 * marker can no longer activate its key (#217).
 */
export async function requestAccountDeletion(
  userId: string,
  client: ContentBlobClient | null = contentBlobClientFromEnv(),
  now = new Date(),
): Promise<AccountDeletionResult> {
  const db = getDb();
  let scope = await loadDeletionScope(db, userId);
  if (!scope)
    return { status: "deleted", redirectTo: ACCOUNT_DELETION_REDIRECT };
  if (scope.blocked)
    return { status: "blocked", reason: "organization_members" };

  const known = scope;
  await db.transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    await tx
      .insert(accountDeletions)
      .values({ userId, requestedAt: now })
      .onConflictDoNothing();
    await requestRevocation(tx, accountKeys(userId, known), now);
  });

  // The marker prevents a concurrent playground issuance. Re-read the scope
  // after it is present so every key that existed before the marker is covered.
  scope = (await loadDeletionScope(db, userId)) ?? scope;
  if (scope.blocked)
    return { status: "blocked", reason: "organization_members" };

  try {
    const { failed } = await revokeAccountKeys(userId, scope, now);
    if (failed > 0) {
      console.error("account_delete.revoke_failed", { failed });
      return { status: "pending" };
    }
  } catch (cause) {
    console.error("account_delete.revoke_failed", classifyFailure(cause));
    return { status: "pending" };
  }

  await prepareContentDeletion(db, userId, scope, now);
  if (client) {
    await retryContentDeletionsForOwners(scope.owners, client, now);
  }
  return finalizeAccountDeletion(userId, now);
}

/**
 * Completes pending requests after the retention sweep has retried blobs,
 * oldest first, and starts none once `expired` says the caller's time is up.
 */
export async function finalizePendingAccountDeletions(
  now = new Date(),
  limit = 20,
  expired: () => boolean = () => false,
) {
  const rows = await getDb()
    .select({ userId: accountDeletions.userId })
    .from(accountDeletions)
    .orderBy(asc(accountDeletions.requestedAt), asc(accountDeletions.userId))
    .limit(limit);
  let finalized = 0;
  let pending = 0;
  let blocked = 0;
  for (const row of rows) {
    if (expired()) break;
    const result = await finalizeAccountDeletion(row.userId, now);
    if (result.status === "deleted") finalized += 1;
    else if (result.status === "blocked") blocked += 1;
    else pending += 1;
  }
  return { finalized, pending, blocked };
}

/** The keys an account's deletion revokes: its own, its grants' and its projects'. */
function accountKeys(userId: string, scope: DeletionScope) {
  return or(
    eq(keyProjections.ownerUserId, userId),
    scope.apiKeyIds.length > 0
      ? inArray(keyProjections.keyId, scope.apiKeyIds)
      : sql`false`,
    scope.ownedProjectIds.length > 0
      ? inArray(keyProjections.projectId, scope.ownedProjectIds)
      : sql`false`,
  );
}

async function revokeAccountKeys(
  userId: string,
  scope: DeletionScope,
  now: Date,
) {
  const db = getDb();
  // A key issued by code older than the fence may have no projection yet.
  await adoptUnprojected(db, scope.apiKeyIds);
  await requestRevocation(db, accountKeys(userId, scope), now);
  const pending = await db
    .select({ keyId: keyProjections.keyId })
    .from(keyProjections)
    .where(
      and(
        accountKeys(userId, scope),
        eq(keyProjections.state, "revoke_pending"),
      ),
    );
  return completeRevocations(
    pending.map((row) => row.keyId),
    now,
  );
}

async function prepareContentDeletion(
  db: Db,
  userId: string,
  scope: DeletionScope,
  now: Date,
) {
  await db.transaction(async (tx) => {
    await tx
      .insert(accountDeletions)
      .values({ userId, requestedAt: now })
      .onConflictDoNothing();

    if (scope.owners.length > 0) {
      await tx
        .insert(contentDeletions)
        .values(
          scope.owners.map((owner) => ({
            owner,
            sessionId: "",
            requestedAt: now,
            // Existing sessions can still finish uploading after their key is
            // revoked, so keep the same grace period as session erasure.
            settleAfter: new Date(now.valueOf() + LATE_UPLOAD_GRACE_MS),
          })),
        )
        .onConflictDoNothing();
    }

    await tx
      .update(storedSessions)
      .set({
        deletedAt: sql`coalesce(${storedSessions.deletedAt}, ${now})`,
        transcriptJsonl: null,
        audioBlobPath: null,
      })
      .where(playgroundSessionPredicate(scope.accountRefs));

    if (scope.ownedProjectIds.length > 0) {
      await tx
        .update(storedSessions)
        .set({
          deletedAt: sql`coalesce(${storedSessions.deletedAt}, ${now})`,
          transcriptJsonl: null,
          audioBlobPath: null,
        })
        .where(inArray(storedSessions.projectId, scope.ownedProjectIds));
    }
  });
}

async function finalizeAccountDeletion(
  userId: string,
  now: Date,
): Promise<AccountDeletionResult> {
  const db = getDb();
  const marker = await db
    .select({ userId: accountDeletions.userId })
    .from(accountDeletions)
    .where(eq(accountDeletions.userId, userId))
    .limit(1);
  if (!marker[0]) return { status: "pending" };
  const scope = await loadDeletionScope(db, userId);
  if (!scope)
    return { status: "deleted", redirectTo: ACCOUNT_DELETION_REDIRECT };
  if (scope.blocked)
    return { status: "blocked", reason: "organization_members" };

  const unrevoked = scope.apiKeyRows.some((row) => row.revokedAt === null);
  if (unrevoked) return { status: "pending" };
  // Deletion finishes only once no key of the account can still be published
  // or is waiting for its store revocation.
  const unsettled = await db
    .select({ keyId: keyProjections.keyId })
    .from(keyProjections)
    .where(
      and(
        accountKeys(userId, scope),
        inArray(keyProjections.state, ["prepared", "active", "revoke_pending"]),
      ),
    )
    .limit(1);
  if (unsettled[0]) return { status: "pending" };

  const intents =
    scope.owners.length === 0
      ? []
      : await db
          .select({
            owner: contentDeletions.owner,
            completedAt: contentDeletions.completedAt,
          })
          .from(contentDeletions)
          .where(
            and(
              inArray(contentDeletions.owner, scope.owners),
              eq(contentDeletions.sessionId, ""),
            ),
          );
  const completeOwners = new Set(
    intents
      .filter((intent) => intent.completedAt !== null)
      .map((intent) => intent.owner),
  );
  // A request whose store revocation failed returned before recording its
  // content deletion; with every key now revoked, record it here so the
  // deletion goes on without the member asking again (#217).
  const recorded = new Set(intents.map((intent) => intent.owner));
  if (scope.owners.some((owner) => !recorded.has(owner))) {
    await prepareContentDeletion(db, userId, scope, now);
    return { status: "pending" };
  }
  if (completeOwners.size !== scope.owners.length) return { status: "pending" };

  try {
    await db.transaction(async (tx) => {
      await removeAccount(tx, userId, scope, now);
    });
  } catch (cause) {
    // Most likely the key store could not be read for the final consumption.
    // Deleting the grants without it would lose that usage from the lifetime
    // allowance, so the deletion waits for the next run instead (#283).
    console.error("account_delete.finalize_failed", classifyFailure(cause));
    return { status: "pending" };
  }
  return { status: "deleted", redirectTo: ACCOUNT_DELETION_REDIRECT };
}

async function removeAccount(
  tx: Tx,
  userId: string,
  scope: DeletionScope,
  now: Date,
) {
  // The user row first, then the ledger: the order the token route takes them.
  await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  // The grants go below, and the ledger row is all that keeps their usage
  // counted against the lifetime allowance afterwards. Settle them against
  // the key store under the ledger lock first, so consumption the worker
  // wrote since the last issuance is not lost with them (#283). Only
  // identities with grants: reconciling creates a ledger row, and an account
  // that never used the playground has no usage to keep.
  const granted = await tx
    .selectDistinct({
      provider: playgroundGrants.provider,
      providerAccountId: playgroundGrants.providerAccountId,
    })
    .from(playgroundGrants)
    .where(playgroundGrantPredicate(scope.accountRefs));
  for (const account of granted) {
    await reconcileLedger(tx, account, now);
  }

  await tx
    .delete(playgroundGrants)
    .where(playgroundGrantPredicate(scope.accountRefs));
  await tx
    .delete(playgroundSettings)
    .where(playgroundSettingPredicate(scope.accountRefs));

  if (scope.playgroundKeyIds.length > 0) {
    await tx
      .delete(apiKeys)
      .where(inArray(apiKeys.keyId, scope.playgroundKeyIds));
  }

  await tx
    .update(apiKeys)
    .set({ createdByUserId: null })
    .where(eq(apiKeys.createdByUserId, userId));

  // The revoked rows stay as bare key ids, so a delayed old write of one of
  // these keys still finds its revocation; only the owner link goes.
  await tx
    .update(keyProjections)
    .set({ ownerUserId: null, projectId: null, updatedAt: now })
    .where(accountKeys(userId, scope));

  if (scope.ownedOrganizationIds.length > 0) {
    await tx
      .delete(organizations)
      .where(inArray(organizations.id, scope.ownedOrganizationIds));
  }

  // Scan checkpoints for the removed owners go with them (#215), after the
  // owner rows so locks are taken in the order history uses: owner, then
  // progress. Tombstones and deletion intents stay.
  if (scope.owners.length > 0) {
    await tx
      .delete(contentScanProgress)
      .where(inArray(contentScanProgress.ownerId, scope.owners));
  }

  await tx.delete(users).where(eq(users.id, userId));
}

async function loadDeletionScope(
  db: QueryDb,
  userId: string,
): Promise<DeletionScope | null> {
  const user = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user[0]) return null;

  const accountRefs = await db
    .select({
      provider: accounts.provider,
      providerAccountId: accounts.providerAccountId,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId));

  const owned = await db
    .select({ organizationId: memberships.organizationId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.role, "owner")));
  const ownedOrganizationIds = owned.map((row) => row.organizationId);
  const members =
    ownedOrganizationIds.length === 0
      ? []
      : await db
          .select({
            organizationId: memberships.organizationId,
            userId: memberships.userId,
          })
          .from(memberships)
          .where(inArray(memberships.organizationId, ownedOrganizationIds));
  const blocked = members.some((row) => row.userId !== userId);
  const deletableOrganizationIds = ownedOrganizationIds.filter(
    (organizationId) =>
      !members.some(
        (row) => row.organizationId === organizationId && row.userId !== userId,
      ),
  );
  const ownedProjectIds =
    deletableOrganizationIds.length === 0
      ? []
      : (
          await db
            .select({ id: projects.id })
            .from(projects)
            .where(inArray(projects.organizationId, deletableOrganizationIds))
        ).map((row) => row.id);

  const grantPredicate = playgroundGrantPredicate(accountRefs);
  const playgroundKeyIds =
    accountRefs.length === 0
      ? []
      : (
          await db
            .select({ keyId: playgroundGrants.keyId })
            .from(playgroundGrants)
            .where(grantPredicate)
        ).map((row) => row.keyId);
  const keyPredicate = or(
    eq(apiKeys.createdByUserId, userId),
    playgroundKeyIds.length > 0
      ? inArray(apiKeys.keyId, playgroundKeyIds)
      : sql`false`,
    ownedProjectIds.length > 0
      ? inArray(apiKeys.projectId, ownedProjectIds)
      : sql`false`,
  );
  const apiKeyRows = await db
    .select({ keyId: apiKeys.keyId, revokedAt: apiKeys.revokedAt })
    .from(apiKeys)
    .where(keyPredicate);
  const apiKeyIds = [
    ...new Set([...apiKeyRows.map((row) => row.keyId), ...playgroundKeyIds]),
  ];

  return {
    accountRefs,
    ownedOrganizationIds: deletableOrganizationIds,
    ownedProjectIds,
    playgroundKeyIds,
    apiKeyIds,
    apiKeyRows,
    owners: [...new Set([...playgroundKeyIds, ...ownedProjectIds])],
    blocked,
  };
}

function playgroundGrantPredicate(accountRefs: AccountRef[]) {
  return accountRefs.length === 0
    ? sql`false`
    : or(
        ...accountRefs.map((account) =>
          and(
            eq(playgroundGrants.provider, account.provider),
            eq(playgroundGrants.providerAccountId, account.providerAccountId),
          ),
        ),
      );
}

function playgroundSettingPredicate(accountRefs: AccountRef[]) {
  return accountRefs.length === 0
    ? sql`false`
    : or(
        ...accountRefs.map((account) =>
          and(
            eq(playgroundSettings.provider, account.provider),
            eq(playgroundSettings.providerAccountId, account.providerAccountId),
          ),
        ),
      );
}

function playgroundSessionPredicate(accountRefs: AccountRef[]) {
  return accountRefs.length === 0
    ? sql`false`
    : or(
        ...accountRefs.map((account) =>
          and(
            eq(storedSessions.surface, "playground"),
            eq(storedSessions.provider, account.provider),
            eq(storedSessions.providerAccountId, account.providerAccountId),
          ),
        ),
      );
}
