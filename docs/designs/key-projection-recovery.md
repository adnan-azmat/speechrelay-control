# Key projection recovery discovery (#213)

Status: discovery reviewed; implementation remains blocked by the concrete gates
in the final section. No recovery implementation, migration, API activation or
deployment is authorized. Main publishes the bounded discovery results. API_ACCESS_PLAN_CODES remains empty;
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

## Original failure matrix (historical; updated by follow-through below)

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

At the original review, remaining test seams were: proxy the driver's COMMIT operation to reject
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

## Follow-through review — 2026-09-22

Rechecked control `bc3d92f`, current #213/#217/#218 comments and owned-path
history. Durable workspace evidence now lives in
`docs/planning/2026-09-22/follow-through/`. From control, run:

```sh
pnpm exec vitest run --config ../docs/planning/2026-09-22/follow-through/vitest-213.config.mts
```

Sixteen actual-handler tests passed in 24.20 seconds after adding assertions
that generated tokens/secrets are absent from fixture records and captured logs. Four new cases intercept
PGlite's actual simple-query COMMIT protocol message: either execute ROLLBACK
instead and reject, or execute COMMIT then discard its acknowledgement. This is
an offline driver-boundary fault, not a network disconnect or independent
PostgreSQL connection test. API returns 500 without a token in both cases;
the projection remains live, with SQL ownership only after lost acknowledgement.
Playground never publishes after either initial-commit fault; lost acknowledgement
leaves its reservation committed. Additional cases prove SQL failure after
successful revoke is repaired by retry, and discarding a successful response
does not undo ownership or projection. Response discard does not establish what
bytes a real client received.

### Concrete adapter contract

Installed `@azure/data-tables` 13.3.2 `TableClient.createEntity` calls
`insertEntity`, not upsert. Azure's [Insert Entity contract](https://learn.microsoft.com/en-us/rest/api/storageservices/insert-entity)
and [TableClient API](https://learn.microsoft.com/en-us/javascript/api/%40azure/data-tables/tableclient)
support create-only publication at the existing apikey partition/key address.
The future application adapter exposes createOnce with created, conflict or
unknown outcomes. An existing entity is always conflict, even if identical.
SDK retry after a lost acknowledgement can turn success into conflict; never
interpret conflict as permission to return plaintext or retry Replace.
Ambiguous attempts transition to revocation.

**Partial tombstones are incompatible with the worker parser.** Current Table
revoke can create only an address and revoked_at, but worker `_decode` requires
key_id, label, created_at, salt and digest. `tombstone-213.py` imports the
unmodified vendored verifier and demonstrates KeyError. A complete inert record
denies verification, remains listable, and survives worker consumption rewrite
with revocation intact. The script uses Python 3.10+, temporary files and fixed
non-secret fixture values; no inference model is loaded.

Specify absent-key revocation as create inert record, then Merge revocation on
conflict, never full-record upsert. The inert record has key_id, empty label,
created_at and revoked_at in contract timestamp format, null last_used_at,
quota 0, consumed 0, expiry at the revocation timestamp, empty scopes, null
project_id and fixed zero salt/digest of their normal lengths. These are inert
parser fields, not recovered credentials. Existing records receive only the
revoked_at Merge; preserve consumption, quota, expiry, attribution, verifier
material and unknown fields. A failed/ambiguous Merge remains revoke_pending.
Partial/malformed legacy records require explicit bounded repair, not a claim
that they are compatible.

Creation first means revoke's insert conflicts and its Merge denies the record.
Revocation first means create conflicts with the inert record. Worker consumption
Merge changes consumption only; it cannot remove revoked_at. This is a source
and protocol analysis, not a real Azure concurrency measurement. File support
needs the same complete tombstone and a shared serialization boundary. The JS
instance-local mutex is unsafe with multiple instances/processes or concurrent
Python flock writers; restrict it to one application instance in offline tests
until a common lock exists. Do not claim production file-backend fencing.

### Terminal metadata and deletion

Keep owner linkage while necessary for content cleanup, allowance settlement and
projection revocation. At finalization, erase user/org/project links, request
fingerprint and scoped idempotency hash from terminal projection operations;
terminal operation rows may be removed if the external key tombstone is the
durable fence. Never delete unresolved operations or their cleanup mappings.
Minimal tombstones contain random key ids and inert parser fields, without
account/provider identity or labels. Existing projected verifier material and
attribution cannot be compacted until admitted-session accounting no longer
needs them. Such compaction needs a separate conditional-update design; the
initial implementation must not reset late consumption with replacement.

No finite tombstone TTL follows from playground expiry: paused publication can
resume later and API keys have no default expiry. Retain fences until old
writers are provably drained and ids cannot be reused. Any changed retention
policy still needs existing legal review; this discovery publishes no retention
promise. Anti-abuse ledger and content-before-grant ordering remain unchanged.

### Original security/data-integrity review disposition (superseded below)

The review traced prepare, unknown commit, publication, revoke, deletion and
late consumption using the repository reviewer checklists. Precommitted ownership
is necessary; unconditional replay and partial tombstones are rejected. No
production handler, schema, entitlement, route or verifier changed. No secret
recovery or exploit is claimed.

Acceptance is partial: write/commit/revoke/response boundaries now have offline
outcomes and specified unknown states. Adapter interfaces are concrete, but
application implementation and independent-connection scheduling are unproved.
Inventory partial-page/malformed/unavailable-store cases remain unexecuted.
#217 stays blocked pending deterministic adapter interleavings and two-client
PostgreSQL scheduling evidence; #218 also needs bounded key inventory (the Blob
proposal does not provide it). The next discovery step includes actual-adapter and actual-handler scheduling
tests and no-secret assertions across every diagnostic boundary. No owner answer is
needed for this engineering investigation; no live store, deletion, migration
or activation is authorized here.

