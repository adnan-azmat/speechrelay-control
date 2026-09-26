import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import {
  playgroundGrants,
  playgroundSettings,
  projects,
  storedSessions,
} from "@/db/schema";
import {
  ContentTooLargeError,
  contentBlobClientFromEnv,
  type ContentBlobClient,
  type ContentBlobPageClient,
  type DirectoryEntry,
} from "@/lib/content-blob";
import {
  recordOwnerDeletion,
  recordSessionDeletion,
  retryDeletionsBounded,
} from "@/lib/content-deletion";
import {
  LeaseLostError,
  ScanBudget,
  advanceIndex,
  beginTraversal,
  claimScan,
  cleanupScanProgress,
  clearRetry,
  deferDirectory,
  dueRetries,
  fenced,
  findRetry,
  markRetrySeen,
  promotePage,
  recordListingFailure,
  releaseScan,
  reopenIntent,
  restartScan,
  savePage,
  scanPrefix,
  settleWithoutRead,
  storageIdentity,
  tombstoned,
  trustedEntry,
  type Claim,
  type OwnerKind,
  type RetryReason,
  type ScanKey,
} from "@/lib/content-scan";
import { finalizePendingAccountDeletions } from "@/lib/account-deletion";
import { repairKeyProjections } from "@/lib/key-projections";
import {
  API_DEFAULT_RETENTION_SECONDS,
  PLAYGROUND_DEFAULT_RETENTION_SECONDS,
  RETENTION_7_DAYS,
  RETENTION_30_DAYS,
  RETENTION_90_DAYS,
} from "@/lib/retention";
import {
  MAX_RETRIES_PER_TURN,
  readManifest,
  type Manifest,
} from "@/lib/session-sync";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// Bounds for one daily invocation (#216). A Vercel function has a hard
// wall-clock limit, so every phase shares one deadline and one set of
// counters; whatever is left stays durable for the next run. The numbers are
// the design's chosen request-cost bounds
// (`docs/designs/history-continuation.md`), not measured throughput.
export const SWEEP_BUDGET_MS = 50_000;
// No new scan work after 35 s, and deletion stops at 48 s, so the phases
// after discovery always get a turn before the absolute deadline.
const SCAN_WINDOW_MS = 35_000;
const FINALIZE_BY_MS = 48_000;
export const MAX_SESSION_ROWS_PER_PASS = 200;
export const MAX_SWEEP_CLAIMS = 200;
export const MAX_SWEEP_ATTEMPTS = 200;
export const MAX_TURN_ATTEMPTS = 25;
export const MAX_SWEEP_PAGES = 200;
// Scan and probe pages stop here, which leaves deletion at least 40.
export const MAX_SCAN_PAGES = 160;
export const MAX_SWEEP_DELETES = 100;
export const MAX_INTENTS_PER_SWEEP = 100;
export const MAX_FINALIZATIONS = 20;
// As in history: five seconds for a directory's read and one for the
// checkpoint that records its outcome.
const DIRECTORY_RESERVE_MS = 6000;
const DIRECTORY_READ_MS = 5000;

export type SweepProgress = {
  scanStatus: "unconfigured" | "partial" | "complete" | "failed";
  ownerTiersVisited: number;
  directoryAttempts: number;
  pagesListed: number;
  deferredDirectories: number;
  budgetExhausted: boolean;
};

export type SweepResult = {
  configured: boolean;
  intentsRecorded: number;
  /** Owners whose eligible tiers have all finished a traversal, nothing deferred. */
  ownersScanned: number;
  ownersPending: number;
  deletionsAttempted: number;
  deletionsFailed: number;
  accountDeletionsFinalized: number;
  /** The #217 revoke-only key repair; counts only. */
  keyRepair: {
    adopted: number;
    abandoned: number;
    revoked: number;
    failed: number;
  };
  errors: number;
  progress: SweepProgress;
};

export type SweepClient = Pick<ContentBlobClient, "readText" | "deleteBlob"> &
  ContentBlobPageClient;

/** A cap or the deadline: stop starting scan work, keep what is committed. */
class Stop extends Error {}

type Run = {
  db: Db;
  client: SweepClient;
  identity: string;
  budget: ScanBudget;
  scanUntil: number;
  now: Date;
  pages: number;
  attempts: number;
  intents: number;
  errors: number;
  ownerTiersVisited: number;
  budgetExhausted: boolean;
  failed: boolean;
};

