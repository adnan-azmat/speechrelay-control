import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  contentDeletions,
  contentScanProgress,
  contentScanRetry,
  storedSessions,
} from "@/db/schema";
import {
  MAX_BLOB_PAGE_SIZE,
  contentPrefix,
  directoryEntry,
  quoteSegment,
  type DirectoryEntry,
} from "@/lib/content-blob";

// The shared bookkeeping for bounded, resumable scans of content directories
// (#212, #215). The design, including every bound below, is
// `docs/designs/history-continuation.md`; the numbers are chosen request-cost
// bounds, not measured throughput.

export type ScanPurpose = "history" | "retention";
export type OwnerKind = "playground" | "api";
export type ScanKey = {
  purpose: ScanPurpose;
  storageIdentity: string;
  ownerKind: OwnerKind;
  ownerId: string;
  tier: string;
};
export type RetryReason =
  | "missing"
  | "malformed"
  | "oversized"
  | "transient"
  | "owner_mismatch";

const LEASE_SECONDS = 60;
const COOLDOWN_SECONDS = 60;
const CLEANUP_LIMIT = 100;
const IDLE_TTL_DAYS = 90;

/**
 * The namespace a continuation token belongs to. A token is only meaningful
 * for the account, container and prefix that issued it, so changing any of
 * them starts new progress instead of replaying a foreign marker. Credentials
 * are not part of it.
 */
export function storageIdentity() {
  return createHash("sha256")
    .update(
      JSON.stringify([
        process.env.AZURE_CONTENT_ACCOUNT ?? "",
        process.env.AZURE_CONTENT_CONTAINER || "content",
        contentPrefix(),
        "directory-v1",
      ]),
    )
    .digest("hex");
}

export function scanPrefix(key: Pick<ScanKey, "ownerId" | "tier">) {
  return `${contentPrefix()}/${key.tier}/${quoteSegment(key.ownerId)}/`;
}

/** A lost or expired lease; the caller stops without committing anything. */
export class LeaseLostError extends Error {
  constructor() {
    super("scan_lease_lost");
    this.name = "LeaseLostError";
  }
}

/**
 * One request's shared allowance: a wall-clock deadline, the request's own
 * abort signal, and per-operation signals capped at five seconds or what is
 * left. Aborting cancels I/O the SDK honours; it is not a hard preemption.
 */
export class ScanBudget {
  private readonly controller = new AbortController();
  private readonly deadline: number;
  private readonly relay?: () => void;

  constructor(
    durationMs: number,
    private readonly parent?: AbortSignal,
  ) {
    this.deadline = Date.now() + durationMs;
    if (parent) {
      this.relay = () => this.controller.abort();
      parent.addEventListener("abort", this.relay, { once: true });
      if (parent.aborted) this.controller.abort();
    }
  }

  remainingMs() {
    return this.deadline - Date.now();
  }

  /** True once the caller went away, as opposed to a budget running out. */
  cancelled() {
    return this.controller.signal.aborted;
  }

  expired() {
    return this.cancelled() || this.remainingMs() <= 0;
  }

  operationSignal(capMs = 5000) {
    return AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(Math.max(1, Math.min(capMs, this.remainingMs()))),
    ]);
  }

  dispose() {
    if (this.relay) this.parent?.removeEventListener("abort", this.relay);
  }
}

const keyWhere = (key: ScanKey) =>
  and(
    eq(contentScanProgress.purpose, key.purpose),
    eq(contentScanProgress.storageIdentity, key.storageIdentity),
    eq(contentScanProgress.ownerKind, key.ownerKind),
    eq(contentScanProgress.ownerId, key.ownerId),
    eq(contentScanProgress.tier, key.tier),
  );

const retryKeyWhere = (key: ScanKey) =>
  and(
    eq(contentScanRetry.purpose, key.purpose),
    eq(contentScanRetry.storageIdentity, key.storageIdentity),
    eq(contentScanRetry.ownerKind, key.ownerKind),
    eq(contentScanRetry.ownerId, key.ownerId),
    eq(contentScanRetry.tier, key.tier),
  );

const now = sql`clock_timestamp()`;
const inSeconds = (seconds: number) =>
  sql`clock_timestamp() + make_interval(secs => ${seconds})`;

