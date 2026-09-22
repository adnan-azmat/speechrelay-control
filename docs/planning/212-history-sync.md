# Draft central issue: persist bounded history synchronization progress

**Publication:** reviewed central specification, 2026-09-22.
**Status:** ready after main design/security review; live storage activation remains held.
**Labels to apply centrally:** `repo:speechrelay-control`, `P2`, `status:ready`.

## Outcome and authority

A caller with more than 500 directories can discover later sessions across
bounded requests without skipped directories, false completion or resurrected
content. This is #109 growth follow-up and #47/#99 continuation work, not a new
#93 release gate. Preserve #107's storage hold. Completing #212 does not
independently authorize implementation, migration or storage activation.

The reviewed [continuation design](../designs/history-continuation.md) is the
normative implementation specification, including its exact SQL. Attach its
reviewed revision to this issue when publishing. Implement that revision;
changes to its schema or resume semantics require explicit engineering review,
not an implementer's guess. No worker, infrastructure, legal or billing work.

## Owned implementation scope

Edit the existing content adapter, session sync, deletion commit helpers and
session deletion path; add a small shared scan-progress module. Edit
`src/db/schema.ts` and generate one additive migration with its journal and
snapshot. Update `src/lib/dashboard/types.ts`, `src/lib/dashboard/data.ts`,
`src/app/dashboard/requests.ts`, `src/app/dashboard/history-panel.tsx` and
`src/app/api/sessions/route.ts` only as needed for the result contract. Preserve
#206/#207 request/recovery work. Locate all API consumers before rollout; main
coordinates consumers outside this repository. No new browser suite.

Reconcile the existing `^12.33.0` storage-blob and `^4.13.2` identity declarations
with the repository exact-pin rule using the already resolved versions, without
an SDK upgrade. Installed declarations inspected for #212 are storage-blob
12.33.0 and core-paging 1.7.0. Never infer marker semantics from a session ID.

## Decided implementation

- Add `content_scan_progress` and `content_scan_retry` exactly as the design's
  SQL specifies: progress primary key is
  `(purpose, storage_identity, owner_kind, owner_id, tier)`;
  retry primary key adds `blob_prefix`, with cascading FK to
  progress. Purposes history/retention share the schema but never the cursor.
  Persist generation, opaque input marker, whole page JSON, next marker, index,
  completion/cooldown, scheduling timestamps and fenced UUID lease. No changes
  to existing stored sessions, grants, plans or key-record schema.
- Implement `listSessionDirectoryPage` and `listBlobNamePage` with the design's
  request/response types and exactly one SDK page per call; max size 25. Pass
  abort signals to properties, conditional bounded downloads and deletes too.
  Empty entries plus a next token is partial enumeration, not EOF. Preserve
  invalid directory entries for explicit classification.
- Use SQL-derived authorized eligible keys, at most 12 claims/pages, 25 unknown
  attempts and 25 inserts per history request, under a shared 10-second budget.
  At most one new page per claim. Rotate served owners and tiers. Retain the
  page and exact unprocessed index when any cap/deadline is reached.
- Claim for 60 seconds with atomic conditional update. Fenced commits require
  matching lease and unexpired DB time; no Blob call inside a SQL transaction.
  Commit a directory decision and index together. Promote the page marker only
  after every entry has a durable disposition. Release on every exit.
- Missing/malformed/oversized/mismatched/transient entries create durable retry
  rows before their page position advances. Apply the design's retry scheduling
  and absence verification; no attempt limit discards work. Known/deleted rows
  are never downloaded. Keep both ordinary enumeration and retry work moving.
- EOF starts a 60-second cooldown, then wraps from null. Recover a failed
  marker on the next due invocation by resetting its scan, preserving retries;
  never classify a generic listing failure as an empty prefix.
- Serialize insert and deletion decisions on the grant/project owner row;
  recheck authorization, retention and both owner/session tombstones at commit.
  Do not upsert stored content. A seen late upload reopens the deletion intent
  while staying hidden. Remove blobs before removing grants; preserve the anti-abuse ledger.
- Clean at most 100 obsolete/unleased metadata rows per invocation; idle TTL is
  90 days. Never clean content tombstones/intents as cursor maintenance.
- Bound history's existing deletion retry through shared page/deadline helpers;
  it must not consume all discovery page capacity on every request.

The exact result is:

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

Use the design's all-eligible-scans completion predicate, committed-insert
counts, reason precedence and 1..3600 retry hint. Keep SQL `next_cursor`
independent. Add `sync_progress` to API JSON; legacy `sync` maps partial to
failed so old consumers cannot assert empty. Update consumers first, including
unknown/absent sync_progress fallback, then producer. Use the design's explicit
Check again copy and preserve rows on failure. No automatic retry storm. Do not
change the current storage-unavailable state or CONTENT_STORAGE_LIVE.

