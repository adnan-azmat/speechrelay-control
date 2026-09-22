# Continuation-safe history and retention discovery (#212)

Status: engineering specification reviewed by the main agent on 2026-09-22
in a separate reviewer/security pass after the lane report. This document authorizes no implementation,
migration, storage activation or deployment. Both follow-up drafts remain P2
scale work following #109 and #47/#99. #107's owner hold and #93's release bar
are unchanged. History is ready for implementation; retention depends on its shared schema and
adapter. Implementation still requires its own security review and release gates.

## Evidence and scope

Inspected control HEAD `3b1ba2ee09208dd3624e483d1ece136e219025b5` on 2026-09-22,
including the supplied #206/#207 dirty baseline. No baseline file was edited.
The supplied central issue snapshot has no comments; live comments were not
fetched because this lane has no network authorization.

Actual code findings:

- `src/lib/content-blob.ts` returns only an array from
  `listSessionDirectories(prefix, limit?)`; it discards the service marker.
  Its element iterator stops after 500 valid directories when sync supplies
  that limit. This is an application cap, **not an Azure page-size fact**.
- `src/lib/session-sync.ts` lists each owner/tier from the beginning, then
  takes the first 25 unknown candidates. Missing, invalid and oversized content
  consume those positions without becoming known. `complete` currently means
  the bounded function returned, not that enumeration finished.
- `src/lib/retention-sweep.ts` persists the first failed owner's key, then
  selects `ownerKey > cursor`. It therefore omits that failed owner on the next
  invocation when a later owner exists. It may eventually retry after wrapping;
  this is not proof of permanent exclusion.
- The sweep checks time before an owner, not inside its directory loop. It
  lists without a limit, loads every known session for an owner, and deletion
  helpers also enumerate entire prefixes. Merely adding a directory marker
  would not make the whole cron bounded.
- `stored_sessions.session_id` is the global text primary key. Its deleted
  rows remain known. `content_deletions` has `(owner, session_id)` primary key;
  the empty session ID is an owner tombstone, including after completion.
  `content_sweep_state` has text `id` primary key, text `owner_cursor` default
  `''`, and `updated_at timestamptz`. It has no per-owner/tier state.
- `projects.id` is UUID; `playground_grants.key_id` is text and has no user FK.
  Project ownership comes from organization membership; playground ownership
  comes from provider/account plus grants. Progress must not become an alternate
  authorization source. Relevant committed SQL is `drizzle/0011_content_deletions.sql`
  and `0012_loud_darkstar.sql`; tests replay the journal through `0014`.

Offline harness: `workspace docs/planning/2026-09-22/implementation/verification/repro-212.test.ts`, run with
`pnpm exec vitest run --config /tmp/speechrelay-astra-20260922/vitest-212.config.mts`.
It imports the existing sync/sweep functions and existing PGlite migration
helper. Only Blob I/O and the deadline clock are faked; no replacement scanning
algorithm is tested. Its five assertions cover:

1. 501 directories, first 500 already in SQL: two calls insert zero, read zero
   manifests and report complete; directory 501 remains missing.
2. 30 unknown directories: first call reports complete with 25 inserts, second
   inserts five. A later arrival is found on the next call. This last case is a
   **working baseline behaviour to preserve**, not an invented current defect.
3. 25 malformed manifests before a valid 26th: two calls insert zero.
4. Owners a/b/c with b failing: b is the saved cursor and absent next pass;
   c is visited.
5. Clock crosses the 50-second deadline during listing: two manifest reads
   still happen afterward; listing received no limit. The default playground
   setting makes only the 90d tier eligible in this fixture.

These are local application reproductions, not Azure authentication, marker
stability, lifecycle, timing or deployment proof. Run results and failed harness
setup attempts are recorded in the lane report. No visual change was made.

## Installed SDK contract

The installed `@azure/storage-blob/package.json` is **12.33.0**, as resolved in
`pnpm-lock.yaml`. Contrary to the repository exact-pin rule, `package.json`
currently says `^12.33.0` (and identity says `^4.13.2`). This is baseline drift,
not silently repaired by discovery. Implementation must reconcile the pin in
its reviewed dependency scope before relying on these declarations.

Installed `dist/commonjs/ContainerClient.d.ts` declares:

```ts
listBlobsByHierarchy(delimiter: string, options?: ContainerListBlobsOptions):
  PagedAsyncIterableIterator<
    ({ kind: "prefix" } & BlobPrefix) | ({ kind: "blob" } & BlobItem),
    ContainerListBlobHierarchySegmentResponse
  >;
```

