# Draft central issue: resume retention scans fairly within bounded work

**Publication:** reviewed central specification, 2026-09-22.
**Status:** blocked on the shared adapter/schema from the [#215](https://github.com/adnan-azmat/speechrelay/issues/215);
main design/security review completed.
**Central labels:** `repo:speechrelay-control`, `P2`, existing blocked status.

## Outcome and boundaries

Expiration discovery reaches later pages and retries a failed owner inclusively,
without a single owner or Blob request consuming unbounded cron work. This is
#109 growth follow-up to #47/#99, not a new launch gate. #107 storage hold, #93
release bar, existing owner/project mapping, retention promises, account deletion
ordering and tombstones remain authoritative. No storage activation, production
scan, legal change, worker change or infrastructure provisioning is authorized.

Implement the reviewed [continuation design](../designs/history-continuation.md)
as the exact schema/protocol reference; attach its reviewed revision on
publication. This draft is independently testable once the shared history
prerequisite lands; it does not authorize inventing another cursor format.

## Scope and exact decisions

Edit `src/lib/retention-sweep.ts`, bounded deletion/finalization helpers in
`src/lib/content-deletion.ts` and `src/lib/account-deletion.ts`, and focused
retention/deletion tests. Reuse the shared scan-progress module and content page
adapter from history. No duplicate implementation, new queue or scheduler.
Preserve #206/#207 UI baseline and all held-storage notices.

The only schema used is the prerequisite's `content_scan_progress` and
`content_scan_retry`, exactly as specified in the design's SQL. Its progress key
is `(purpose, storage_identity, owner_kind, owner_id, tier)` with purpose
`retention`; retry adds blob_prefix and cascades only with progress. The schema
includes generation, full active page, exact index, opaque markers, completion,
next-scan time, served time and a 60-second fenced UUID lease. **No additional
migration** is required. Do not reinterpret history state or modify the legacy
`content_sweep_state` singleton for new code.

1. Retain the 200-row expired stored-session phase and shared effective-retention
   expression: minimum of stored promise/current setting, Off explicit for
   future timestamps. Tombstone row, clear content and record intent together.
2. Select eligible owner/tier keys in bounded SQL using current retention shorter
   than the tier. Do not load every grant/project or every known session. Order
   by oldest served time then full key under C collation. At most 200 claims,
   200 unknown directory attempts, and one new page per turn, subject to the
   total listing/time budget. New and failed owners remain eligible.
3. Use the same persisted page/index/marker and fenced commit order as history.
   Resume inclusively at the unprocessed entry; record or defer every directory
   before advancing. Do not persist a failed owner then select strictly after
   it. Move its served time so the next eligible owner gets a turn.
4. Read only bounded manifests; never transcripts. Require manifest session ID
   to match the directory and surface/owner to match the authorized prefix.
   Use a 64 KiB manifest cap. Treat invalid/oversized/missing/transient content
   as durable retries under the shared policy, not silent scan success.
5. Record an unsynced expiration intent and index advance in one transaction,
   with grant/project lock first, progress lock second and current retention
   rechecked. History uses the same lock before insertion, so an intent cannot
   race an insertion into resurrecting a session. Completed intent still
   suppresses history; observed late content reopens physical deletion.
6. Wrap at EOF after the chosen 60-second cooldown; new sessions, newly expired
   sessions and lowered settings are revisited. Settings raised during a read
   must be re-evaluated at commit; raising never extends the stored promise.
   Marker recovery, retry fairness and cleanup are exactly shared with history.
7. Pass the existing 50-second deadline through **all** phases, including
   SQL tombstoning, owner enumeration, listing, manifest reads, deletion and
   account finalization. Per-I/O timeout is min(5 seconds, remaining budget).
   Use cancellable SDK operations and bounded SQL statement/lock timeouts.
8. Across the entire invocation cap listing at 200 pages of at most 25 entries,
   deletion at 100 Blob deletes, selected deletion intents at 100 and account
   finalizations at 20. Share counters across helpers; do not multiply limits
   by tier or owner. Before each operation and after awaited I/O check budget.
9. Physical deletion starts from the prefix beginning on each bounded retry:
   one flat page per tier/intent turn, manifests first, then other returned
   blobs. Restarting is safe because deletion removes work. Do not advance a
   listing marker over deletions and claim a complete prefix. At/after settle
   time require all three tiers observed empty before setting completed_at.
   Otherwise leave intent pending. Do not let scan work consume the deletion
   and finalization reservations specified in the design.
10. Clean at most 100 unleased obsolete/idle progress rows per invocation with
    90-day idle TTL; owner removal clears its metadata. Never remove a deletion
    intent or stored tombstone as progress cleanup. Preserve grants until blob
    removal is complete, and preserve the anti-abuse ledger.

## Results and compatibility

Retain existing SweepResult fields for old cron consumers. Add:

```ts
type SweepProgress = {
  scanStatus: "unconfigured" | "partial" | "complete" | "failed";
  ownerTiersVisited: number;
  directoryAttempts: number;
  pagesListed: number;
  deferredDirectories: number;
  budgetExhausted: boolean;
};
```

`ownersScanned` counts distinct owners whose eligible tiers have all completed
traversals without pending retries in the current result; it is not incremented
merely for starting an owner. `ownersPending` is the eligible owner count minus
that completed count, computed in SQL. `ownerTiersVisited` counts claims actually
processed, `directoryAttempts` unknown directory reads, `pagesListed` all page
calls across phases, and deferredDirectories the current retry-row count in the
retention namespace. Complete uses the design's all-eligible predicate; partial
includes caps, unfinished pages, another lease or deferred work. Failure of
listing/SQL never becomes complete. `configured: false` gives unconfigured;
existing SQL expiration can still run. Existing errors counts failed operations;
intent/deletion/finalization counts include committed/attempted operations only.

Consumers may ignore added fields; update cron diagnostics before depending on
them. Do not claim all physical deletion is complete from scanStatus: retained
intents and account finalization have their own results. No UI page is required
by this follow-up. Any shared SyncResult change must retain the history
follow-up's exact discriminant and consumer-first ordering; no second status
vocabulary for the session API.

## Migration and rollback

Deploy only after the shared additive migration and history/helper producer.
Old apps ignore progress tables. New sweep ignores, but does not delete or
rewrite, `content_sweep_state`, so old code can still read its old shape during
rollback. Mixed versions preserve schema compatibility but cannot prove the
new concurrency guarantees: drain old sweep/sync invocations before acceptance.

Rollback binary retains new tables and all intents/tombstones. On re-enable,
clear only progress/retry metadata with callers drained, then start at null;
never seed a new marker from the old owner cursor. A missing migration returns
failed scan status, leaving current durable work available for retry. This
issue runs no production migration and no live sweep without existing separate
authorization. No receipts claiming live success from fixtures.

## Acceptance evidence

Use PGlite and actual `runRetentionSweep` plus the shared adapter, with an
injected fake page store. Port #212's failed-middle-owner and inside-owner
deadline reproductions into regressions that fail against the original code.

- More than 500 directories, with early pages already stored, eventually produce
  the correct later unsynced expiration intents across bounded invocations.
- A middle owner fails listing or manifest read; its unprocessed work retries
  inclusively when due while later owners/tiers still run. A permanently bad
  first owner never prevents finite later owners receiving service.
- Deadline expires inside listing, read, SQL lock, deletion and finalization;
  assert no subsequent I/O starts, index/intent state is recoverable, and late
  operations cannot checkpoint with an expired lease. Count global caps across
  helper boundaries, not merely per helper.
- Abort/crash at every page/entry/promotion boundary; concurrent sweep workers,
  history insertion and erasure; token invalidation; empty continuation pages;
  changed retention mid-read; mismatched IDs/surfaces/owners; malformed and
  oversized manifests. Every entry is either processed or durably retryable.
- EOF then late/new content and later time-based expiration are revisited on
  wrap. Newly shortened retention brings formerly ineligible tiers into scope.
- Unsynced expiration intent prevents history resurrection before deletion,
  after intent completion and on late upload. All stored tombstones stay hidden
  when retention is raised. Erasure grant ordering and ledger survival remain.
- Deletion spans multiple pages/tiers and its last page is not mistaken for
  empty. Interrupted manifest-first removal retries; settle-window late uploads
  reopen intents. No model/usage/other-tenant prefix is ever listed or deleted.
- Cleanup cannot remove active leases, content tombstones or intents. Old-schema
  compatibility, retained singleton and binary rollback/re-enable are exercised.
- Existing exact effective-retention and Off/future-date tests still pass.
  New counters distinguish traversal completion, partial progress and physical
  deletion completion without raw tokens/paths in errors or responses.

Run focused `pnpm exec vitest run` on retention, sync and deletion behaviour,
formatting, lint and typecheck. Main owns full integration/build verification
and queue updates. Tests remain deterministic/offline with no skips or sleeps.
Attach exact commands, persisted-state assertions, independent review and known
limits. No local fixture satisfies real Azure/OAuth/worker proof or lifts #107.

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

Central issue: https://github.com/adnan-azmat/speechrelay/issues/216
