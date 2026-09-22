import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  contentDeletions,
  memberships,
  playgroundGrants,
  projects,
  storedSessions,
} from "@/db/schema";
import {
  CONTENT_TIERS,
  contentBlobClientFromEnv,
  contentPrefix,
  quoteSegment,
  type ContentBlobClient,
  type ContentBlobPageClient,
} from "@/lib/content-blob";
import { ScanBudget } from "@/lib/content-scan";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// The worker ships every 5 minutes and keeps a session in its spool until an
// upload succeeds, so content can land after deletion was requested. A day
// covers the ship cadence and a longer storage outage.
export const LATE_UPLOAD_GRACE_MS = 24 * 60 * 60 * 1000;
const MAX_INTENTS_PER_PASS = 20;

export type ErasureStatus = { status: "pending" | "complete" };

/** Records a durable deletion intent; call inside the hiding transaction. */
export async function recordOwnerDeletion(
  tx: Pick<Tx, "insert">,
  owner: string,
  sessionId: string,
  now: Date,
): Promise<number> {
  const inserted = await tx
    .insert(contentDeletions)
    .values({
      owner,
      sessionId,
      requestedAt: now,
      settleAfter: new Date(now.valueOf() + LATE_UPLOAD_GRACE_MS),
    })
    .onConflictDoNothing()
    .returning({ owner: contentDeletions.owner });
  return inserted.length;
}

/** Records deletion of one session's blobs; call inside the tombstone transaction. */
export async function recordSessionDeletion(
  tx: Pick<Tx, "insert">,
  row: {
    sessionId: string;
    surface: string;
    keyId: string;
    projectId: string | null;
  },
  now: Date,
): Promise<number> {
  return recordOwnerDeletion(
    tx,
    row.surface === "playground" ? row.keyId : (row.projectId ?? row.keyId),
    row.sessionId,
    now,
  );
}

/**
 * Erases the caller's playground content: every grant key prefix, including
 * sessions never synced. API project content belongs to the organization and
 * is not touched (owner decision, 2026-09-15). Grants stay: they carry the
 * free-allowance accounting and are the ownership record for late uploads.
 */
export async function requestPlaygroundErasure(
  userId: string,
  client: DeletionClient | null = contentBlobClientFromEnv(),
  now = new Date(),
): Promise<ErasureStatus> {
  const db = getDb();
  const account = await resolvePlaygroundAccount(db, userId);
  if (!account) return { status: "complete" };
  await db.transaction(async (tx) => {
    const grants = await tx
      .select({
        keyId: playgroundGrants.keyId,
        expiresAt: playgroundGrants.expiresAt,
      })
      .from(playgroundGrants)
      .where(
        and(
          eq(playgroundGrants.provider, account.provider),
          eq(playgroundGrants.providerAccountId, account.providerAccountId),
        ),
      )
      // Serialises with session sync's insert, which share-locks the grant.
      .for("update");
    if (grants.length > 0) {
      // A key still valid can start a session until it expires.
      const lastUse = Math.max(
        now.valueOf(),
        ...grants.map((grant) => grant.expiresAt?.valueOf() ?? 0),
      );
      await tx
        .insert(contentDeletions)
        .values(
          grants.map((grant) => ({
            owner: grant.keyId,
            sessionId: "",
            requestedAt: now,
            settleAfter: new Date(lastUse + LATE_UPLOAD_GRACE_MS),
          })),
        )
        .onConflictDoUpdate({
          target: [contentDeletions.owner, contentDeletions.sessionId],
          set: {
            requestedAt: now,
            settleAfter: sql`greatest(${contentDeletions.settleAfter}, excluded.settle_after)`,
            completedAt: null,
          },
        });
    }
    await tx
      .update(storedSessions)
      .set({
        deletedAt: sql`coalesce(${storedSessions.deletedAt}, ${now})`,
        transcriptJsonl: null,
        audioBlobPath: null,
      })
      .where(
        and(
          eq(storedSessions.surface, "playground"),
          eq(storedSessions.provider, account.provider),
          eq(storedSessions.providerAccountId, account.providerAccountId),
        ),
      );
  });
  await retryContentDeletions(userId, client, now);
  return playgroundErasureStatus(userId);
}

export async function playgroundErasureStatus(
  userId: string,
): Promise<ErasureStatus> {
  const db = getDb();
  const { keyIds } = await contentOwners(db, userId);
  if (keyIds.length === 0) return { status: "complete" };
  const pending = await db
    .select({ owner: contentDeletions.owner })
    .from(contentDeletions)
    .where(
      and(
        inArray(contentDeletions.owner, keyIds),
        eq(contentDeletions.sessionId, ""),
        isNull(contentDeletions.completedAt),
      ),
    )
    .limit(1);
  return { status: pending.length > 0 ? "pending" : "complete" };
}