Additional follow-through evidence: `adapter-213.cjs` checks six orderings in a
protocol model (absent/existing record, create interleaved with revoke insert and
Merge), preserving revocation, consumption and an unknown field. This is not an
application-adapter test. `locking-213.cjs` uses two independent connections to a
disposable local PostgreSQL, plus a read-only observer, and confirms real lock
blocking and marker visibility after commit. It also proves a missing-user lock
returns zero rows. The server used a private Unix socket, no TCP listener, and
was stopped and removed afterward. This standalone discovery check is separate
from the deterministic PGlite fast tier. Actual handler scheduling remains a
required follow-up; these primitive checks do not claim it.

The deferred projected-record cleanup must itself remain a durable cleanup
intent with only the key id, required accounting watermark/state and next retry.
Do not delete its terminal SQL operation until this replacement intent is
committed. Strip personal owner linkage only after content cleanup and settlement
no longer need it. This is not an erasure-complete state while linked projected
metadata remains. An exact quiescence/compaction contract is still a design gate;
a wall-clock guess or token expiry is insufficient for admitted sessions.

## Adapter and actual-handler evidence — 2026-09-22

Rechecked control `a011dd7`, the issue comments and owned-path history. The
workspace packet `docs/planning/2026-09-22/recovery-print/` contains executable
checks, not production changes. The earlier failure matrix is historical;
these results supersede its unexecuted inventory and independent-handler rows.

- `adapter.test.ts`: eleven offline tests use the installed Azure SDK with a
  scripted HTTP transport. Actual TableKeyStore put retries PUT/Replace;
  revoke retries PATCH/Merge. A 409 is propagated, as is exhausted 503. SDK
  create retries POST and can surface 409 after an ambiguous first attempt.
  The transport supplies service responses; it does not prove an Azure write.
- Discovery-only create/deny prototypes use that SDK: conflict never means
  successful publication; absent-key denial creates a complete inert record;
  conflict uses update/Merge, never Replace. Failed Merge stays unknown.
  These prototypes are not an implemented application recovery adapter.
- The actual list rejects when a later page fails rather than returning its
  prefix. It accepts incomplete records without validation. SDK `byPage` can
  stop after one requested page and return a continuation. Current application
  list remains unbounded and does not expose that continuation.
- `concurrency.test.ts`: three standalone tests run against a disposable local
  PostgreSQL over a private Unix socket, with real migrations and the actual
  handlers. The issuer demonstrably waits on another connection's user lock
  and refuses a committed deletion marker. Separately, actual deletion and
  finalization complete while publication is paused; resuming publication
  returns 201 with no SQL owner and an unrevoked file record. Content completion
  is explicitly a fixture substitution; this is not live content erasure.
- A real handler failure keeps its generated token/secret out of SQL rows,
  response status and captured logs. However, an injected SDK-style entity
  error passes salt/digest and attribution through the current logger. An
  actual SDK 400 payload independently reproduces this diagnostic gap.
  `describeError` removes complete tokens and SQL bound-value tails, but is
  not an entity-payload sanitizer. Recovery must log a fixed allowlisted error
  class, not exception name/message, raw entities or nested causes.

