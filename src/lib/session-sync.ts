import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import {
  contentDeletions,
  memberships,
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
  contentOwners,
  recordOwnerDeletion,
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
  restartScan,
  savePage,
  scanPrefix,
  storageIdentity,
  trustedEntry,
  type Claim,
  type OwnerKind,
  type RetryReason,
  type ScanKey,
} from "@/lib/content-scan";
import type { SyncProgress } from "@/lib/dashboard/types";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import {
  API_DEFAULT_RETENTION_SECONDS,
  PLAYGROUND_DEFAULT_RETENTION_SECONDS,
} from "@/lib/retention";

const MAX_RETENTION_SECONDS = 7776000;
const STORED_RETENTION_CHOICES = new Set([604800, 2592000, 7776000]);

// Bounds for one history request (#215). The blob store is the only unbounded
// input, so a page view does a fixed amount of work and remembers exactly
// where it stopped; the next request resumes there instead of re-listing.
export const HISTORY_BUDGET_MS = 10_000;
export const MAX_SYNC_CLAIMS = 12;
export const MAX_SCAN_PAGES = 9;
export const MAX_DELETION_PAGES = 3;
export const MAX_SYNC_ATTEMPTS = 25;
export const MAX_SYNC_SESSIONS = 25;
export const MAX_RETRIES_PER_TURN = 5;
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
// Starting an unknown directory needs five seconds for its reads and one for
// the checkpoint that records the outcome, so a slow directory is deferred
// rather than left half-decided.
const DIRECTORY_RESERVE_MS = 6000;
const DIRECTORY_READ_MS = 5000;

export type SyncResult = SyncProgress;

/**
 * The legacy `sync` string for consumers that predate `sync_progress`. Partial
 * maps to failed, which old clients show as "could not be checked", so none
 * of them can present an unfinished check as an empty history.
 */
export function legacySync(result: SyncResult) {
  return result.status === "partial" ? "failed" : result.status;
}
export type SyncClient = Pick<ContentBlobClient, "readText" | "deleteBlob"> &
  ContentBlobPageClient;

type Manifest = {
  session_id: string;
  surface: "playground" | "api";
  project_id: string | null;
  key_id: string;
  mode: string;
  started_utc: string;
  ended_utc: string;
  audio_seconds: number;
  retention_seconds: number;
};

type Scope = {
  userId: string;
  account: { provider: string; providerAccountId: string } | null;
  identity: string;
  grantCutoff: Date;
};

class Stop extends Error {}

type Run = {
  db: Db;
  client: SyncClient;
  scope: Scope;
  budget: ScanBudget;
  pages: number;
  attempts: number;
  inserted: number;
  failed: boolean;
};

/**
 * Discovers the caller's stored sessions in bounded steps. `complete` means
 * every eligible owner and tier finished a traversal with nothing deferred;
 * anything short of that is `partial`, so an empty page never claims an empty
 * history.
 */