export type Claim = {
  key: ScanKey;
  leaseId: string;
  generation: number;
  continuationToken: string | null;
  restartRequired: boolean;
  page: DirectoryEntry[] | null;
  pageNextToken: string | null;
  pageIndex: number;
  completed: boolean;
  /** next_scan_at has passed, so the listing itself may run this turn. */
  due: boolean;
};

const claimFields = {
  generation: contentScanProgress.generation,
  continuationToken: contentScanProgress.continuationToken,
  restartRequired: contentScanProgress.restartRequired,
  pageEntries: contentScanProgress.pageEntries,
  pageNextToken: contentScanProgress.pageNextToken,
  pageIndex: contentScanProgress.pageIndex,
  completedAt: contentScanProgress.completedAt,
  due: sql<boolean>`${contentScanProgress.nextScanAt} <= clock_timestamp()`,
};

/**
 * Leases one key for sixty seconds, creating its row on first use. Null when
 * another caller holds an unexpired lease. There is no extension: work that
 * outlives the lease loses it and cannot commit.
 */
export async function claimScan(db: Db, key: ScanKey): Promise<Claim | null> {
  await db
    .insert(contentScanProgress)
    .values({ ...key })
    .onConflictDoNothing();
  const leaseId = randomUUID();
  const [row] = await db
    .update(contentScanProgress)
    .set({ leaseId, leaseUntil: inSeconds(LEASE_SECONDS), updatedAt: now })
    .where(
      and(
        keyWhere(key),
        or(
          isNull(contentScanProgress.leaseUntil),
          lte(contentScanProgress.leaseUntil, now),
        ),
      ),
    )
    .returning(claimFields);
  if (!row) return null;
  const page = parsePage(row.pageEntries, scanPrefix(key));
  const claim: Claim = {
    key,
    leaseId,
    generation: Number(row.generation),
    continuationToken: row.continuationToken,
    restartRequired: row.restartRequired,
    page,
    pageNextToken: row.pageNextToken,
    pageIndex: row.pageIndex,
    completed: row.completedAt !== null,
    due: row.due,
  };
  if (
    row.pageEntries !== null &&
    (page === null || row.pageIndex > page.length)
  ) {
    // A stored page that is not exactly what this code writes fails closed:
    // restart the scan, keeping deferred directories.
    await restartScan(db, claim);
  }
  return claim;
}

/**
 * Only an array of entries that `directoryEntry` would produce from the scan's
 * own prefix is trusted, so a tampered row cannot pair a session id with
 * another directory.
 */
function parsePage(value: unknown, prefix: string): DirectoryEntry[] | null {
  if (!Array.isArray(value) || value.length > MAX_BLOB_PAGE_SIZE) return null;
  const entries: DirectoryEntry[] = [];
  for (const item of value as unknown[]) {
    const entry = trustedEntry(prefix, item);
    if (!entry) return null;
    entries.push(entry);
  }
  return entries;
}