The earlier sixteen actual-handler fault cases were rerun successfully,
including rejected/lost COMMIT acknowledgements. No production interface,
schema, handler, access setting or worker changed. The standalone PostgreSQL
suite stays outside the deterministic, server-free repository fast tier.

### Bounded inventory contract

Add a control-only page interface accepting an opaque continuation, entry cap,
byte cap and deadline/cancellation signal, returning validated entries and the
next continuation only after the entire page is successfully decoded. Bound
individual entities and pages before retaining them; reject oversize or malformed
records without dropping the offending entry. Do not advance the durable cursor
on failure. Retry the same page idempotently; persist a repair disposition before
advancing past its entry. A repeated continuation, exhausted deadline, invalid
cursor or failed page is unknown, never a successful end of inventory.

The Table page-size hint alone is not a byte/time bound. Do not describe its
listing as a consistent snapshot: a concurrent insert can fall behind a cursor.
Use durable owned-operation intents for deletion completeness; periodic inventory
is only the legacy anomaly backstop. An empty/missing page cannot prove that an
owner has no credentials. Unknown ownership and partial legacy tombstones are
quarantined for reviewed disposition, never adopted or reconstructed. The file
backend cannot offer bounded streaming inventory through its current whole-file
JSON reader; keep it finite, single-instance and offline until a separate
interface is reviewed. No production periodic inventory is approved here.

### Conditional cleanup and honest completion

Separate three facts: access denied, accounting settled, and metadata erased.
Acknowledged monotonic revocation establishes the first at the store boundary;
it establishes neither of the others. Token expiry, five seconds of cache age,
two identical consumption reads and an expired repair lease do not prove that
an admitted session or a paused writer cannot write again. There is no current
control-plane interface returning an authoritative admitted-session drain.

Persist a `projection_cleanup` obligation before deleting any projection
operation. Its key id, nondecreasing accounting watermark, generation, retry
state and quiescence proof reference survive owner-row deletion without cascade.
Keep the minimum restricted attribution needed to settle the existing ledger
until settlement and content cleanup finish; do not call that metadata erased.
A transaction must commit the replacement obligation before removing the source
operation. An unknown commit requires rereading that obligation, never dropping
both copies. No plaintext, verifier payload or raw error is retained there.

Compaction is permitted only after an independently verifiable drain/fence covers
all admitted sessions, old publishers and accounting retries for that key, and
final usage has been durably reconciled. That proof is currently unavailable
through the application interface. Therefore automated terminal compaction and
erasure completion remain blocked; keep cleanup pending instead of choosing a
wall-clock timeout. An operator-assisted stop/drain procedure would need its own
reviewed scope and existing cloud authorization, not a side effect of this task.

Once such proof exists, read the revoked entity plus its ETag, settle the maximum
observed usage durably, then conditionally replace it with the complete inert
shape using that exact ETag. A 412 means a writer changed the record: retain the
obligation and repeat observation/settlement, never fall back to `*`. A lost
acknowledgement remains pending until a keyed read confirms the intended inert
generation. The SDK test proves stale-ETag rejection handling only, not session
quiescence or service atomicity. Remove the SQL cleanup obligation only after
confirmed external compaction and durable settlement. Retain the inert key-id
fence; removing the external row would let a delayed create succeed.

### Remaining implementation gates

The investigation now reproduces actual adapter retries, paginated failures,
malformed inventory and actual-handler lock/publication scheduling. It also
finds three concrete unresolved requirements: a trustworthy accounting/writer
quiescence source, an implemented bounded validated inventory/recovery adapter,
and an allowlisted diagnostic boundary that excludes raw SDK entity payloads. #217/#218 must not become ready merely because
SDK primitives exist. Their eventual implementation needs the real adapter's
negative ownership, retry, cancellation, cursor and cleanup tests; no proposed
helper in this discovery substitutes for those checks. The additive rollout and
rollback order above remains required, and the current journal still has fifteen
entries. No migration has been generated or applied.

Independent security/data-integrity review accepted this discovery disposition:
the current interfaces cannot safely prove automated terminal erasure. This is
a negative feasibility finding, not approval to implement or enable recovery.
The review traced worker cache, admission, periodic/final usage writes, process-local
drain and ETag exhaustion; no fleet-wide accounting watermark exists.
