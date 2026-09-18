import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  contentSweepState,
  playgroundGrants,
  playgroundSettings,
  projects,
  storedSessions,
} from "@/db/schema";
import {
  CONTENT_TIERS,
  contentBlobClientFromEnv,
  contentPrefix,
  quoteSegment,
  type ContentBlobClient,
} from "@/lib/content-blob";
import {
  recordOwnerDeletion,
  recordSessionDeletion,
  retryAllContentDeletions,
} from "@/lib/content-deletion";
import { finalizePendingAccountDeletions } from "@/lib/account-deletion";
import {
  API_DEFAULT_RETENTION_SECONDS,
  PLAYGROUND_DEFAULT_RETENTION_SECONDS,
  RETENTION_7_DAYS,
  RETENTION_30_DAYS,
  RETENTION_90_DAYS,
  type RetentionSeconds,
} from "@/lib/retention";
import { parseManifest } from "@/lib/session-sync";

type Db = ReturnType<typeof getDb>;

// A single Vercel function invocation has a hard wall-clock limit; stop well
// short of it and leave the remainder durable for the next daily run.
export const SWEEP_BUDGET_MS = 50_000;
export const MAX_SESSION_ROWS_PER_PASS = 200;
export const MAX_OWNER_SCANS_PER_PASS = 200;
export const MAX_INTENTS_PER_SWEEP = 100;

const TIER_SECONDS: Record<string, number> = {
  "7d": RETENTION_7_DAYS,
  "30d": RETENTION_30_DAYS,
  "90d": RETENTION_90_DAYS,
};

type SweepOwner = {
  kind: "playground" | "api";
  id: string;
  /** The owner's current setting; content in a longer tier may now be expired. */
  retention: RetentionSeconds;
};

export type SweepResult = {
  configured: boolean;
  intentsRecorded: number;
  ownersScanned: number;
  ownersPending: number;
  deletionsAttempted: number;
  deletionsFailed: number;
  accountDeletionsFinalized: number;
  errors: number;
};

/**
 * Enforces the current retention setting in physical stores without a page
 * visit or a running worker. It hides and records a durable intent for every
 * expired `stored_sessions` row and for unsynced blob directories under owners
 * whose current setting is shorter than the tier that holds them, then deletes
 * through the #104 intent path. At-least-once and idempotent: everything it
 * records stays pending until a later pass at or after the settle window finds
 * nothing left.
 */
export async function runRetentionSweep(
  client: ContentBlobClient | null = contentBlobClientFromEnv(),
  now = new Date(),
): Promise<SweepResult> {
  const db = getDb();
  const deadline = now.valueOf() + SWEEP_BUDGET_MS;
  let intentsRecorded = 0;
  let errors = 0;

  for (const row of await selectExpiredSessions(db, now)) {
    try {
      intentsRecorded += await tombstoneExpiredSession(db, row, now);
    } catch (cause) {
      errors += 1;
      logError("content_sweep.tombstone_failed", cause);
    }
  }

  const owners = await listSweepOwners(db);
  let ownersScanned = 0;
  if (client && owners.length > 0) {
    const cursor = await loadOwnerCursor(db);
    const start = owners.findIndex((owner) => ownerKey(owner) > cursor);
    const from = start === -1 ? 0 : start;
    const batch = owners.slice(from, from + MAX_OWNER_SCANS_PER_PASS);
    // Resume at the first owner that failed, or after the last one scanned, so
    // a scan error never skips an owner on the next run.
    let resumeTo = cursor;
    let failedAt: string | null = null;
    let reachedEnd = false;
    for (const [index, owner] of batch.entries()) {
      if (Date.now() >= deadline) break;
      try {
        intentsRecorded += await recordExpiredUnsynced(db, client, owner, now);
        ownersScanned += 1;
        if (failedAt === null) {
          resumeTo = ownerKey(owner);
          reachedEnd = from + index + 1 >= owners.length;
        }
      } catch (cause) {
        errors += 1;
        failedAt ??= ownerKey(owner);
        reachedEnd = false;
        logError("content_sweep.scan_failed", cause);
      }
    }
    if (ownersScanned > 0 || failedAt !== null) {
      await saveOwnerCursor(db, failedAt ?? (reachedEnd ? "" : resumeTo), now);
    }
  }

  let deletionsAttempted = 0;
  let deletionsFailed = 0;
  if (client) {
    const result = await retryAllContentDeletions(
      client,
      now,
      MAX_INTENTS_PER_SWEEP,
      deadline,
    );
    deletionsAttempted = result.attempted;
    deletionsFailed = result.failed;
  }
  const accountDeletionResult = await finalizePendingAccountDeletions(now);

  return {
    configured: client !== null,
    intentsRecorded,
    ownersScanned,
    ownersPending: Math.max(0, owners.length - ownersScanned),
    deletionsAttempted,
    deletionsFailed,
    accountDeletionsFinalized: accountDeletionResult.finalized,
    errors,
  };
}