/** The entry exactly as the adapter would derive it, or null. */
export function trustedEntry(
  prefix: string,
  item: unknown,
): DirectoryEntry | null {
  const record = (item ?? {}) as Record<string, unknown>;
  if (typeof record.blobPrefix !== "string") return null;
  let entry: DirectoryEntry;
  try {
    entry = directoryEntry(prefix, record.blobPrefix);
  } catch {
    return null;
  }
  if (entry.kind !== record.kind) return null;
  if (entry.kind === "directory" && entry.sessionId !== record.sessionId)
    return null;
  return entry;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Runs `work` in one transaction that holds this claim's progress row and
 * proves the lease is still ours by database time. `lockOwner` runs first so
 * every content decision takes locks in one order: owner row, progress row,
 * stored row, intent. No Blob call may happen inside.
 */
export async function fenced<T>(
  db: Db,
  claim: Claim,
  work: (tx: Tx) => Promise<T>,
  lockOwner?: (tx: Tx) => Promise<void>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '2s'`);
    await tx.execute(sql`set local statement_timeout = '5s'`);
    await lockOwner?.(tx);
    const [held] = await tx
      .select({ generation: contentScanProgress.generation })
      .from(contentScanProgress)
      .where(
        and(
          keyWhere(claim.key),
          eq(contentScanProgress.leaseId, claim.leaseId),
          gt(contentScanProgress.leaseUntil, now),
        ),
      )
      .for("update");
    if (!held) throw new LeaseLostError();
    return work(tx);
  });
}

/** Resets the listing to the beginning with a new generation; retries stay. */
export async function restartScan(db: Db, claim: Claim) {
  await fenced(db, claim, (tx) =>
    tx
      .update(contentScanProgress)
      .set({
        continuationToken: null,
        pageEntries: null,
        pageNextToken: null,
        pageIndex: 0,
        completedAt: null,
        restartRequired: false,
        generation: sql`${contentScanProgress.generation} + 1`,
        updatedAt: now,
      })
      .where(keyWhere(claim.key)),
  );
  claim.continuationToken = null;
  claim.page = null;
  claim.pageNextToken = null;
  claim.pageIndex = 0;
  claim.completed = false;
  claim.restartRequired = false;
  claim.generation += 1;
}

/** Starts the next traversal after a completed one; the token is already null. */
export async function beginTraversal(db: Db, claim: Claim) {
  await fenced(db, claim, (tx) =>
    tx
      .update(contentScanProgress)
      .set({ completedAt: null, updatedAt: now })
      .where(keyWhere(claim.key)),
  );
  claim.completed = false;
}

/** Stores a fetched page before any entry in it is processed. */
export async function savePage(
  db: Db,
  claim: Claim,
  entries: DirectoryEntry[],
  nextToken: string | null,
) {
  await fenced(db, claim, (tx) =>
    tx
      .update(contentScanProgress)
      .set({
        pageEntries: entries,
        pageNextToken: nextToken,
        pageIndex: 0,
        updatedAt: now,
      })
      .where(keyWhere(claim.key)),
  );
  claim.page = entries;
  claim.pageNextToken = nextToken;
  claim.pageIndex = 0;
}

/** Moves past the entry at the claim's index, inside the decision's transaction. */
export async function advanceIndex(tx: Tx, claim: Claim) {
  await tx
    .update(contentScanProgress)
    .set({
      pageIndex: sql`${contentScanProgress.pageIndex} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        keyWhere(claim.key),
        eq(contentScanProgress.pageIndex, claim.pageIndex),
      ),
    );
}

/**
 * Promotes an exhausted page: its next token becomes the input marker. With no
 * next token the traversal is complete: the generation moves on and the key
 * rests for the cooldown before wrapping to the beginning.
 */
export async function promotePage(db: Db, claim: Claim) {
  const eof = claim.pageNextToken === null;
  await fenced(db, claim, (tx) =>
    tx
      .update(contentScanProgress)
      .set({
        continuationToken: claim.pageNextToken,
        pageEntries: null,
        pageNextToken: null,
        pageIndex: 0,
        updatedAt: now,
        ...(eof
          ? {
              completedAt: now,
              generation: sql`${contentScanProgress.generation} + 1`,
              nextScanAt: inSeconds(COOLDOWN_SECONDS),
            }
          : {}),
      })
      .where(keyWhere(claim.key)),
  );
  claim.continuationToken = claim.pageNextToken;
  claim.page = null;
  claim.pageNextToken = null;
  claim.pageIndex = 0;
  if (eof) {
    claim.completed = true;
    claim.generation += 1;
  }
}

/**
 * A listing failed. With a marker the marker may be what is wrong, so the next
 * due turn restarts this scan (the flag survives a crash); without one it only
 * backs off. Either way nothing is treated as an empty prefix.
 */
export async function recordListingFailure(db: Db, claim: Claim) {
  await fenced(db, claim, (tx) =>
    tx
      .update(contentScanProgress)
      .set({
        restartRequired: claim.continuationToken !== null,
        nextScanAt: inSeconds(COOLDOWN_SECONDS),
        updatedAt: now,
      })
      .where(keyWhere(claim.key)),
  );
}

/** Ends the turn. Always runs, so a failing key rotates behind the others. */
export async function releaseScan(db: Db, claim: Claim) {
  await db
    .update(contentScanProgress)
    .set({ leaseId: null, leaseUntil: null, lastServedAt: now, updatedAt: now })
    .where(
      and(keyWhere(claim.key), eq(contentScanProgress.leaseId, claim.leaseId)),
    );
}