/**
 * Enforces the current retention setting in physical stores without a page
 * visit or a running worker. It hides and records a durable intent for every
 * expired `stored_sessions` row, walks the directories of every owner whose
 * current setting is shorter than a tier with the same resumable, leased
 * progress history uses, records an intent for each expired unsynced
 * session, and then deletes through the #104 intent path. At-least-once and
 * idempotent: everything recorded stays pending until a later pass at or
 * after the settle window finds nothing left.
 */
export async function runRetentionSweep(
  client: SweepClient | null = contentBlobClientFromEnv(),
  now = new Date(),
): Promise<SweepResult> {
  const db = getDb();
  const started = Date.now();
  const budget = new ScanBudget(SWEEP_BUDGET_MS);
  const run: Run = {
    db,
    client: client as SweepClient,
    identity: storageIdentity(),
    budget,
    scanUntil: started + SCAN_WINDOW_MS,
    now,
    pages: 0,
    attempts: 0,
    intents: 0,
    errors: 0,
    ownerTiersVisited: 0,
    budgetExhausted: false,
    failed: false,
  };
  let directoryAttempts = 0;
  let deletionsAttempted = 0;
  let deletionsFailed = 0;
  let accountDeletionsFinalized = 0;
  let keyRepair = { adopted: 0, abandoned: 0, revoked: 0, failed: 0 };
  try {
    await expireStoredSessions(run);
    if (client) {
      await scan(run);
      directoryAttempts = run.attempts;
      const deletionBudget = new ScanBudget(
        started + FINALIZE_BY_MS - Date.now(),
      );
      try {
        const result = await retryDeletionsBounded(
          null,
          client,
          now,
          deletionBudget,
          {
            intents: MAX_INTENTS_PER_SWEEP,
            deletes: MAX_SWEEP_DELETES,
            pages: MAX_SWEEP_PAGES - run.pages,
          },
        );
        deletionsAttempted = result.attempted;
        deletionsFailed = result.failed;
        run.pages += result.pages;
      } catch (cause) {
        run.errors += 1;
        logError("content_sweep.delete_failed", cause);
      } finally {
        deletionBudget.dispose();
      }
    }
    // Before finalization, which waits for every key of an account to be
    // revoked.
    try {
      keyRepair = await repairKeyProjections(now, () => budget.expired());
    } catch (cause) {
      run.errors += 1;
      logError("content_sweep.key_repair_failed", cause);
    }
    try {
      const result = await finalizePendingAccountDeletions(
        now,
        MAX_FINALIZATIONS,
        () => budget.expired(),
      );
      accountDeletionsFinalized = result.finalized;
    } catch (cause) {
      run.errors += 1;
      logError("content_sweep.finalize_failed", cause);
    }
    if (client && !budget.expired())
      await cleanupScanProgress(db, run.identity);
    if (budget.expired()) run.budgetExhausted = true;
    const summary = client ? await summarize(run) : null;
    const scanStatus: SweepProgress["scanStatus"] = !client
      ? "unconfigured"
      : run.failed || summary === null
        ? "failed"
        : summary.pending === 0 && summary.deferred === 0
          ? "complete"
          : "partial";
    return {
      configured: client !== null,
      intentsRecorded: run.intents,
      ownersScanned: summary?.scanned ?? 0,
      ownersPending: summary?.pending ?? 0,
      deletionsAttempted,
      deletionsFailed,
      accountDeletionsFinalized,
      keyRepair,
      errors: run.errors,
      progress: {
        scanStatus,
        ownerTiersVisited: run.ownerTiersVisited,
        directoryAttempts,
        pagesListed: run.pages,
        deferredDirectories: summary?.deferred ?? 0,
        budgetExhausted: run.budgetExhausted,
      },
    };
  } finally {
    budget.dispose();
  }
}

/**
 * Runs `work` in a transaction whose statements and lock waits end with the
 * sweep's remaining time, at most five seconds each.
 */