The response contains `segment.blobPrefixes?: BlobPrefix[]`,
`segment.blobItems: BlobItem[]`, and `continuationToken?: string`.
`@azure/core-paging` 1.7.0 `dist/commonjs/models.d.ts` declares
`byPage: (settings?: TPageSettings) => AsyncIterableIterator<TPage>` and
`PageSettings { continuationToken?: string; maxPageSize?: number }`.
The SDK's hierarchy example passes a response marker to
`.byPage({ continuationToken: marker, maxPageSize: 10 })`.
Use the declared `segment.blobPrefixes`, not the example's inconsistent
`response.blobPrefixes`. `ContainerClient.js:listHierarchySegments` forwards
that marker and `listBlobsByHierarchy().byPage` forwards `maxPageSize`.

`ContainerListBlobsOptions.abortSignal?: AbortSignalLike` is documented as
“to signal the request to cancel the operation.” `BlobGetPropertiesOptions`
and `BlobDownloadToBufferOptions` in `Clients.d.ts` also accept `abortSignal`.
This is cancellation support, not a guaranteed wall-clock completion bound,
rollback, snapshot isolation, or a documented token lifetime. None of those
stronger guarantees were found in the inspected declarations.

Choose this new shared adapter interface (retain old methods until all their
callers have migrated):

```ts
type BlobPageRequest = {
  prefix: string;
  continuationToken: string | null;
  maxPageSize: number; // integer 1..25, validated before I/O
  signal: AbortSignal;
};
type DirectoryEntry =
  | { kind: "directory"; sessionId: string; blobPrefix: string }
  | { kind: "invalid"; blobPrefix: string };
type DirectoryPage = {
  entries: DirectoryEntry[];
  nextToken: string | null;
};
// Exactly one iterator.next(), never an element iterator drained to a cap.
listSessionDirectoryPage(input: BlobPageRequest): Promise<DirectoryPage>;
listBlobNamePage(input: BlobPageRequest): Promise<{
  names: string[];
  nextToken: string | null;
}>;
readText(name: string, maxBytes: number, signal?: AbortSignal): Promise<string | null>;
deleteBlob(name: string, signal?: AbortSignal): Promise<void>;
```

Map all returned prefixes, including invalid percent encoding, to entries;
ignore direct blob items but still use their page's next marker. An empty entry
page with a marker is **not EOF**. Validate returned prefixes as immediate
children of the exact requested prefix; never use manifest fields to build a
path. Reject an oversized service page without committing its marker rather
than truncating it. SDK types do not specify a marker-size bound: store opaque
text, do not parse or log it. Convert only absent/empty next marker to null.

The token belongs to the exact storage account/container/prefix/delimiter and
adapter version. It is neither a session ID nor `sessions.ts`'s SQL UI cursor.
Do not expose it in HTML, JSON responses, URLs or logs. Storage identity is a
SHA-256 hex digest of the canonical JSON array
`[account, container, contentPrefix, "directory-v1"]` with effective defaults;
credentials are excluded. Derive it server-side. Changing identity creates new
progress, never reuses a token from another namespace.

Use one request AbortController, relay client disconnect, and clear timers in
finally. Proposed budgets are policy choices, not measured throughput: history
10 seconds, cron the existing 50 seconds, each Blob operation at most 5 seconds
or remaining budget, whichever is less. Pass the resulting signal to listing,
properties, downloads and deletion. Check before every operation, after return,
and before starting a SQL transaction. Do not claim `Promise.race` cancels I/O.
Before starting an unknown directory require at least six seconds remaining:
allow at most five seconds for all its Blob reads combined and reserve one
second for a fenced retry/decision checkpoint. A directory timeout is a
transient retry classification, so a persistently slow directory cannot pin
its page. If a request disconnect or SQL failure prevents that checkpoint,
leave the index unchanged and rotate the owner; no progress is promised during
perpetual disconnects or database failure. Retry work uses the same rule.
For text reads use the properties ETag as an If-Match download condition and
bounded byte count; size growth must not bypass the cap. Abort means retain
unfinished work. A late promise cannot checkpoint after losing its lease.

## Exact additive schema proposal

These tables are **design output**, not applied schema. History follow-up owns
the shared migration, Drizzle definitions, journal entry and snapshot. Retention
uses them without a second migration. Use the next free migration number at
implementation time, never assume `0015` is still free.

