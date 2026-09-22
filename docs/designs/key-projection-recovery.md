# Key projection recovery discovery (#213)

Status: proposed; blocked on independent security/data-integrity review. No
implementation, migration, API activation or deployment is authorized. Main
reviews and publishes the bounded drafts. API_ACCESS_PLAN_CODES remains empty;
#93's release bar and the later commercial-readiness milestone are unchanged.

## Evidence and current behaviour

Inspected HEAD `3b1ba2ee09208dd3624e483d1ece136e219025b5` on 2026-09-22,
including the supplied dirty #206/#207 and proposed #212 documents. Those
changes were preserved. The supplied central snapshot has no comments. Live
comments were not fetched under this lane's no-network instruction.

Sources: API issuance and revoke routes, playground token route,
`src/lib/playground-ledger.ts`, `src/lib/account-deletion.ts`,
`src/lib/keystore/{record,file-store,table-store}.ts`, schema and migration
journal. Core DECISIONS preserves shared-record coupling and the 2026-09-06
playground commit-before-put decision. Later #154 release semantics in current
code supersede that decision's old statement that only settlement releases.

API issuance currently inserts ownership and calls put inside one transaction.
Store rejection rolls back SQL. A write followed by an exception or a failed
commit can leave an unrevoked store record without ownership. There is no
persisted repair intent. Each repeated request generates another key. The
commercial gate currently prevents this route from issuing in the application.

Playground commits api_keys and a pending grant before put, then updates the
grant to active. Both pending and active reserve the unspent quota until expiry.
Failed initial SQL commit causes no put. Failed put or active update leaves the
reservation committed. Expired zero-audio grants become released; later observed
usage can change released to settled. Consumption is cumulative and settled by
maximum, never reset or summed across observations. Null quota is unlimited,
not zero. Expiry prevents new admission, not continuation of an admitted session.

Account deletion locks the user and commits a marker, then rereads its SQL scope
and revokes keys before content cleanup. API issuance takes the same user lock.
Playground's subsequent put is outside that lock: deletion can revoke a pending
grant and mark its SQL key revoked before the outstanding put makes it live.
Finalization checks SQL revocation and content intents, not the projected record.
An orphan absent from SQL is absent from that deletion inventory.

## Existing store capabilities and limits

| Operation | File store                                              | Table store                                                      |
| --------- | ------------------------------------------------------- | ---------------------------------------------------------------- |
| put       | Replace record by key id                                | Upsert with Replace                                              |
| revoke    | Set timestamp if found and unrevoked; absent is a no-op | Upsert timestamp using Merge; absent creates a partial tombstone |
| list      | Read entire file                                        | Enumerate apikey partition into an array                         |

There is no application lookup, delete, pagination, conditional creation,
compare-and-set or cancellation interface. Do not invent calls to them. Table
revocation may rewrite a timestamp on retries; file revocation preserves the
first one. Both deny once revoked, until a later put replaces that state. Table
partial tombstones may lack key_id and credential fields when listed; a scan
must classify them, not treat them as complete credentials. Table put can reset
consumption, revocation and unknown fields; worker Merge behaviour does not make
control-plane Replace safe. File mutations also drop unknown fields.

A bounded number of repairs after list is not bounded inventory: current list
has O(N) memory and enumeration cost. No latency or monetary cost was measured.
Use existing list only for explicitly finite offline/operator evidence. It is
insufficient for a production periodic reconciliation SLA. A future application
adapter needs paged inventory with bounded entries/bytes/time and a continuation
contract; #212 proposes Blob scanning and supplies no approved key-table schema
or implementation. Do not widen or edit the vendored worker verifier.

## Failure matrix

The standalone `/tmp/speechrelay-astra-20260922/repro-213.test.ts` imports actual
handlers, PGlite migration helper and FileKeyStore. It substitutes store failure
methods and transaction callbacks. API entitlement is mocked only in that test
module graph; no plan environment value or real account is enabled. Tokens remain
in process memory; fixture files contain only verifier records. Exact execution
results: 10 tests passed in 29.76 seconds (Vitest output, 2026-09-22).
This proves the listed fixture behaviours, not the proposed repair design.