export async function syncSessionsForUser(
  userId: string,
  client: SyncClient | null = contentBlobClientFromEnv(),
  options: { signal?: AbortSignal } = {},
): Promise<SyncResult> {
  if (!client) return { status: "unconfigured", inserted: 0 };
  const budget = new ScanBudget(HISTORY_BUDGET_MS, options.signal);
  const run: Run = {
    db: getDb(),
    client,
    scope: undefined as unknown as Scope,
    budget,
    pages: 0,
    attempts: 0,
    inserted: 0,
    failed: false,
  };
  try {
    const account = await resolvePlaygroundAccount(run.db, userId);
    run.scope = {
      userId,
      account,
      identity: storageIdentity(),
      // Storage's 90-day retention cap means an older grant's blobs are gone.
      grantCutoff: new Date(Date.now() - MAX_RETENTION_SECONDS * 1000),
    };
    // One key per claim, re-selected each time: a key just served moves
    // behind every other due key, so all of them get a turn before any gets
    // a second one.
    for (let claims = 0; claims < MAX_SYNC_CLAIMS; claims += 1) {
      if (budget.expired()) break;
      const key = await nextDueKey(run.db, run.scope);
      if (!key) break;
      const claim = await claimScan(run.db, key);
      if (!claim) continue;
      try {
        await turn(run, claim);
      } catch (cause) {
        if (cause instanceof Stop) break;
        if (!(cause instanceof LeaseLostError)) throw cause;
      } finally {
        await releaseScan(run.db, claim);
      }
    }
    // Discovery first, so pending deletion cannot use up the time the first
    // directory needs; deletion has its own page allowance.
    const { keyIds, projectIds } = await contentOwners(run.db, userId);
    await retryDeletionsBounded(
      [...keyIds, ...projectIds],
      client,
      new Date(),
      budget,
      { intents: 20, deletes: 25, pages: MAX_DELETION_PAGES },
    );
    await cleanupScanProgress(run.db, run.scope.identity);
    if (run.failed) return { status: "failed", inserted: run.inserted };
    return await progressResult(run);
  } catch (cause) {
    // The error TYPE only. A blob path carries a key_id, and neither a
    // continuation marker nor an exception string is a safe place for one.
    logSyncError("content_sync.failed", cause);
    return { status: "failed", inserted: run.inserted };
  } finally {
    budget.dispose();
  }
}

function logSyncError(event: string, cause: unknown) {
  console.error(
    `${event} error=${cause instanceof Error ? cause.name : "unknown"}`,
  );
}

/**
 * Owner and tier keys the caller may read right now, from the source tables:
 * the account's grants within the retention cap and the projects of the
 * organizations they belong to. An erased owner is never listed again.
 * Progress rows never grant access; they are only joined.
 */
function ownersSql(scope: Scope) {
  return sql`
    with owners(owner_kind, owner_id) as (
      select 'playground'::text, g.key_id from playground_grants g
      where g.provider = ${scope.account?.provider ?? null}
        and g.provider_account_id = ${scope.account?.providerAccountId ?? null}
        and g.granted_at >= ${scope.grantCutoff}
      union all
      select 'api'::text, pr.id::text from projects pr
      join memberships m on m.organization_id = pr.organization_id
        and m.user_id = ${scope.userId}
    ), keys as (
      select o.owner_kind, o.owner_id, t.tier from owners o
      cross join (values ('7d'), ('30d'), ('90d')) t(tier)
      where not exists (select 1 from content_deletions d
        where d.owner = o.owner_id and d.session_id = '')
    )`;
}

const progressJoin = (scope: Scope) => sql`
  left join content_scan_progress p on p.purpose = 'history'
    and p.storage_identity = ${scope.identity}
    and p.owner_kind = k.owner_kind and p.owner_id = k.owner_id
    and p.tier = k.tier`;

type KeyRow = { owner_kind: OwnerKind; owner_id: string; tier: string };

function toKey(scope: Scope, row: KeyRow): ScanKey {
  return {
    purpose: "history",
    storageIdentity: scope.identity,
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
    tier: row.tier,
  };
}

/**
 * Keys with work that may start now, least recently served first, so a key
 * that keeps failing cannot hold back the owners and tiers after it.
 */
async function nextDueKey(db: Db, scope: Scope) {
  const result = (await db.execute(sql`${ownersSql(scope)}
    select k.owner_kind, k.owner_id, k.tier from keys k ${progressJoin(scope)}
    where p.owner_id is null
      or ((p.lease_until is null or p.lease_until <= clock_timestamp())
        and (p.next_scan_at <= clock_timestamp()
          or exists (select 1 from content_scan_retry r
            where r.purpose = p.purpose and r.storage_identity = p.storage_identity
              and r.owner_kind = p.owner_kind and r.owner_id = p.owner_id
              and r.tier = p.tier and r.next_attempt_at <= clock_timestamp())))
    order by p.last_served_at nulls first, k.owner_kind,
      k.owner_id collate "C", k.tier
    limit 1`)) as { rows: KeyRow[] };
  const [row] = result.rows;
  return row ? toKey(scope, row) : null;
}