```sql
CREATE TABLE content_scan_progress (
  purpose text NOT NULL CHECK (purpose IN ('history', 'retention')),
  storage_identity text NOT NULL CHECK (storage_identity ~ '^[0-9a-f]{64}$'),
  owner_kind text NOT NULL CHECK (owner_kind IN ('playground', 'api')),
  owner_id text NOT NULL,
  tier text NOT NULL CHECK (tier IN ('7d', '30d', '90d')),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  continuation_token text,
  restart_required boolean NOT NULL DEFAULT false,
  page_entries jsonb,
  page_next_token text,
  page_index integer NOT NULL DEFAULT 0 CHECK (page_index >= 0),
  completed_at timestamptz,
  next_scan_at timestamptz NOT NULL DEFAULT now(),
  last_served_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (purpose, storage_identity, owner_kind, owner_id, tier),
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK (
    (page_entries IS NULL AND page_index = 0 AND page_next_token IS NULL)
    OR (page_entries IS NOT NULL AND jsonb_typeof(page_entries) = 'array'
        AND jsonb_array_length(page_entries) <= 25
        AND page_index <= jsonb_array_length(page_entries))
  )
);
CREATE INDEX content_scan_schedule ON content_scan_progress
  (purpose, storage_identity, last_served_at);
CREATE TABLE content_scan_retry (
  purpose text NOT NULL,
  storage_identity text NOT NULL,
  owner_kind text NOT NULL,
  owner_id text NOT NULL,
  tier text NOT NULL,
  blob_prefix text NOT NULL,
  session_id text,
  reason text NOT NULL CHECK (reason IN
    ('missing', 'malformed', 'oversized', 'transient', 'owner_mismatch')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_generation bigint NOT NULL,
  PRIMARY KEY (purpose, storage_identity, owner_kind, owner_id, tier, blob_prefix),
  FOREIGN KEY (purpose, storage_identity, owner_kind, owner_id, tier)
    REFERENCES content_scan_progress
    (purpose, storage_identity, owner_kind, owner_id, tier) ON DELETE CASCADE
);
CREATE INDEX content_scan_retry_due ON content_scan_retry
  (purpose, storage_identity, next_attempt_at);
```

`page_entries` contains only the DirectoryEntry array, never content or account
credentials. Validate its exact shape on read/write, including page_index within
array length and prefix ownership. Corrupt state fails closed and resets that
scan with deferred rows preserved. Polymorphic owner IDs intentionally have no
FK: enforce authorization from source tables every claim and commit, and perform
bounded cleanup described below. `page_entries = NULL` means no fetched page;
`[]` is a real fetched empty page. `continuation_token` is the input marker for
the next not-yet-fetched page and stays unchanged while a page is active.

## Scheduling, claims and checkpoint order

Exclude active leases from claim candidates; if all remaining work is leased,
return partial busy rather than repeatedly choosing the same busy row.
Only due keys with next_scan_at <= database time can start a new turn;
unfinished pages remain due unless an explicit failure backoff applies. Retry
rows due earlier than their scan cooldown also make the key eligible.
Select eligible owner/tier keys via a SQL union of grants and member projects,
left joined to progress; do not call `contentOwners` then allocate all owners.
History uses the existing 90-day grant cutoff and excludes owner tombstones;
retention uses the existing current-setting-shorter-than-tier predicate without
that cutoff. Order by `last_served_at NULLS FIRST`, then owner_kind, owner_id
using SQL `COLLATE "C"`, then tier. Take at most 12 history or 200 retention
claims per call; histories still attempt at most 25 unknown directories total.
New rows are inserted lazily with ON CONFLICT DO NOTHING. A failed claim loses
no data and consumes one claim budget; it cannot spin indefinitely.

Claim using a short transaction: insert if needed, then atomic UPDATE with
`lease_until IS NULL OR lease_until <= clock_timestamp()`, setting a random
lease_id and lease_until to database time plus 60 seconds. Return the row.
Every checkpoint mutation locks that row and verifies the exact lease_id and
unexpired lease. No lease extension: finish/release within the invocation or
let expiry permit retry. I/O happens outside SQL transactions. Always update
last_served_at when releasing, including failure; an interrupted caller is
rotated when its expired lease is next reclaimed. Concurrent tabs and cron
workers thus cannot overwrite each other's progress. Different purposes have
independent progress but share deletion serialization described below.

