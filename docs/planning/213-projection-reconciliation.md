# Draft: bounded projection repair and legacy inventory reconciliation

Central follow-up draft for #213; P2, repo:speechrelay-control. **Blocked on main's
independent security/data-integrity review and the reviewed intent/publication
follow-up.** Not filed, approved or authorized for live mutations.

Implement bounded revoke-only recovery from durable projection intents plus
read-only inventory diagnostics under the
[recovery design](../designs/key-projection-recovery.md). Inventory must not
silently adopt an orphan, recreate ownership or issue a credential. API access
remains closed. No commercial activation, billing, worker admission or #93
release-bar change is included.

## Bounded scope and release ordering

Current list materializes all records; capping repairs afterward is insufficient.
First specify and test an application-only paged Table inventory adapter with
continuation, entry/byte/time bounds and cancellation semantics. File mode stays
explicitly finite dev/test use. Do not invent lookup/delete on KeyStore or edit
the vendored verifier. #212 concerns Blob scanning and is only a proposed design;
its schema cannot be assumed or reused without review.

Require reviewed durable intents and monotonic creation/tombstones before
mutating recovery. Recheck journal and use next-free additive migration ordering
if a durable inventory cursor is needed. Migration precedes consumers under
separate authorization. Deploy inventory read-only first; classify legacy API,
playground, partial tombstone and unmanaged records. Unknown ownership requires
reviewed operator disposition and established store-management scope. An empty
or failed scan is never proof of no credentials.

Only after compatibility and failure tests pass may separately authorized
operations enable revoke-only repair. Rollback disables claims and retains
pending work, tombstones and a compatible cleanup consumer. Never delete repair
state or re-enable old unconditional put writers to clear a backlog.

## Acceptance and evidence

- Bound each invocation's DB selection and external work. Persist due time,
  attempts and stable operation id; fair selection prevents a repeatedly failing
  key from starving later work. Exhaustion remains pending/alerted, not success.
- Replay after crash before/after revoke and before/after state save; no replay
  puts a credential, widens policy or resets consumption. Recheck desired state
  and deletion before processing; revoked/deleting always wins.
- Inventory continuation handles malformed/partial tombstones, empty pages with
  continuation, duplicates, newly arriving entries, lost/invalid markers and
  unavailable stores. Restarting a scan cannot erase repair intent. Report
  incomplete coverage explicitly; do not infer absence from one partial page.
- Distinguish attributable known keys, project-only orphans and unmanaged keys.
  Neither project_id nor possession of a store record proves user ownership.
  Legacy disposition must not revoke another tenant's/unmanaged credential by
  guessing its owner. Unknown ownership blocks affected deletion completion.
- Preserve playground pending reservations, expiry and monotonic late usage;
  projection recovery and allowance settlement are separate. Never extend an
  expired key or use a new grant to repair the old one.
- Diagnostics expose only operation id, action/state, bounded error class,
  attempt/due time and aggregate backlog/age. Assert no token, salt/digest,
  provider account id, email, label, connection string or raw entity in logs or
  public responses; status reads verify current authorization.
- Measure fixture work counts and hard resource limits. Record live cost and
  latency as unmeasured until authorized evidence exists; no invented SLA.

Run focused offline Vitest checks and applicable format/lint/typecheck. Main
owns full integration/build and independent security/data-integrity review.
Real Table pagination, conditional creation/tombstone compatibility, worker cache
and live authorization checks remain separate gates; fakes do not discharge them.