| Boundary                                                            | Current outcome / reproduction                                             | Required recovery                                                            |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| API store throws before write                                       | Handler rollback, no SQL or store row; harness                             | Fail, no token; future committed intent cancels conservatively               |
| API put writes then throws                                          | Orphan, response 500 without token; harness repeats twice                  | Durable pre-write ownership; revoke uncertain attempt                        |
| Callback finishes then transaction aborts before commit             | Harness wraps real transaction callback, forces rollback after put; orphan | Precommitted intent survives                                                 |
| Actual driver COMMIT rejection or lost COMMIT acknowledgement       | **Unexecuted**; callback abort is not a COMMIT fault                       | Re-read committed intent; never publish on unknown initial commit            |
| Playground initial DB failure                                       | No put, no grant; harness                                                  | No external work until confirmed durable intent                              |
| Playground put writes then throws                                   | Pending grant and live projection; harness                                 | Keep reservation; revoke ambiguous credential, no plaintext recovery         |
| Playground activation update fails                                  | Harness leaves pending grant and live projection                           | Treat delivery unknown; retry status, never return token twice               |
| Revoke fails before write                                           | Handler rejects; SQL stays unrevoked; harness                              | Durable revoke intent, retry, no success claim                               |
| Revoke writes then throws                                           | Harness shows store revoked, SQL unrevoked, then retry repairs SQL         | Keep revoke intent; monotonic retry, never put                               |
| Repeated successful revoke                                          | File harness                                                               | Stable desired revoked state; Table timestamp need not match                 |
| Deletion marker/revoke between playground reservation and put       | Harness invokes real deletion at put boundary                              | Tombstone wins over late publication                                         |
| Completed deletion followed by delayed put                          | Harness uses real finalizer with fixture content-completion marker         | Completion waits for terminal repair, late create cannot overwrite tombstone |
| Lost response, revoke SQL failure, true concurrent DB sessions      | **Unexecuted**                                                             | Keep outcome unknown; deterministic future fault seams required              |
| Inventory missing/partial page, malformed record, unavailable store | **Unexecuted**                                                             | Unknown, no permission reconstruction or successful completion               |

Minimal remaining test seams: proxy the driver's COMMIT operation to reject
before commit and separately commit then lose acknowledgement; proxy SQL failure
after successful revocation and lost HTTP delivery; use deterministic barriers
around marker commit, publication, revoke and deletion finalization. PGlite's
serialized connection alone cannot prove independent PostgreSQL lock scheduling.
Add no sleeps, servers or skipped tests. Main must review these gaps before
calling the first acceptance criterion complete.

## Usability, delivery and ownership

A projected unrevoked/unexpired record can authenticate before the HTTP response
if someone possesses its corresponding secret. An orphan record alone exposes
salt/digest, not recoverable plaintext. A fresh failed request does not return
its generated token. This is demonstrated operational inconsistency, not proof
that an ordinary caller can exploit that orphan. Response loss after success is
different: the caller may already possess a usable token. Neither response
failure nor missing delivery acknowledgement establishes non-possession.

No token, secret, encrypted token, response body or regenerating seed is stored
in an intent, queue, log or diagnostic. Retain salt/digest only in the existing
credential record. An issuance request id is not a secret and cannot retrieve a
token. Scope idempotency to authenticated user, organization, project and surface;
store a hash of the idempotency key and a hash of normalized non-secret request
parameters. Reuse with different parameters conflicts. Concurrent duplicate
requests cannot publish two keys. After a response may have been delivered,
return operation status only. Replacement requires revoking the previous attempt
and a new explicit request id; never reconstruct or replay plaintext.

Validate membership and project ownership at intent creation and again before
publication; recheck user existence, deletion and revocation. Playground identity
continues to use its linked provider/account and its per-identity ledger lock;
a project alone does not establish ownership of a playground grant. Inventory
never establishes entitlement. A missing owner is a quarantine/revocation case,
not permission to recreate ownership or widen scopes/quota/expiry.