History permits 25 unknown candidate attempts globally; retention permits 200
globally and at most 25 per claimed turn. Within each turn, reserve up to five
of the remaining candidate attempts for due retries, oldest next_attempt_at first, prefix as tie-breaker;
use the rest for the active page. If only one budget slot remains, alternate
retry/page preference by generation parity; finite queues and repeated calls
are required for eventual service. A retry that fails moves behind other due
retries. One owner turn fetches at most one new service page. Even an empty page
with a continuation consumes a page budget. Rotate to the next eligible key
before giving this key another turn. History fetches at most 12 pages and cron
at most 200 pages per invocation, subject to earlier caps and deadline.

1. If a stored page exists, resume its exact entry/index, without re-listing it.
   Otherwise fetch one page with continuation_token. In a fenced transaction
   save its full entries and page_next_token before processing any entry.
2. For each entry, check remaining attempt and insertion allowances before
   starting. Known and tombstoned entries need only bounded SQL lookups. Every
   unknown entry, even malformed or oversized, consumes one attempt; successful
   insertion also consumes one of the 25 insertion slots. Stop before the next
   entry when either cap is exhausted, persist the unchanged index, and return
   partial. Do not fetch work speculatively across that boundary.
3. Process a directory outside SQL. In one fenced transaction, perform its
   durable decision (insert, tombstone intent, or retry upsert) and increment
   page_index. A known or tombstoned decision is rechecked in that transaction.
   A SQL failure rolls back both; the same entry is retried. Count only commits.
4. Only when page_index equals page length, in one transaction clear the page
   and set continuation_token to page_next_token. If that is null, record EOF
   completed_at, increment generation, set next_scan_at = DB time + 60 seconds
   and release. Otherwise release with immediate eligibility for the next page.
   The 60-second cooldown is a chosen request-cost bound, not a freshness SLA.
5. At the next due turn after EOF, atomically clear completed_at before fetching
   and begin again with null token. This discovers arrivals sorting before the former marker and changed previously bad content.
   Completion is a completed traversal, never a snapshot or permanent finality.

Crash before saving a fetched page re-fetches it. Crash after page save resumes
it. Crash after directory commit resumes at the following index. Crash between
last entry and page promotion safely promotes an exhausted page. Crash after
EOF starts the next generation when due. A stale lease never commits even if
its Blob request returns. Stored page snapshots avoid relying on the same page
being returned when a marker is replayed during concurrent Blob mutation.

On a marker-bearing listing error, retain all work and atomically set
restart_required = true plus next_scan_at to DB time + 60 seconds, release,
and report partial retry. On the next due attempt, atomically reset only that
scan's marker to null, clear completed_at and restart_required, and increment
generation, retaining deferred rows. This flag makes recovery survive a crash.
Apply this to any marker-bearing error rather than guessing Azure's invalid
marker error code; auth/outage failures are still surfaced, never treated as
empty. A null-marker failure remains failed/partial and backs off. Do not loop
through reset/retry in the same invocation. Repeated invalidation cannot prove
progress to EOF; report this limitation, not a false completion guarantee.

## Directory decisions and no resurrection

| Directory outcome                           | Atomic durable action before index advances                                                                             | Later service                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Already stored, including deleted           | Check global ID and scoped owner; do not download or overwrite                                                          | None; mismatched owner is an error, not authority to read another tenant |
| Valid unknown                               | Validate session ID, surface, owner, dates, finite nonnegative durations, retention enum; insert ON CONFLICT DO NOTHING | Conflict never updates a tombstone                                       |
| Missing manifest/transcript                 | Retry row, reason missing                                                                                               | Recheck after 60 seconds                                                 |
| Malformed directory/manifest                | Retry row, reason malformed                                                                                             | Recheck after one hour; later entries still run                          |
| Oversized text                              | Retry row, reason oversized; no content saved                                                                           | Recheck after one hour                                                   |
| Owner/session mismatch                      | Retry row, reason owner_mismatch; never derive paths from manifest                                                      | Recheck after one hour                                                   |
| Transient read failure                      | Retry row, reason transient                                                                                             | Exponential 60-second backoff, doubling to a one-hour ceiling            |
| Aborted before classification or failed SQL | No index movement                                                                                                       | Resume this exact entry                                                  |
| Owner or session deletion intent            | Suppress insert even if intent completed; discard this directory's retries                                              | Existing deletion mechanism owns removal                                 |