/** One key's turn: due retries first, then at most one new listing page. */
async function turn(run: Run, claim: Claim) {
  const { db } = run;
  if (claim.due && claim.restartRequired) await restartScan(db, claim);
  else if (claim.due && claim.completed) await beginTraversal(db, claim);

  const remaining = MAX_SYNC_ATTEMPTS - run.attempts;
  // With one attempt left, alternate between deferred work and the page so
  // neither can starve the other across requests.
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
      // A row this code would not have written is dropped. Otherwise the
      // directory was not listed by the last completed traversal and its
      // exact prefix holds nothing: it is gone. A missing manifest alone
      // never proves that.
      await fenced(db, claim, (tx) =>
        clearRetry(tx, claim.key, retry.blobPrefix),
      );
      continue;
    }
    if (await settledWithoutRead(run, claim, entry, false)) continue;
    await attempt(run, claim, entry, retry.attempts, false);
  }

  if (!claim.due) return;
  if (claim.page === null) {
    if (run.pages >= MAX_SCAN_PAGES) throw new Stop();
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
      if (run.budget.cancelled()) throw new Stop();
      logSyncError("content_sync.list_failed", cause);
      await recordListingFailure(db, claim);
      // A marker failure restarts this scan later and is reported as retry
      // work; without a marker the listing itself is failing.
      if (claim.continuationToken === null) run.failed = true;
      return;
    }
    await savePage(db, claim, page.entries, page.nextToken);
  }
  const entries = claim.page ?? [];
  while (claim.pageIndex < entries.length) {
    const entry = entries[claim.pageIndex]!;
    await decideEntry(run, claim, entry);
  }
  await promotePage(db, claim);
}

async function probedAbsent(run: Run, blobPrefix: string) {
  if (run.pages >= MAX_SCAN_PAGES || run.budget.expired()) throw new Stop();
  run.pages += 1;
  const page = await run.client.listBlobNamePage({
    prefix: blobPrefix,
    continuationToken: null,
    maxPageSize: 1,
    signal: run.budget.operationSignal(),
  });
  return page.names.length === 0 && page.nextToken === null;
}

/** Decides the entry at the claim's page index and moves past it. */
async function decideEntry(run: Run, claim: Claim, entry: DirectoryEntry) {
  const { db } = run;
  if (run.budget.expired()) throw new Stop();
  if (await settledWithoutRead(run, claim, entry, true)) return;
  const retry = await findRetry(db, claim.key, entry.blobPrefix);
  if (retry && !retry.due) {
    // Already deferred with its own schedule: durable work exists, so the
    // page may move on without another read.
    await fenced(db, claim, async (tx) => {
      await markRetrySeen(tx, claim, entry.blobPrefix);
      await advanceIndex(tx, claim);
    });
    claim.pageIndex += 1;
    return;
  }
  await attempt(run, claim, entry, retry?.attempts ?? 0, true);
}

/**
 * Directories whose outcome SQL already decides, with no Blob read: a stored
 * session (deleted ones included) or one under a deletion intent. Content
 * seen again under a deleted row or an intent reopens that intent, so a late
 * upload is removed rather than left until lifecycle expiry. A stored session
 * that belongs to another owner is an error, never a reason to skip.
 */
async function settledWithoutRead(
  run: Run,
  claim: Claim,
  entry: DirectoryEntry,
  advance: boolean,
) {
  if (entry.kind !== "directory") return false;
  const { db } = run;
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
    if (!sameOwner) {
      await attempt(run, claim, entry, 0, advance, {
        kind: "defer",
        reason: "owner_mismatch",
      });
      return true;
    }
  } else if (!(await tombstoned(db, ownerId, entry.sessionId))) {
    return false;
  }
  await fenced(db, claim, async (tx) => {
    if (!known || known.deletedAt !== null)
      await reopenIntent(tx, ownerId, entry.sessionId);
    await clearRetry(tx, claim.key, entry.blobPrefix);
    if (advance) await advanceIndex(tx, claim);
  });
  if (advance) claim.pageIndex += 1;
  return true;
}