async function bounded<T>(run: Run, work: (tx: Tx) => Promise<T>) {
  const ms = Math.max(1, Math.min(5000, Math.floor(run.budget.remainingMs())));
  return run.db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local statement_timeout = ${ms}`));
    await tx.execute(sql.raw(`set local lock_timeout = ${ms}`));
    return work(tx);
  });
}

/** Hides every stored row whose effective retention has run out. */
async function expireStoredSessions(run: Run) {
  try {
    if (run.budget.expired()) {
      run.budgetExhausted = true;
      return;
    }
    const rows = await bounded(run, (tx) => selectExpiredSessions(tx, run.now));
    for (const row of rows) {
      if (run.budget.expired()) {
        run.budgetExhausted = true;
        return;
      }
      try {
        run.intents += await bounded(run, (tx) =>
          tombstoneExpiredSession(tx, row, run.now),
        );
      } catch (cause) {
        run.errors += 1;
        logError("content_sweep.tombstone_failed", cause);
      }
    }
  } catch (cause) {
    run.errors += 1;
    logError("content_sweep.expire_failed", cause);
  }
}

type ExpiredRow = {
  sessionId: string;
  surface: string;
  keyId: string;
  projectId: string | null;
};

/** Non-deleted rows whose current effective expiry has already passed. */
async function selectExpiredSessions(tx: Tx, now: Date): Promise<ExpiredRow[]> {
  const currentRetention = sql<number>`case
    when ${storedSessions.surface} = 'playground'
      then coalesce(${playgroundSettings.retentionSeconds}, ${PLAYGROUND_DEFAULT_RETENTION_SECONDS})
      else coalesce(${projects.contentRetentionSeconds}, ${API_DEFAULT_RETENTION_SECONDS})
  end`;
  // Never extend a stored promise: the effective window is the shorter of the
  // stored retention and the current setting. Off collapses it to zero, which
  // is "hidden" even for a row whose started_at is ahead of the clock.
  const effectiveRetention = sql<number>`least(${storedSessions.retentionSeconds}, ${currentRetention})`;
  return tx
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
  tx: Tx,
  row: ExpiredRow,
  now: Date,
): Promise<number> {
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
}

/**
 * Owner and tier keys that may hold expired unsynced content: every grant and
 * project whose current setting is shorter than the tier. An erased owner is
 * left to its owner-wide intent. Progress rows are only joined, never a
 * source of owners.
 */
const keysSql = sql`
  with owners(owner_kind, owner_id, retention) as (
    select 'playground'::text, g.key_id,
      coalesce(s.retention_seconds, ${PLAYGROUND_DEFAULT_RETENTION_SECONDS}::integer)
    from playground_grants g
    left join playground_settings s on s.provider = g.provider
      and s.provider_account_id = g.provider_account_id
    union all
    select 'api'::text, pr.id::text,
      coalesce(pr.content_retention_seconds, ${API_DEFAULT_RETENTION_SECONDS}::integer)
    from projects pr
  ), keys as (
    select o.owner_kind, o.owner_id, t.tier from owners o
    join (values ('7d', ${RETENTION_7_DAYS}::integer),
      ('30d', ${RETENTION_30_DAYS}::integer),
      ('90d', ${RETENTION_90_DAYS}::integer)) t(tier, seconds)
      on t.seconds > o.retention
    where not exists (select 1 from content_deletions d
      where d.owner = o.owner_id and d.session_id = '')
  )`;

const progressJoin = (identity: string) => sql`
  left join content_scan_progress p on p.purpose = 'retention'
    and p.storage_identity = ${identity}
    and p.owner_kind = k.owner_kind and p.owner_id = k.owner_id
    and p.tier = k.tier`;

type KeyRow = { owner_kind: OwnerKind; owner_id: string; tier: string };

/**
 * The due key served least recently, so a key that keeps failing moves behind
 * every other one instead of holding back the owners after it.
 */
async function nextDueKey(run: Run): Promise<ScanKey | null> {
  const result = (await bounded(run, (tx) =>
    tx.execute(sql`${keysSql}
      select k.owner_kind, k.owner_id, k.tier from keys k ${progressJoin(run.identity)}
      where p.owner_id is null
        or ((p.lease_until is null or p.lease_until <= clock_timestamp())
          and (p.next_scan_at <= clock_timestamp()
            or exists (select 1 from content_scan_retry r
              where r.purpose = p.purpose and r.storage_identity = p.storage_identity
                and r.owner_kind = p.owner_kind and r.owner_id = p.owner_id
                and r.tier = p.tier and r.next_attempt_at <= clock_timestamp())))
      order by p.last_served_at nulls first, k.owner_kind,
        k.owner_id collate "C", k.tier
      limit 1`),
  )) as { rows: KeyRow[] };
  const [row] = result.rows;
  return row
    ? {
        purpose: "retention",
        storageIdentity: run.identity,
        ownerKind: row.owner_kind,
        ownerId: row.owner_id,
        tier: row.tier,
      }
    : null;
}

function scanClosed(run: Run) {
  return Date.now() >= run.scanUntil || run.budget.expired();
}

async function scan(run: Run) {
  try {
    for (let claims = 0; claims < MAX_SWEEP_CLAIMS; claims += 1) {
      if (scanClosed(run)) throw new Stop();
      const key = await nextDueKey(run);
      if (!key) return;
      const claim = await claimScan(run.db, key);
      if (!claim) continue;
      run.ownerTiersVisited += 1;
      try {
        await turn(run, claim);
      } catch (cause) {
        if (cause instanceof Stop) throw cause;
        // One key's SQL failure must not cost the others their turn; its
        // lease is released below, so it rotates behind them.
        if (!(cause instanceof LeaseLostError)) {
          run.errors += 1;
          run.failed = true;
          logError("content_sweep.turn_failed", cause);
        }
      } finally {
        await releaseScan(run.db, claim);
      }
    }
    run.budgetExhausted = true;
  } catch (cause) {
    if (cause instanceof Stop) {
      run.budgetExhausted = true;
      return;
    }
    run.errors += 1;
    run.failed = true;
    logError("content_sweep.scan_failed", cause);
  }
}

type Turn = { attempts: number };

/** One key's turn: due retries first, then at most one new listing page. */
async function turn(run: Run, claim: Claim) {
  const { db } = run;
  if (claim.due && claim.restartRequired) await restartScan(db, claim);
  else if (claim.due && claim.completed) await beginTraversal(db, claim);

  const current: Turn = { attempts: 0 };
  const remaining = Math.min(
    MAX_TURN_ATTEMPTS,
    MAX_SWEEP_ATTEMPTS - run.attempts,
  );
  // With one attempt left, alternate between deferred work and the page so
  // neither can starve the other across runs.
  const retryShare =
    remaining <= 1
      ? claim.generation % 2 === 0
        ? remaining
        : 0
      : Math.min(MAX_RETRIES_PER_TURN, remaining);
  for (const retry of await dueRetries(db, claim.key, retryShare)) {
    const entry = trustedEntry(scanPrefix(claim.key), {
      kind: retry.sessionId === null ? "invalid" : "directory",
      sessionId: retry.sessionId,
      blobPrefix: retry.blobPrefix,
    });
    if (
      !entry ||
      (retry.lastSeenGeneration < claim.generation - 1 &&
        (await probedAbsent(run, retry.blobPrefix)))
    ) {
      // Written by nothing this code trusts, or not listed by the last
      // completed traversal and its exact prefix is empty: it is gone.
      await fenced(db, claim, (tx) =>
        clearRetry(tx, claim.key, retry.blobPrefix),
      );
      continue;
    }
    if (await settledWithoutRead(run, claim, entry, false, current)) continue;
    await attempt(run, claim, entry, retry.attempts, false, current);
  }

  if (!claim.due) return;
  if (claim.page === null) {
    if (run.pages >= MAX_SCAN_PAGES || scanClosed(run)) throw new Stop();
    run.pages += 1;
    let page;
    try {
      page = await run.client.listSessionDirectoryPage({
        prefix: scanPrefix(claim.key),
        continuationToken: claim.continuationToken,
        maxPageSize: 25,
        signal: run.budget.operationSignal(),
      });
    } catch (cause) {
      if (run.budget.expired()) throw new Stop();
      run.errors += 1;
      logError("content_sweep.list_failed", cause);
      await recordListingFailure(db, claim);
      // A marker failure restarts this scan later and is retry work; without
      // a marker the listing itself is failing.
      if (claim.continuationToken === null) run.failed = true;
      return;
    }
    if (run.budget.expired()) throw new Stop();
    await savePage(db, claim, page.entries, page.nextToken);
  }
  const entries = claim.page ?? [];
  while (claim.pageIndex < entries.length) {
    // Leave the rest of the page for this key's next turn.
    if (current.attempts >= MAX_TURN_ATTEMPTS) return;
    await decideEntry(run, claim, entries[claim.pageIndex]!, current);
  }
  await promotePage(db, claim);
}

async function probedAbsent(run: Run, blobPrefix: string) {
  if (run.pages >= MAX_SCAN_PAGES || scanClosed(run)) throw new Stop();
  run.pages += 1;
  const page = await run.client.listBlobNamePage({
    prefix: blobPrefix,
    continuationToken: null,
    maxPageSize: 1,
    signal: run.budget.operationSignal(),
  });
  if (run.budget.expired()) throw new Stop();
  return page.names.length === 0 && page.nextToken === null;
}

/** Decides the entry at the claim's page index and moves past it. */
async function decideEntry(
  run: Run,
  claim: Claim,
  entry: DirectoryEntry,
  current: Turn,
) {
  if (scanClosed(run)) throw new Stop();
  if (await settledWithoutRead(run, claim, entry, true, current)) return;
  const retry = await findRetry(run.db, claim.key, entry.blobPrefix);
  if (retry && !retry.due) {
    // Already deferred with its own schedule: durable work exists, so the
    // page may move on without another read.
    await fenced(run.db, claim, async (tx) => {
      await markRetrySeen(tx, claim, entry.blobPrefix);
      await advanceIndex(tx, claim);
    });
    claim.pageIndex += 1;
    return;
  }
  await attempt(run, claim, entry, retry?.attempts ?? 0, true, current);
}

/**
 * A stored session is the SQL pass's to expire, and one under an intent is
 * already being deleted; neither needs a read.
 */
async function settledWithoutRead(
  run: Run,
  claim: Claim,
  entry: DirectoryEntry,
  advance: boolean,
  current: Turn,
) {
  const settled = await settleWithoutRead(run.db, claim, entry, advance);
  if (settled === "mismatch")
    await attempt(run, claim, entry, 0, advance, current, {
      kind: "defer",
      reason: "owner_mismatch",
    });
  return settled !== "unknown";
}

type Outcome =
  | { kind: "defer"; reason: RetryReason }
  | { kind: "manifest"; manifest: Manifest };

/**
 * Reads one unknown directory's manifest, never its transcript, and commits
 * its outcome under the owner lock. Every unknown directory, even an invalid
 * one, uses one of the run's and the turn's attempts.
 */
async function attempt(
  run: Run,
  claim: Claim,
  entry: DirectoryEntry,
  previousAttempts: number,
  advance: boolean,
  current: Turn,
  known?: Outcome,
) {
  if (
    run.attempts >= MAX_SWEEP_ATTEMPTS ||
    scanClosed(run) ||
    run.budget.remainingMs() < DIRECTORY_RESERVE_MS
  )
    throw new Stop();
  run.attempts += 1;
  current.attempts += 1;
  const outcome: Outcome =
    known ??
    (entry.kind === "invalid"
      ? { kind: "defer", reason: "malformed" }
      : await readDirectory(run, claim.key, entry));
  // The deadline passed during the read: commit nothing, the entry stays.
  if (run.budget.expired()) throw new Stop();
  let retention: number | null = null;
  const recorded = await fenced(
    run.db,
    claim,
    async (tx) => {
      // The owner is gone: nothing may be decided for it, and the key drops
      // out of the eligible set.
      if (retention === null) throw new LeaseLostError();
      let intent = false;
      if (outcome.kind === "defer") {
        await deferDirectory(
          tx,
          claim,
          entry,
          outcome.reason,
          previousAttempts,
          advance,
        );
      } else {
        intent = await decideExpiry(
          tx,
          claim,
          retention,
          outcome.manifest,
          run.now,
        );
        await clearRetry(tx, claim.key, entry.blobPrefix);
      }
      if (advance) await advanceIndex(tx, claim);
      return intent;
    },
    // Owner row before progress row, as every content decision locks them,
    // so this intent and history's insert of the same session serialize.
    async (tx) => {
      retention = await lockOwner(tx, claim.key);
    },
  );
  if (advance) claim.pageIndex += 1;
  if (recorded) run.intents += 1;
}

async function readDirectory(
  run: Run,
  key: ScanKey,
  entry: Extract<DirectoryEntry, { kind: "directory" }>,
): Promise<Outcome> {
  try {
    return await readManifest(
      run.client,
      key,
      entry,
      run.budget.operationSignal(DIRECTORY_READ_MS),
    );
  } catch (cause) {
    if (cause instanceof ContentTooLargeError)
      return { kind: "defer", reason: "oversized" };
    logError("content_sweep.read_failed", cause);
    return { kind: "defer", reason: "transient" };
  }
}

/**
 * Locks the owner row and returns its current retention setting, or null when
 * the owner no longer exists. Erasure, single-session deletion and history's
 * insert take the same lock.
 */
async function lockOwner(tx: Tx, key: ScanKey): Promise<number | null> {
  if (key.ownerKind === "playground") {
    const [grant] = await tx
      .select({
        provider: playgroundGrants.provider,
        providerAccountId: playgroundGrants.providerAccountId,
      })
      .from(playgroundGrants)
      .where(eq(playgroundGrants.keyId, key.ownerId))
      .for("update");
    if (!grant) return null;
    const [setting] = await tx
      .select({ retentionSeconds: playgroundSettings.retentionSeconds })
      .from(playgroundSettings)
      .where(
        and(
          eq(playgroundSettings.provider, grant.provider),
          eq(playgroundSettings.providerAccountId, grant.providerAccountId),
        ),
      );
    return setting?.retentionSeconds ?? PLAYGROUND_DEFAULT_RETENTION_SECONDS;
  }
  const [project] = await tx
    .select({ retentionSeconds: projects.contentRetentionSeconds })
    .from(projects)
    .where(eq(projects.id, key.ownerId))
    .for("update");
  return project ? project.retentionSeconds : null;
}

/**
 * The durable decision for an unsynced directory, rechecked under the owner
 * lock: a session history stored meanwhile is left to the SQL pass, one under
 * an intent reopens it, and otherwise an expired session gets its intent. A
 * setting raised during the read is honoured; it never extends the stored
 * promise.
 */
async function decideExpiry(
  tx: Tx,
  claim: Claim,
  retention: number,
  manifest: Manifest,
  now: Date,
): Promise<boolean> {
  const ownerId = claim.key.ownerId;
  const [known] = await tx
    .select({ sessionId: storedSessions.sessionId })
    .from(storedSessions)
    .where(eq(storedSessions.sessionId, manifest.session_id));
  if (known) return false;
  if (await tombstoned(tx, ownerId, manifest.session_id)) {
    await reopenIntent(tx, ownerId, manifest.session_id);
    return false;
  }
  const effective = Math.min(manifest.retention_seconds, retention);
  const expiresAt = new Date(manifest.started_utc).valueOf() + effective * 1000;
  if (effective !== 0 && expiresAt > now.valueOf()) return false;
  return (await recordOwnerDeletion(tx, ownerId, manifest.session_id, now)) > 0;
}

/**
 * Re-reads every eligible key after the work. An owner counts as scanned only
 * when each of its eligible tiers finished a traversal with no page or marker
 * left, no lease, no restart pending and nothing deferred. Null when the scan
 * tables cannot be read.
 */
async function summarize(run: Run) {
  try {
    const owners = (await run.db.execute(sql`${keysSql}
      select bool_and(p.owner_id is not null
          and (p.lease_until is null or p.lease_until <= clock_timestamp())
          and not p.restart_required and p.completed_at is not null
          and p.page_entries is null and p.continuation_token is null
          and not exists (select 1 from content_scan_retry r
            where r.purpose = p.purpose and r.storage_identity = p.storage_identity
              and r.owner_kind = p.owner_kind and r.owner_id = p.owner_id
              and r.tier = p.tier)) as done
      from keys k ${progressJoin(run.identity)}
      group by k.owner_kind, k.owner_id`)) as { rows: { done: boolean }[] };
    const [deferred] = (
      (await run.db.execute(sql`
        select count(*)::integer as count from content_scan_retry
        where purpose = 'retention' and storage_identity = ${run.identity}`)) as {
        rows: { count: number }[];
      }
    ).rows;
    const scanned = owners.rows.filter((row) => row.done).length;
    return {
      scanned,
      pending: owners.rows.length - scanned,
      deferred: deferred?.count ?? 0,
    };
  } catch (cause) {
    run.errors += 1;
    logError("content_sweep.summary_failed", cause);
    return null;
  }
}

function logError(event: string, cause: unknown) {
  // The error type only: blob names and markers carry key ids.
  console.error(
    `${event} error=${cause instanceof Error ? cause.name : "unknown"}`,
  );
}