/** Grant key ids of the user's playground account and ids of their member projects. */
export async function contentOwners(db: Db, userId: string) {
  const account = await resolvePlaygroundAccount(db, userId);
  const [grants, memberProjects] = await Promise.all([
    account
      ? db
          .select({
            keyId: playgroundGrants.keyId,
            grantedAt: playgroundGrants.grantedAt,
          })
          .from(playgroundGrants)
          .where(
            and(
              eq(playgroundGrants.provider, account.provider),
              eq(playgroundGrants.providerAccountId, account.providerAccountId),
            ),
          )
      : [],
    db
      .select({ id: projects.id })
      .from(projects)
      .innerJoin(
        memberships,
        and(
          eq(memberships.organizationId, projects.organizationId),
          eq(memberships.userId, userId),
        ),
      ),
  ]);
  return {
    account,
    grants,
    keyIds: grants.map((grant) => grant.keyId),
    projectIds: memberProjects.map((project) => project.id),
  };
}

export type DeletionClient = Pick<ContentBlobClient, "deleteBlob"> &
  Pick<ContentBlobPageClient, "listBlobNamePage">;
type DeletionLimits = { intents: number; deletes: number; pages: number };

// A user request (deleting a session, erasing history, viewing history) gets
// a small bounded share; whatever is left stays durable for the next request
// and for the daily sweep.
const REQUEST_DELETION_LIMITS: DeletionLimits = {
  intents: 20,
  deletes: 25,
  pages: 3,
};

/** Runs pending deletions under one user's owners; failures stay pending. */
export async function retryContentDeletions(
  userId: string,
  client: DeletionClient | null = contentBlobClientFromEnv(),
  now = new Date(),
) {
  if (!client) return { attempted: 0, failed: 0 };
  const db = getDb();
  const { keyIds, projectIds } = await contentOwners(db, userId);
  const budget = new ScanBudget(10_000);
  try {
    return await retryDeletionsBounded(
      [...keyIds, ...projectIds],
      client,
      now,
      budget,
      REQUEST_DELETION_LIMITS,
    );
  } finally {
    budget.dispose();
  }
}

/**
 * Bounded deletion retry for request paths (#215). Each attempt lists one
 * page of at most 25 names per tier, deletes manifests before the rest, and
 * completes an intent only when, at or after settle_after, all three tiers
 * list empty in the same attempt. Listing always starts from the prefix
 * beginning: deletion itself makes progress, so no marker over a mutating
 * prefix is kept. Intents are taken least recently attempted first, and every
 * attempt is stamped, so a failing intent cannot starve later ones.
 */
export async function retryDeletionsBounded(
  owners: string[],
  client: DeletionClient,
  now: Date,
  budget: Pick<ScanBudget, "expired" | "operationSignal">,
  limits: DeletionLimits,
) {
  const db = getDb();
  const uniqueOwners = [...new Set(owners)];
  if (uniqueOwners.length === 0) return { attempted: 0, failed: 0 };
  const intents = await db
    .select()
    .from(contentDeletions)
    .where(
      and(
        isNull(contentDeletions.completedAt),
        inArray(contentDeletions.owner, uniqueOwners),
      ),
    )
    .orderBy(
      sql`${contentDeletions.lastAttemptAt} asc nulls first`,
      asc(contentDeletions.requestedAt),
      asc(contentDeletions.owner),
      asc(contentDeletions.sessionId),
    )
    .limit(limits.intents);
  let pages = 0;
  let deletes = 0;
  let attempted = 0;
  let failed = 0;
  for (const intent of intents) {
    if (budget.expired() || pages >= limits.pages || deletes >= limits.deletes)
      break;
    attempted += 1;
    let emptyTiers = 0;
    try {
      for (const tier of CONTENT_TIERS) {
        if (budget.expired() || pages >= limits.pages) break;
        pages += 1;
        const session = intent.sessionId
          ? `${quoteSegment(intent.sessionId)}/`
          : "";
        const page = await client.listBlobNamePage({
          prefix: `${contentPrefix()}/${tier}/${quoteSegment(intent.owner)}/${session}`,
          continuationToken: null,
          maxPageSize: 25,
          signal: budget.operationSignal(),
        });
        if (page.names.length === 0 && page.nextToken === null) {
          emptyTiers += 1;
          continue;
        }
        // Manifest first: sync never materialises a directory without one, so
        // a pass interrupted halfway cannot bring the session back.
        const ordered = [
          ...page.names.filter((name) => name.endsWith("/manifest.json")),
          ...page.names.filter((name) => !name.endsWith("/manifest.json")),
        ];
        for (const name of ordered) {
          if (budget.expired() || deletes >= limits.deletes) break;
          deletes += 1;
          await client.deleteBlob(name, budget.operationSignal());
        }
      }
    } catch (cause) {
      failed += 1;
      // The error type only: blob names carry key ids.
      console.error(
        `content_delete.failed error=${cause instanceof Error ? cause.name : "unknown"}`,
      );
    }
    await db
      .update(contentDeletions)
      .set({
        attempts: sql`${contentDeletions.attempts} + 1`,
        lastAttemptAt: now,
        completedAt:
          emptyTiers === CONTENT_TIERS.length && now >= intent.settleAfter
            ? now
            : null,
      })
      .where(
        and(
          eq(contentDeletions.owner, intent.owner),
          eq(contentDeletions.sessionId, intent.sessionId),
          // A newer erasure request reopens a row; never mark that one done.
          eq(contentDeletions.requestedAt, intent.requestedAt),
        ),
      );
  }
  return { attempted, failed };
}