/**
 * Reads one unknown directory and commits its outcome. Every unknown
 * directory, even an invalid one, uses one of the request's attempts; one that
 * could be inserted also needs an insert slot. `advance` is true for the
 * active page and false for deferred work.
 */
async function attempt(
  run: Run,
  claim: Claim,
  entry: DirectoryEntry,
  previousAttempts: number,
  advance: boolean,
  known?: Outcome,
) {
  if (
    run.attempts >= MAX_SYNC_ATTEMPTS ||
    run.inserted >= MAX_SYNC_SESSIONS ||
    run.budget.remainingMs() < DIRECTORY_RESERVE_MS
  )
    throw new Stop();
  run.attempts += 1;
  const outcome: Outcome =
    known ??
    (entry.kind === "invalid"
      ? { kind: "defer", reason: "malformed" }
      : await readDirectory(run, claim.key, entry));
  if (run.budget.cancelled()) throw new Stop();
  let owner: LockedOwner | null = null;
  const inserted = await fenced(
    run.db,
    claim,
    async (tx) => {
      let insertedRow = false;
      // The owner is gone or no longer the caller's: nothing may be decided
      // for it, and the key drops out of the eligible set.
      if (!owner) throw new LeaseLostError();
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
        insertedRow = await decide(tx, claim, owner, outcome);
        await clearRetry(tx, claim.key, entry.blobPrefix);
      }
      if (advance) await advanceIndex(tx, claim);
      return insertedRow;
    },
    // Owner row before progress row, as every content decision locks them.
    async (tx) => {
      owner = await lockOwner(tx, run.scope, claim.key);
    },
  );
  if (advance) claim.pageIndex += 1;
  if (inserted) run.inserted += 1;
}

type Outcome =
  | { kind: "defer"; reason: RetryReason }
  | {
      kind: "valid";
      manifest: Manifest;
      transcript: string;
      blobPrefix: string;
    };

async function readDirectory(
  run: Run,
  key: ScanKey,
  entry: Extract<DirectoryEntry, { kind: "directory" }>,
): Promise<Outcome> {
  const signal = run.budget.operationSignal(DIRECTORY_READ_MS);
  try {
    const manifestText = await run.client.readText(
      `${entry.blobPrefix}manifest.json`,
      MAX_MANIFEST_BYTES,
      signal,
    );
    if (manifestText === null) return { kind: "defer", reason: "missing" };
    const manifest = parseManifest(manifestText);
    if (!manifest || manifest.session_id !== entry.sessionId)
      return { kind: "defer", reason: "malformed" };
    // The worker names the surface from the verified key record. A playground
    // manifest also carries its organization's Playground project for usage,
    // so project_id alone must never decide ownership (#103).
    if (
      manifest.surface !== key.ownerKind ||
      (key.ownerKind === "api" && manifest.project_id !== key.ownerId) ||
      (key.ownerKind === "playground" && manifest.key_id !== key.ownerId)
    )
      return { kind: "defer", reason: "owner_mismatch" };
    const transcript = await run.client.readText(
      `${entry.blobPrefix}transcript.jsonl`,
      MAX_TRANSCRIPT_BYTES,
      signal,
    );
    if (transcript === null) return { kind: "defer", reason: "missing" };
    return {
      kind: "valid",
      manifest,
      transcript,
      blobPrefix: entry.blobPrefix,
    };
  } catch (cause) {
    if (cause instanceof ContentTooLargeError)
      return { kind: "defer", reason: "oversized" };
    // A timeout on one directory is transient, so a slow directory cannot
    // pin its page; the request going away is not a verdict on the content.
    if (!run.budget.cancelled())
      logSyncError("content_sync.read_failed", cause);
    return { kind: "defer", reason: "transient" };
  }
}

type LockedOwner = { retentionSeconds: number };

/**
 * Locks the owner row and re-derives authorization from the source tables.
 * Erasure, single-session deletion and this insert all take the same lock, so
 * a deletion that commits first is always seen here.
 */