## Chosen recovery design (proposal)

| Approach                                 | Decision                                                                                                       |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Store first plus catch-time compensation | Reject as primary: process death, DB failure and failed compensation can lose both ownership and repair intent |
| Database first pending intent            | Recommend: confirmed ownership and cleanup intent precede any external publication                             |
| Inventory reconciliation                 | Backstop for legacy orphans and anomalies; not an atomicity or ownership substitute                            |

An outbox written in the same transaction that currently calls put does not
solve the initial failure. Instead commit key ownership plus repair intent in a
separate first transaction, **before any external mutation**. If that commit
fails or its acknowledgement is ambiguous, do not put. On later recovery query
by the unique operation id: absent means no work, present means a cancellable
attempt. If DB remains unavailable there is nothing newly published to repair.

Recommend a control-only `createOnce(record)` capability, implemented with
atomic create-if-absent and conflict-as-no-write, paired with durable revocation
tombstones for absent keys. This is a missing interface, not a current method.
Table implementation must verify installed SDK create semantics and tombstone
addressing; file implementation must retain absent-key tombstones and serialize
with creation in its supported single-process scope. Do not rely on a SQL lease
or a pre-put marker check alone: a paused request can outlive its lease and write
after deletion. A later create must conflict with the revocation tombstone.
Review worker handling of partial tombstones and concurrent consumption Merge
before accepting this interface. If compatibility cannot be proved, block
implementation; do not substitute an unconditional put retry.

### API state machine

1. Absent → prepared: in one transaction lock user, verify it exists, validate
   membership/project and marker, insert ownership and unique operation intent.
   Commit must be confirmed. Plaintext remains only in the original request.
2. Prepared → publishing: durably claim one attempt. Check authorization again.
   Only that original request may attempt createOnce. A crash before publication
   does not authorize a background worker to issue a new usable key.
3. Publishing → active: create succeeded and final SQL check still permits it.
   Commit state before returning plaintext once. Store is usable between create
   and response; prepared ownership and cleanup intent cover that interval.
4. Any ambiguity, abandoned attempt, lost eligibility or deletion → revoke_pending.
   Never retry put/create on that key as recovery. Revoke using the retained key
   id and stable desired timestamp; then record revoked after acknowledgement.
   An unknown result remains pending. Background repair only removes access.
5. Active → revoke_pending → revoked uses the same durable intent. Commit revoke
   desire before store call, then update observed completion. Desired revocation
   must not be displayed as confirmed store revocation. No automatic expiry is
   invented for API credentials.

A final SQL commit or HTTP delivery failure can leave an active credential whose
plaintext was not received; status remains honest and cannot reveal it again.
Provide explicit revoke-and-replace recovery. Finite repair batches select due
intents by next_attempt_at and stable id; bounded retries/backoff, attempt count,
and last error class persist. Exhaustion alerts and leaves access uncertain,
never silently completes or recreates a credential.

### Playground state machine

Retain reservation transaction → pending → projection → active, and the current
pending/active/settled/released allowance arithmetic. Attach the same projection
intent atomically to the pending reservation. Replace only publication transport
with createOnce and deletion fencing after review. Failure does not release the
reservation early, extend expiry, expand quota or mint a replacement grant.
Expired pending attempts are revoked/closed as projection operations while grant
settlement remains separate; late usage still changes released to settled.
An idempotency retry reports status and does not add a daily grant or token.
A genuinely new request continues through current allowance and daily gates.
Existing unlimited-account policy is preserved, not widened by repair.

### Deletion linearization and terminal state

The committed account-deletion marker is the decision point. New preparations
serialize on the user lock and refuse once it exists; user absence also refuses.
Previously prepared operations are included in deletion scope even if no grant
or key projection exists. Revocation desire outranks every issuance state.