/** True when the owner or this session is under a deletion intent. */
export async function tombstoned(
  db: Db | Tx,
  owner: string,
  sessionId: string,
) {
  const [row] = await db
    .select({ owner: contentDeletions.owner })
    .from(contentDeletions)
    .where(
      and(
        eq(contentDeletions.owner, owner),
        inArray(contentDeletions.sessionId, [sessionId, ""]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Content seen under a deletion intent was uploaded late or survived a
 * deletion pass: reopen a completed intent so physical removal runs again.
 * settle_after is never shortened.
 */
export async function reopenIntent(tx: Tx, owner: string, sessionId: string) {
  await tx
    .update(contentDeletions)
    .set({ completedAt: null })
    .where(
      and(
        eq(contentDeletions.owner, owner),
        inArray(contentDeletions.sessionId, [sessionId, ""]),
        sql`${contentDeletions.completedAt} is not null`,
      ),
    );
}

/**
 * Directories whose outcome SQL already decides, with no Blob read: a stored
 * session (deleted ones included) or one under a deletion intent. Content
 * seen again under a deleted row or an intent reopens that intent, so a late
 * upload is removed rather than left until lifecycle expiry. A stored session
 * that belongs to another owner is `mismatch`, which the caller records as an
 * error, never a reason to skip; `unknown` needs a read. It takes no owner
 * lock: it never inserts a row or an intent, and reopening an existing intent
 * only ever keeps content deleted, so no ordering against an insert matters.
 */
export async function settleWithoutRead(
  db: Db,
  claim: Claim,
  entry: DirectoryEntry,
  advance: boolean,
): Promise<"unknown" | "mismatch" | "settled"> {
  if (entry.kind !== "directory") return "unknown";
  const ownerId = claim.key.ownerId;
  const [known] = await db
    .select({
      surface: storedSessions.surface,
      keyId: storedSessions.keyId,
      projectId: storedSessions.projectId,
      deletedAt: storedSessions.deletedAt,
    })
    .from(storedSessions)
    .where(eq(storedSessions.sessionId, entry.sessionId));
  if (known) {
    const sameOwner =
      known.surface === claim.key.ownerKind &&
      (claim.key.ownerKind === "playground"
        ? known.keyId === ownerId
        : known.projectId === ownerId);
    if (!sameOwner) return "mismatch";
  } else if (!(await tombstoned(db, ownerId, entry.sessionId))) {
    return "unknown";
  }
  await fenced(db, claim, async (tx) => {
    // `known` is read before the lock. A row hidden since then has an intent
    // recorded in the same moment, still pending, so there is nothing to
    // reopen; only a completed intent needs it.
    if (!known || known.deletedAt !== null)
      await reopenIntent(tx, ownerId, entry.sessionId);
    await clearRetry(tx, claim.key, entry.blobPrefix);
    if (advance) await advanceIndex(tx, claim);
  });
  if (advance) claim.pageIndex += 1;
  return "settled";
}

export type RetryRow = {
  blobPrefix: string;
  sessionId: string | null;
  attempts: number;
  lastSeenGeneration: number;
  due: boolean;
};

const retryFields = {
  blobPrefix: contentScanRetry.blobPrefix,
  sessionId: contentScanRetry.sessionId,
  attempts: contentScanRetry.attempts,
  lastSeenGeneration: contentScanRetry.lastSeenGeneration,
  due: sql<boolean>`${contentScanRetry.nextAttemptAt} <= clock_timestamp()`,
};

export async function findRetry(
  db: Db | Tx,
  key: ScanKey,
  blobPrefix: string,
): Promise<RetryRow | null> {
  const [row] = await db
    .select(retryFields)
    .from(contentScanRetry)
    .where(
      and(retryKeyWhere(key), eq(contentScanRetry.blobPrefix, blobPrefix)),
    );
  return row
    ? { ...row, lastSeenGeneration: Number(row.lastSeenGeneration) }
    : null;
}

/** Due deferred directories for one key, oldest first. */
export async function dueRetries(db: Db, key: ScanKey, limit: number) {
  if (limit <= 0) return [];
  const rows = await db
    .select(retryFields)
    .from(contentScanRetry)
    .where(and(retryKeyWhere(key), lte(contentScanRetry.nextAttemptAt, now)))
    .orderBy(
      asc(contentScanRetry.nextAttemptAt),
      asc(contentScanRetry.blobPrefix),
    )
    .limit(limit);
  return rows.map((row) => ({
    ...row,
    lastSeenGeneration: Number(row.lastSeenGeneration),
  }));
}

function retryDelaySeconds(reason: RetryReason, attempts: number) {
  if (reason === "missing") return 60;
  if (reason === "transient") return Math.min(3600, 60 * 2 ** attempts);
  return 3600;
}

/**
 * Records a directory that could not be decided yet. No attempt limit ever
 * discards it: bad content stays pending (and history partial) until it is
 * readable or gone. Only a bounded reason code is stored.
 */
export async function deferDirectory(
  tx: Tx,
  claim: Claim,
  entry: DirectoryEntry,
  reason: RetryReason,
  previousAttempts: number,
  observed: boolean,
) {
  const delay = retryDelaySeconds(reason, previousAttempts);
  await tx
    .insert(contentScanRetry)
    .values({
      ...claim.key,
      blobPrefix: entry.blobPrefix,
      sessionId: entry.kind === "directory" ? entry.sessionId : null,
      reason,
      attempts: 1,
      nextAttemptAt: inSeconds(delay),
      firstSeenAt: now,
      lastSeenGeneration: claim.generation,
    })
    .onConflictDoUpdate({
      target: [
        contentScanRetry.purpose,
        contentScanRetry.storageIdentity,
        contentScanRetry.ownerKind,
        contentScanRetry.ownerId,
        contentScanRetry.tier,
        contentScanRetry.blobPrefix,
      ],
      set: {
        reason,
        attempts: sql`${contentScanRetry.attempts} + 1`,
        nextAttemptAt: inSeconds(delay),
        // Only the listing may say a directory still exists; retrying one
        // must not, or the absence probe would never run for it.
        ...(observed ? { lastSeenGeneration: claim.generation } : {}),
      },
    });
}

/** A deferred directory seen again before it is due: keep its schedule. */
export async function markRetrySeen(tx: Tx, claim: Claim, blobPrefix: string) {
  await tx
    .update(contentScanRetry)
    .set({ lastSeenGeneration: claim.generation })
    .where(
      and(
        retryKeyWhere(claim.key),
        eq(contentScanRetry.blobPrefix, blobPrefix),
      ),
    );
}

export async function clearRetry(
  tx: Tx | Db,
  key: ScanKey,
  blobPrefix: string,
) {
  await tx
    .delete(contentScanRetry)
    .where(
      and(retryKeyWhere(key), eq(contentScanRetry.blobPrefix, blobPrefix)),
    );
}

/**
 * Bounded metadata cleanup: unleased progress rows whose owner is gone, whose
 * storage namespace is no longer current, or that have been idle for ninety
 * days. Retry rows go with them by cascade. Deletion intents and stored
 * tombstones are never touched here.
 */
export async function cleanupScanProgress(db: Db, identity: string) {
  // Housekeeping must never cost the request its answer: bound it, and leave
  // what it could not finish for a later request.
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout = '1s'`);
      await tx.execute(sql`
    delete from content_scan_progress
    where (purpose, storage_identity, owner_kind, owner_id, tier) in (
      select p.purpose, p.storage_identity, p.owner_kind, p.owner_id, p.tier
      from content_scan_progress p
      where (p.lease_until is null or p.lease_until <= clock_timestamp())
        and (
          p.storage_identity <> ${identity}
          or p.updated_at < clock_timestamp() - make_interval(days => ${IDLE_TTL_DAYS})
          or (p.owner_kind = 'playground'
              and not exists (select 1 from playground_grants g where g.key_id = p.owner_id))
          or (p.owner_kind = 'api'
              and not exists (select 1 from projects pr where pr.id::text = p.owner_id))
        )
      order by p.updated_at, p.purpose, p.storage_identity, p.owner_kind,
        p.owner_id, p.tier
      limit ${CLEANUP_LIMIT}
    )`);
    })
    .catch((cause: unknown) => {
      console.error(
        `content_scan.cleanup_failed error=${cause instanceof Error ? cause.name : "unknown"}`,
      );
    });
}