async function lockOwner(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  scope: Scope,
  key: ScanKey,
): Promise<LockedOwner | null> {
  if (key.ownerKind === "playground") {
    if (!scope.account) return null;
    const [grant] = await tx
      .select({ keyId: playgroundGrants.keyId })
      .from(playgroundGrants)
      .where(
        and(
          eq(playgroundGrants.keyId, key.ownerId),
          eq(playgroundGrants.provider, scope.account.provider),
          eq(
            playgroundGrants.providerAccountId,
            scope.account.providerAccountId,
          ),
          gte(playgroundGrants.grantedAt, scope.grantCutoff),
        ),
      )
      .for("update");
    if (!grant) return null;
    const [setting] = await tx
      .select({ retentionSeconds: playgroundSettings.retentionSeconds })
      .from(playgroundSettings)
      .where(
        and(
          eq(playgroundSettings.provider, scope.account.provider),
          eq(
            playgroundSettings.providerAccountId,
            scope.account.providerAccountId,
          ),
        ),
      );
    return {
      retentionSeconds:
        setting?.retentionSeconds ?? PLAYGROUND_DEFAULT_RETENTION_SECONDS,
    };
  }
  const [project] = await tx
    .select({ retentionSeconds: projects.contentRetentionSeconds })
    .from(projects)
    .where(
      and(
        eq(projects.id, key.ownerId),
        inArray(
          projects.organizationId,
          tx
            .select({ id: memberships.organizationId })
            .from(memberships)
            .where(eq(memberships.userId, scope.userId)),
        ),
      ),
    )
    .for("update");
  if (!project) return null;
  return {
    retentionSeconds: project.retentionSeconds ?? API_DEFAULT_RETENTION_SECONDS,
  };
}