type ExpiredRow = {
  sessionId: string;
  surface: string;
  keyId: string;
  projectId: string | null;
};

/** Non-deleted rows whose current effective expiry has already passed. */
async function selectExpiredSessions(db: Db, now: Date): Promise<ExpiredRow[]> {
  const currentRetention = sql<number>`case
    when ${storedSessions.surface} = 'playground'
      then coalesce(${playgroundSettings.retentionSeconds}, ${PLAYGROUND_DEFAULT_RETENTION_SECONDS})
      else coalesce(${projects.contentRetentionSeconds}, ${API_DEFAULT_RETENTION_SECONDS})
  end`;
  // Never extend a stored promise: the effective window is the shorter of the
  // stored retention and the current setting. Off collapses it to zero, which
  // is "hidden" even for a row whose started_at is ahead of the clock.
  const effectiveRetention = sql<number>`least(${storedSessions.retentionSeconds}, ${currentRetention})`;
  return db
    .select({
      sessionId: storedSessions.sessionId,
      surface: storedSessions.surface,
      keyId: storedSessions.keyId,
      projectId: storedSessions.projectId,
    })
    .from(storedSessions)
    .leftJoin(
      playgroundSettings,
      and(
        eq(storedSessions.provider, playgroundSettings.provider),
        eq(
          storedSessions.providerAccountId,
          playgroundSettings.providerAccountId,
        ),
      ),
    )
    .leftJoin(projects, eq(storedSessions.projectId, projects.id))
    .where(
      and(
        isNull(storedSessions.deletedAt),
        sql`(${effectiveRetention} = 0 or ${storedSessions.startedAt} + make_interval(secs => ${effectiveRetention}) <= ${now})`,
      ),
    )
    .orderBy(asc(storedSessions.startedAt), asc(storedSessions.sessionId))
    .limit(MAX_SESSION_ROWS_PER_PASS);
}

/** Hides the row and records the intent in one transaction; returns rows hidden. */
async function tombstoneExpiredSession(
  db: Db,
  row: ExpiredRow,
  now: Date,
): Promise<number> {
  return db.transaction(async (tx) => {
    const hidden = await tx
      .update(storedSessions)
      .set({
        deletedAt: sql`coalesce(${storedSessions.deletedAt}, ${now})`,
        transcriptJsonl: null,
        audioBlobPath: null,
      })
      .where(
        and(
          eq(storedSessions.sessionId, row.sessionId),
          isNull(storedSessions.deletedAt),
        ),
      )
      .returning({ sessionId: storedSessions.sessionId });
    if (hidden.length === 0) return 0;
    await recordSessionDeletion(tx, row, now);
    return 1;
  });
}