/** Retries an explicit owner set while an account deletion is in progress. */
export async function retryContentDeletionsForOwners(
  owners: string[],
  client: ContentBlobClient,
  now = new Date(),
) {
  const db = getDb();
  const uniqueOwners = [...new Set(owners)];
  if (uniqueOwners.length === 0) return { attempted: 0, failed: 0 };
  const intents = await db
    .select()
    .from(contentDeletions)
    .where(
      and(
        isNull(contentDeletions.completedAt),
        inArray(contentDeletions.owner, uniqueOwners),
      ),
    )
    .orderBy(asc(contentDeletions.requestedAt))
    .limit(MAX_INTENTS_PER_PASS);
  return attemptIntents(client, intents, now);
}

/**
 * Runs every pending deletion, oldest first, for the daily retention sweep.
 * A time budget leaves the remainder durable for the next run.
 */
export async function retryAllContentDeletions(
  client: ContentBlobClient,
  now: Date,
  limit: number,
  deadline: number,
) {
  const db = getDb();
  const intents = await db
    .select()
    .from(contentDeletions)
    .where(isNull(contentDeletions.completedAt))
    .orderBy(asc(contentDeletions.requestedAt))
    .limit(limit);
  return attemptIntents(client, intents, now, deadline);
}

async function attemptIntents(
  client: ContentBlobClient,
  intents: (typeof contentDeletions.$inferSelect)[],
  now: Date,
  deadline = Number.POSITIVE_INFINITY,
) {
  const db = getDb();
  let attempted = 0;
  let failed = 0;
  for (const intent of intents) {
    if (Date.now() >= deadline) break;
    attempted += 1;
    let completedAt: Date | null = null;
    try {
      const names = await listContent(client, intent.owner, intent.sessionId);
      // Manifest first: sync never materialises a directory without one, so a
      // pass interrupted halfway cannot bring the session back.
      const manifests = names.filter((name) => name.endsWith("/manifest.json"));
      for (const name of manifests) await client.deleteBlob(name);
      for (const name of names) {
        if (!manifests.includes(name)) await client.deleteBlob(name);
      }
      if (
        now >= intent.settleAfter &&
        (await listContent(client, intent.owner, intent.sessionId)).length === 0
      ) {
        completedAt = now;
      }
    } catch (cause) {
      failed += 1;
      // The error type only: blob names carry key ids.
      console.error(
        `content_delete.failed error=${cause instanceof Error ? cause.name : "unknown"}`,
      );
    }
    await db
      .update(contentDeletions)
      .set({
        attempts: sql`${contentDeletions.attempts} + 1`,
        lastAttemptAt: now,
        completedAt,
      })
      .where(
        and(
          eq(contentDeletions.owner, intent.owner),
          eq(contentDeletions.sessionId, intent.sessionId),
          // A newer erasure request reopens a row; never mark that one done.
          eq(contentDeletions.requestedAt, intent.requestedAt),
        ),
      );
  }
  return { attempted, failed };
}

async function listContent(
  client: ContentBlobClient,
  owner: string,
  sessionId: string,
) {
  const session = sessionId ? `${quoteSegment(sessionId)}/` : "";
  const lists = await Promise.all(
    CONTENT_TIERS.map((tier) =>
      client.listBlobNames(
        `${contentPrefix()}/${tier}/${quoteSegment(owner)}/${session}`,
      ),
    ),
  );
  return lists.flat();
}