Retry upsert preserves first_seen_at and existing later next_attempt_at when a
wrap sees it again. A not-yet-due retry can advance the page because durable
work already exists; it must not consume another read. Successful retry removes
its row in the same insert/decision transaction; processing a retry does not
advance the active page index. Every observed deferred entry updates
last_seen_generation to the currently enumerated generation. At EOF generation
increments, so absence cleanup compares against the just-completed value,
not the newly incremented value. Store bounded reason codes,
not exception messages. There is no retry-attempt exhaustion that drops work.

Within the same five-retry-per-turn allowance, a retry not seen in a newly completed generation is removed only after an exact
prefix page probe confirms no blob exists; charge that probe to the page budget.
A 404 manifest alone does not prove the directory is gone. Invalid directories
may remain quarantined indefinitely while they exist, but cannot pin enumeration.
Permanent bad content means partial with pending count, not a confirmed empty
history. The design does not promise all content can be ingested.

Serialize all content decisions, including existing single-session deletion,
erasure and unsynced retention intent creation, using the same owning grant or
project row lock. Lock order: owner row, progress row (when present), stored row,
then intent. Use exclusive owner locks for these short commit transactions;
recheck current membership/account mapping and both owner/session tombstones
inside them. This extends the current playground erasure/grant lock pattern to
API owners and unsynced session intents. A missing owner forbids insertion.
Do not keep these locks across Blob I/O. Recheck current retention and expiry
before inserting: expired content goes through a deletion intent, not history.

Completed deletion intents and stored tombstones are never garbage-collected by
scan cleanup. A late upload under a tombstone is suppressed; when observed,
reopen its completed intent (`completed_at = NULL`) in the same transaction,
without shortening settle_after, so physical removal is retried too. Preserve
account-deletion ordering: remove blobs before grants, retain the anti-abuse
ledger. Do not change worker records, legal promises or storage permissions.

## Retention, fairness and cleanup

Retention uses the same per-owner/tier page snapshot and retry protocol; it
records expiration intents instead of downloading transcripts. A valid unsynced
manifest must also match the directory session ID (the current sweep does not
check that). Calculate effective retention from the stored promise and current
setting, with Off explicit even for future timestamps. Revalidate at commit.
Known rows are queried only for this page, not loaded wholesale. Keep the
existing bounded 200-row expired-SQL pass and its shared visibility expression.

There is no replacement single exclusive owner cursor. A failed owner/tier stays
eligible with its exact page and deferred rows, and participates inclusively
when due. Its last_served_at moves so a bad owner cannot pin later owners. The
legacy singleton is ignored by new code, kept untouched for old binaries.
Fairness holds for a finite eligible set, finite per-directory work, usable
markers and repeated invocations; it is not a latency SLA or a guarantee under
unbounded new arrivals, perpetual outages or no further page visits.

Bound every cron phase. Before SQL tombstoning, claims, retries and finalization,
check the same deadline; use transaction-local statement_timeout and lock_timeout
bounded by remaining time. Finalize at most 20 pending accounts per call in
oldest-request order and check time between them. Deletion retries retain the
existing intent table and at most 100 selected intents, but share a total cap of
100 Blob deletes and 200 listing pages across the entire invocation, including
scan/probe pages. List one flat page of at most 25, delete its manifests before
other returned names, then stop/retry from the prefix beginning; deletion itself
makes progress without fragile markers over a mutating prefix. Rotate tiers
within each intent attempt, one page per tier, before taking another intent.
Never mark complete from a nonempty page; require empty probes of all three
tiers at/after settle_after. A partial attempt stays pending. Select intents by last_attempt_at NULLS FIRST,
then requested_at and the full intent key; update last_attempt_at even for
partial/failed attempts, so a failed early intent cannot starve later ones.
Apply the same
bounded helpers to sync-on-view's deletion retry (20 intents, at most 25 deletes
and 12 total pages within its 10 seconds). Reserve history listing capacity
as at most three deletion pages and nine scan/probe pages (12 total), so pending deletion cannot permanently starve discovery.
Run history discovery before its bounded deletion retry so deletion cannot
consume the time needed for the first directory attempt.
For cron reserve at most 160 scan/probe pages and 40 deletion pages (200 total);
stop starting scan work after 35 seconds, start account finalization by second
48, and keep the absolute 50-second deadline. Unused reservations need not be
spent. These are chosen bounds, not measured completion guarantees.
Budgets are shared, not per helper.
This cannot promise hard runtime preemption of the SDK or database.