async function tombstoned(
  db: Db | Parameters<Parameters<Db["transaction"]>[0]>[0],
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
async function reopenIntent(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  owner: string,
  sessionId: string,
) {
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
 * The durable decision for a readable directory, under the owner lock: insert
 * it, or record its deletion when a tombstone appeared meanwhile or its
 * retention has already run out. A conflict never updates an existing row, so
 * a deleted session cannot come back.
 */
async function decide(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  claim: Claim,
  owner: LockedOwner,
  outcome: Extract<Outcome, { kind: "valid" }>,
): Promise<boolean> {
  const { manifest } = outcome;
  const ownerId = claim.key.ownerId;
  if (await tombstoned(tx, ownerId, manifest.session_id)) {
    await reopenIntent(tx, ownerId, manifest.session_id);
    return false;
  }
  const now = new Date();
  const startedAt = new Date(manifest.started_utc);
  const effective = Math.min(
    manifest.retention_seconds,
    owner.retentionSeconds,
  );
  if (
    effective === 0 ||
    startedAt.valueOf() + effective * 1000 <= now.valueOf()
  ) {
    await recordOwnerDeletion(tx, ownerId, manifest.session_id, now);
    return false;
  }
  const playground = claim.key.ownerKind === "playground";
  const [account] = playground
    ? await tx
        .select({
          provider: playgroundGrants.provider,
          providerAccountId: playgroundGrants.providerAccountId,
        })
        .from(playgroundGrants)
        .where(eq(playgroundGrants.keyId, ownerId))
    : [];
  const rows = await tx
    .insert(storedSessions)
    .values({
      sessionId: manifest.session_id,
      surface: claim.key.ownerKind,
      keyId: manifest.key_id,
      provider: account?.provider ?? null,
      providerAccountId: account?.providerAccountId ?? null,
      projectId: playground ? null : manifest.project_id,
      mode: manifest.mode,
      startedAt,
      endedAt: new Date(manifest.ended_utc),
      audioSeconds: manifest.audio_seconds,
      audioBlobPath: `${outcome.blobPrefix}audio.wav`,
      transcriptJsonl: outcome.transcript,
      retentionSeconds: manifest.retention_seconds,
      expiresAt: new Date(
        startedAt.valueOf() + manifest.retention_seconds * 1000,
      ),
    })
    .onConflictDoNothing({ target: storedSessions.sessionId })
    .returning({ sessionId: storedSessions.sessionId });
  return rows.length === 1;
}

export function parseManifest(value: string): Manifest | null {
  try {
    const manifest = JSON.parse(value) as Partial<Manifest>;
    if (
      typeof manifest.session_id !== "string" ||
      // Manifests before schema 2 carry no surface; never guess one.
      (manifest.surface !== "playground" && manifest.surface !== "api") ||
      (manifest.project_id !== null &&
        typeof manifest.project_id !== "string") ||
      typeof manifest.key_id !== "string" ||
      typeof manifest.mode !== "string" ||
      typeof manifest.started_utc !== "string" ||
      typeof manifest.ended_utc !== "string" ||
      typeof manifest.audio_seconds !== "number" ||
      !Number.isFinite(manifest.audio_seconds) ||
      manifest.audio_seconds < 0 ||
      typeof manifest.retention_seconds !== "number" ||
      !STORED_RETENTION_CHOICES.has(manifest.retention_seconds) ||
      Number.isNaN(new Date(manifest.started_utc).valueOf()) ||
      Number.isNaN(new Date(manifest.ended_utc).valueOf())
    )
      return null;
    return manifest as Manifest;
  } catch {
    return null;
  }
}

/**
 * Re-reads every eligible key after the work: complete only when each one
 * finished a traversal with no page or marker left, no lease held elsewhere
 * and nothing deferred. Reason precedence is retry, then busy, then budget.
 */
async function progressResult(run: Run): Promise<SyncResult> {
  const result = (await run.db.execute(sql`${ownersSql(run.scope)}
    select
      p.owner_id is null as uninitialized,
      coalesce(p.lease_until > clock_timestamp(), false) as leased,
      coalesce(p.restart_required, false) as restart,
      (p.completed_at is null or p.page_entries is not null
        or p.continuation_token is not null) as unfinished,
      coalesce(p.next_scan_at <= clock_timestamp(), true) as due,
      ceil(extract(epoch from (p.lease_until - clock_timestamp())))::float8 as lease_seconds,
      ceil(extract(epoch from (p.next_scan_at - clock_timestamp())))::float8 as scan_seconds,
      (select ceil(extract(epoch from (min(r.next_attempt_at) - clock_timestamp())))::float8
        from content_scan_retry r
        where r.purpose = p.purpose and r.storage_identity = p.storage_identity
          and r.owner_kind = p.owner_kind and r.owner_id = p.owner_id
          and r.tier = p.tier) as retry_seconds
    from keys k ${progressJoin(run.scope)}`)) as {
    rows: Array<{
      uninitialized: boolean;
      leased: boolean;
      restart: boolean;
      unfinished: boolean;
      due: boolean;
      lease_seconds: number | null;
      scan_seconds: number | null;
      retry_seconds: number | null;
    }>;
  };
  let reason: "budget" | "busy" | "retry" | null = null;
  let wait = Number.POSITIVE_INFINITY;
  const rank = { budget: 0, busy: 1, retry: 2 };
  const note = (next: "budget" | "busy" | "retry", seconds: number) => {
    if (reason === null || rank[next] > rank[reason]) reason = next;
    wait = Math.min(wait, seconds);
  };
  for (const row of result.rows) {
    if (row.uninitialized) note("budget", 1);
    else if (row.leased) note("busy", row.lease_seconds ?? 1);
    else if (row.retry_seconds !== null) note("retry", row.retry_seconds);
    else if (row.restart) note("retry", row.scan_seconds ?? 1);
    else if (row.unfinished)
      note("budget", row.due ? 1 : (row.scan_seconds ?? 1));
  }
  if (reason === null) return { status: "complete", inserted: run.inserted };
  return {
    status: "partial",
    inserted: run.inserted,
    reason,
    retryAfterSeconds: Math.min(3600, Math.max(1, Math.ceil(wait))),
  };
}