/** Owners whose current setting is shorter than at least one content tier. */
async function listSweepOwners(db: Db): Promise<SweepOwner[]> {
  const playground = await db
    .select({
      id: playgroundGrants.keyId,
      retention:
        sql<number>`coalesce(${playgroundSettings.retentionSeconds}, ${PLAYGROUND_DEFAULT_RETENTION_SECONDS})`.as(
          "retention",
        ),
    })
    .from(playgroundGrants)
    .leftJoin(
      playgroundSettings,
      and(
        eq(playgroundSettings.provider, playgroundGrants.provider),
        eq(
          playgroundSettings.providerAccountId,
          playgroundGrants.providerAccountId,
        ),
      ),
    )
    .where(
      sql`coalesce(${playgroundSettings.retentionSeconds}, ${PLAYGROUND_DEFAULT_RETENTION_SECONDS}) < ${RETENTION_90_DAYS}`,
    );
  const api = await db
    .select({
      id: projects.id,
      retention: projects.contentRetentionSeconds,
    })
    .from(projects)
    .where(lt(projects.contentRetentionSeconds, RETENTION_90_DAYS));
  return [
    ...playground.map((row) => ({
      kind: "playground" as const,
      id: row.id,
      retention: row.retention as RetentionSeconds,
    })),
    ...api.map((row) => ({
      kind: "api" as const,
      id: row.id,
      retention: row.retention as RetentionSeconds,
    })),
  ].sort((a, b) => ownerKey(a).localeCompare(ownerKey(b)));
}

/**
 * Records intents for blob directories with no stored row that are past the
 * owner's current retention. These are sessions the user never viewed, so no
 * page visit would ever have discovered them.
 */
async function recordExpiredUnsynced(
  db: Db,
  client: ContentBlobClient,
  owner: SweepOwner,
  now: Date,
): Promise<number> {
  const tiers = CONTENT_TIERS.filter(
    (tier) => (TIER_SECONDS[tier] ?? 0) > owner.retention,
  );
  if (tiers.length === 0) return 0;
  const known = new Set(
    (
      await db
        .select({ sessionId: storedSessions.sessionId })
        .from(storedSessions)
        .where(
          owner.kind === "playground"
            ? and(
                eq(storedSessions.surface, "playground"),
                eq(storedSessions.keyId, owner.id),
              )
            : and(
                eq(storedSessions.surface, "api"),
                eq(storedSessions.projectId, owner.id),
              ),
        )
    ).map((row) => row.sessionId),
  );
  let recorded = 0;
  for (const tier of tiers) {
    const directories = await client.listSessionDirectories(
      `${contentPrefix()}/${tier}/${quoteSegment(owner.id)}/`,
    );
    for (const directory of directories) {
      if (known.has(directory.sessionId)) continue;
      const manifest = parseDirectoryManifest(
        owner,
        await client.readText(`${directory.blobPrefix}manifest.json`),
      );
      if (!manifest) continue;
      const startedAt = new Date(manifest.started_utc).valueOf();
      if (Number.isNaN(startedAt)) continue;
      const effective = Math.min(manifest.retention_seconds, owner.retention);
      if (effective === 0 || startedAt + effective * 1000 <= now.valueOf()) {
        recorded += await recordUnsyncedIntent(
          db,
          owner.id,
          directory.sessionId,
          now,
        );
      }
    }
  }
  return recorded;
}

function parseDirectoryManifest(owner: SweepOwner, text: string | null) {
  if (!text) return null;
  const manifest = parseManifest(text);
  if (!manifest || manifest.surface !== owner.kind) return null;
  if (owner.kind === "playground" && manifest.key_id !== owner.id) return null;
  if (owner.kind === "api" && manifest.project_id !== owner.id) return null;
  return manifest;
}

async function recordUnsyncedIntent(
  db: Db,
  owner: string,
  sessionId: string,
  now: Date,
): Promise<number> {
  return recordOwnerDeletion(db, owner, sessionId, now);
}

async function loadOwnerCursor(db: Db): Promise<string> {
  const [row] = await db
    .select({ ownerCursor: contentSweepState.ownerCursor })
    .from(contentSweepState)
    .where(eq(contentSweepState.id, "singleton"))
    .limit(1);
  return row?.ownerCursor ?? "";
}

async function saveOwnerCursor(db: Db, cursor: string, now: Date) {
  await db
    .insert(contentSweepState)
    .values({ id: "singleton", ownerCursor: cursor, updatedAt: now })
    .onConflictDoUpdate({
      target: contentSweepState.id,
      set: { ownerCursor: cursor, updatedAt: now },
    });
}

function ownerKey(owner: SweepOwner) {
  return `${owner.kind}:${owner.id}`;
}

function logError(event: string, cause: unknown) {
  // The error type only: blob names carry key ids.
  console.error(
    `${event} error=${cause instanceof Error ? cause.name : "unknown"}`,
  );
}