Deletion writes durable per-key revocation intents before external calls.
Revocation creates an absent-key tombstone; delayed createOnce conflicts with it.
If create wins first, revoke follows and removes access. A marker committed while
create is in flight can briefly precede its external effect; deletion stays
pending until the tombstone is acknowledged. It must never report completion
while any publication/revocation is uncertain. The issuing request rechecks the
marker and cannot claim success after observing deletion.

Do not cascade repair rows with users, projects or api_keys. Retain minimal
key-id tombstones and outstanding operations through account removal so an old
request or repair cannot resurrect a key. Finalization requires acknowledged
revocation of every attributable key and pending attempt, plus existing content
cleanup. Existing legacy orphans need reviewed inventory disposition first.
Unknown ownership/store availability blocks completion, not just a warning.

The invariant is no usable **unrevoked projected credential** after completed
deletion. Worker verification has its existing 5-second cache; admitted sessions
can continue. This proposal does not promise immediate session termination or
change worker admission. A control-plane outage makes key data stale; it does
not stop sessions. Cache/session limitations must remain explicit in acceptance.

## Schema, rollout and rollback

Actual journal has 15 entries (idx 0–14), ending at
`0014_shocking_tony_stark`; schema-level expectations derive from journal length.
This does not measure production migration state. #212 scanner tables are only
proposed. Re-read journal immediately before generating a migration and use the
then-next-free sequence and timestamp; do not reserve 0015 or reuse #212's slot.

Recommend an additive control-only projection_operations table: opaque operation
id; unique scoped request hash; request fingerprint; surface; key id; owning
user/org/project identifiers while needed; desired action; observed state;
created/updated timestamps; next attempt; attempt count; stable revoke timestamp;
error-class enum and operation generation. Index due work and deletion ownership.
No token or record JSON payload. No cascading deletion of outstanding work.
Retain minimal terminal key-id tombstones; owner linkage retention/erasure must
be reviewed with existing deletion policy before migration approval. Existing
api_keys and playground_grants remain sources of ownership and allowance. A
backfill cannot recover unknown credential ownership from project_id alone.

Release order:

1. Review missing adapter semantics, deletion retention and remaining failure
   tests. Independent security/data-integrity approval precedes implementation.
2. Generate and replay additive migration on populated level-15 fixtures and
   the then-current journal; verify old readers and schema health. Apply only
   under separately authorized migration procedure, before consumer deployment.
3. Deploy code capable of intents, conditional creation, tombstones and deletion
   blocking while new recovery publication is disabled. Stop/drain old issuers
   before enabling the new path; mixed old unconditional put writers are unsafe.
4. Inventory known and unknown existing records without mutation. Separate API,
   playground, partial tombstones and unmanaged records. Owner/operator review
   must establish management scope before legacy-orphan revocation; never adopt
   or reissue unknown records. Verify no outstanding old writes before repair.
5. Enable bounded revoke-only repair after offline gates and authorized live
   compatibility checks. Playground transition preserves allowances. Commercial
   API access remains closed until a separate owner-authorized launch.

Rollback disables new issuance and repair claims, drains/fences outstanding
writers, and retains intents/tombstones plus a compatible revoke-only consumer.
Do not roll back to an issuer that bypasses tombstones. Do not drop additive
columns/tables or mark deletion complete to make rollback convenient. Resume
only after unknown outcomes are reconciled; application rollback cannot undo
external credential writes. No down migration is proposed.

## Diagnostics and review gates

Allow only opaque operation id, surface, action, state, attempt count, bounded
error class, elapsed duration, next retry and aggregate pending/oldest-age counts.
Restricted repair storage may hold key ids and scoped owner ids; public status
must verify current membership. Do not log tokens, salts/digests, provider ids,
emails, labels, raw SDK exceptions, connection strings, table entities or HTTP
bodies. Tests must assert their absence on every failure boundary.

Independent review must trace cross-org requests, owner deletion, late writes,
unknown commit acknowledgement, lost response, monotonic usage and old/new
consumer combinations. This lane supplies a proposal and local evidence, not
independent approval. Unexecuted matrix entries and unproved atomic create /
tombstone semantics block implementation acceptance. No visual change is made.