Every invocation may clean at most 100 unleased progress rows, ordered by
updated_at then full primary key. Remove rows whose owner no longer exists or
whose namespace is obsolete, or unused rows with updated_at older than 90 days.
Deleting state cascades only its retry metadata; returning owners restart from
null. Never delete an active lease. Eligibility changes alone do not erase
state immediately; recheck at claim and allow TTL cleanup. Owner deletion
explicitly deletes its progress in the owner-removal transaction. No tombstone
or deletion intent is removed. The 90-day metadata TTL bounds idle checkpoint
retention, not content retention; active malformed retry rows persist until
resolved/absent or owner cleanup, with counts observable but no raw paths logged.

## Result contract and consumers

```ts
type SyncResult =
  | { status: "unconfigured"; inserted: 0 }
  | { status: "failed"; inserted: number }
  | {
      status: "partial";
      inserted: number;
      reason: "budget" | "busy" | "retry";
      retryAfterSeconds: number;
    }
  | { status: "complete"; inserted: number };
```

Failed means a storage/SQL failure prevents a trustworthy progress result;
inserted counts prior committed inserts, never resets to zero after an error.
Partial means remaining work, another lease, a cap/deadline, or deferred content.
Reason precedence is retry, busy, budget. RetryAfterSeconds is 1..3600 from the
next eligible due time, or 1 for immediately available work. Complete requires
all currently eligible owner/tier rows to have completed a traversal, no active
page or non-null marker, no lease held by another caller, no pending retry, and
no eligible row still needing initialization. A future next_scan_at cooldown
alone does not invalidate a completed traversal. Zero eligible owners is a
complete empty scope. Re-evaluate with server-side authorization before returning.
Membership changes or arrivals afterward require another traversal. These
conditions deliberately prefer partial over overstating completeness on a large
or continuously changing account.

`GET /api/sessions` keeps `sessions`, `next_cursor` and the string `sync`; add
`sync_progress: SyncResult`. `next_cursor` continues to page SQL history only.
Deploy consumers first (`dashboard/types.ts`, data loader, request parser,
history-panel and every external sessions consumer found by main), accepting
both old payloads and the new discriminant. Legacy complete cannot prove a full
scan; until the producer is upgraded, an absent sync_progress is treated as
unconfirmed by new consumers. Then deploy producer. An old consumer must receive
legacy `sync: "failed"` for new partial results while `sync_progress` carries
partial: this uses its existing unavailable state and cannot assert emptiness.
For complete/unconfigured/failed, legacy sync matches status. Remove this mapping
only in a separately coordinated contract revision, not this follow-up.

When storage is live, partial with no rows says “Session history is still being
checked. Check again to look for more sessions.” With rows: “Showing sessions
found so far. Check again to look for more.” Provide an explicit Check again
control, disabled only while its request runs; no unbounded automatic polling.
Retry reason says “Some sessions could not be checked. Try again later.” Keep
visible rows on failure. Only new complete plus empty SQL page may show the
confirmed empty state. SQL pagination remains independently usable. While
CONTENT_STORAGE_LIVE is false preserve the current storage-unavailable notice;
this design does not enable storage. Use existing Transcript tokens and polite
status announcements. Implementation needs rendered keyboard/focus and
375/768/1440px evidence; discovery needs no screenshots.

## Rollout and review gates

Apply additive migration first; old code ignores both new tables. Deploy
consumer compatibility next, then history producer and shared helpers, then
retention producer. Old sweep may still run during a rolling deployment but
cannot mutate new checkpoints; intents remain idempotent. Drain old workers
before claiming new no-resurrection/boundedness guarantees: old sync does not
participate in the new project/intent lock protocol. New code must fail closed
if tables are absent, report unavailable history, and let existing SQL history
remain readable. Do not silently fall back to the broken complete result.

Rollback binaries without dropping tables. Old writers retain their known
limitations, so rollback is not proof of continuation or race safety. On
re-enabling new code after rollback, clear progress/retry metadata in a reviewed
maintenance transaction with callers drained, or wait for metadata TTL; choose
explicit clearing to avoid relying on stale progress. Tombstones and intents
remain untouched. No production migration is authorized by this document.

The reviewer must trace index 24/25, a crash at each transaction boundary,
lease expiry during download, a failed middle owner, membership removal, erased
owner late upload, conflicting session IDs, invalid markers, missing transcript,
and a new lexically earlier directory after EOF. Main must independently review
security and data integrity before publishing implementation issues. Local
self-review is not that approval. Live marker error codes/lifetime, real Azure
cancellation latency and any throughput/freshness claim remain unverified under
#107; correctness must not rely on guesses about them.