## Migration, compatibility and rollback

Use the next unallocated migration number. Generate schema SQL, journal and
snapshot together; verify against a populated pre-migration PGlite database.
Only CREATE TABLE/INDEX operations are required; no content backfill, changed
NOT NULL column, destructive migration or account identifier copied into
progress. Existing `content_sweep_state` remains byte-for-byte compatible.

Order: additive schema, compatible consumers, then new producer/helpers. An
absent schema fails closed without taking away already stored SQL history.
Old binaries ignore new tables. Drain old requests before asserting the new
lock/no-resurrection guarantees; rolling compatibility is not equivalent to
old writers participating in the new protocol. Main handles real migration and
deployment authorization. Roll back binaries retaining new tables; recovery
clears only progress/retry metadata with callers drained before re-enabling.
Never roll back tombstones or intents. Retention follow-up reuses this migration.

## Independently verifiable acceptance tests

Use actual existing application functions, PGlite and injected fake page clients;
assert persisted rows and markers, not only method call counts. Port the #212
scratch harness into concise regression tests. Before the fix its symptom
assertions pass; invert those assertions to express the fixed contract and show
that the original code fails them. No simulated replacement algorithm.

1. 501+ directories with 500 known reach later content across bounded calls.
   Thirty unknown yields partial at 25 and subsequently reaches complete.
2. Hit the cap with every next-entry kind: known, valid unknown, malformed,
   oversized, missing and transient. Durable page index never crosses
   unfinished work; 25 invalid candidates cannot starve a valid later one.
3. Empty page with marker, multiple pages, empty final page and late content
   before/after the previous lexical position all behave correctly on wrap.
4. Inject failure before page save, during decision transaction, after last
   entry, during marker promotion and after EOF. Assert at-least-once recovery
   and no duplicate insert or lost retry. Expired/stolen lease cannot commit.
5. Concurrent calls claim different eligible work or report busy. Persistent
   failure on one owner does not prevent later owners/tiers from progressing.
   Marker error restarts only its scan and does not delete retry work.
6. Two real seeded accounts/organizations establish exact authorized prefixes.
   Remove membership mid-read; erase owner or create session intent mid-read;
   assert no insertion. Deleted and completed-intent sessions cannot resurrect
   after wrap, retries, crashes, setting changes or late upload.
7. Abort during list/properties/download, size growth after properties, oversized
   page and malformed persisted page all retain safe progress. No token/path or
   raw exception appears in response/logs. No calls start after budget expiry.
8. Additive migration accepts populated old schema; old queries still work;
   missing migration fails closed; metadata cleanup/restart preserves tombstones.
9. API old/new consumer combinations, partial-empty vs complete-empty, SQL
   pagination independent of scan state, failure after committed insertion,
   disabled storage, and repeated Check again all have honest results.

Run focused `pnpm exec vitest run` for changed behaviour, formatting, lint and
typecheck. Main runs full integration/build and rendered 375/768/1440px plus
keyboard/focus checks before acceptance. No sleeps, network or skipped tests in
the fast tier. SDK fake proof does not satisfy #107 live storage/OAuth gates.
Attach reviewed diff, exact commands/results, migration compatibility evidence,
consumer inventory and any remaining uncertainty to the central issue.

## Execution and completion requirements

Complexity: large, security/data-integrity sensitive; assign a capable backend
implementer with explicit checkpoint review of the adapter/schema before consumers.
Use the repository reviewer and security-reviewer definitions; the main agent
performs a separate final pass. Do not treat a low-effort model's self-report as
acceptance. No serving or Azure arrangement change.

Commands from speechrelay-control: `pnpm format:check`, `pnpm lint`,
`pnpm typecheck`, `pnpm test`, `DATABASE_URL=postgresql://replace-me pnpm build`,
`pnpm text-hygiene`, `pnpm check-bundle`. Focused tests use `pnpm exec vitest run`
with the changed sync/retention/deletion test paths. Record exact paths and counts.
For any history UI change use `.agents/skills/speechrelay-ui/SKILL.md` in the
workspace (flow planning, copy clarity, failure states, responsive adaptation,
screenshot critique) and vendored DESIGN_PRINCIPLES.md. Preserve current layout;
place partial progress notice above existing rows and the Check again action
after its explanation, never replacing loaded rows with an empty state. Show
loading/partial/complete-empty/failure/expired-auth/storage-off at 375/768/1440;
keyboard Check again must retain focus, disable during its one in-flight request,
and announce completion via the existing status region. No automatic polling.
Attach SHA, migration replay, negative/concurrency assertions, exact commands,
review findings, three-width UI evidence where changed, deployment state and
remaining live gates. No final SHA exists for the current uncommitted design.

Central issue: https://github.com/adnan-azmat/speechrelay/issues/215
