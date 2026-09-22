# Draft: durable key projection intent and monotonic publication

Central follow-up draft for #213; P2, repo:speechrelay-control. **Blocked on main's
independent security/data-integrity review; not filed or approved.** Later
commercial-readiness work, not API activation or a change to #93's release bar.

Implement the reviewed [recovery design](../designs/key-projection-recovery.md)
for API and playground issuance, revocation and account deletion. A failed SQL
commit must not leave a newly published credential without durable ownership;
deleting an account must win over delayed publication. Existing playground
reservation, expiry and late-usage settlement semantics stay intact.

## Dependencies and bounded scope

Resolve the missing application createOnce/tombstone interface before coding
consumers. Prove atomic create-if-absent conflicts with absent-key revocation,
including Table partial tombstones and worker Merge compatibility. Existing put
is Replace and is forbidden for replay. No worker verifier changes, arbitrary
lookup/delete, plaintext persistence or synchronous admission calls. Do not
expand scopes, quota, expiry or API_ACCESS_PLAN_CODES.

Add only reviewed projection intent schema, the application store adapter,
issuance/revocation/deletion consumers and behaviour tests. Retain repair rows
through user/project deletion. The design's minimal terminal-tombstone retention
and owner-link erasure rules need review before migration approval. This is not
authorization for a live migration or storage/account mutation.

## Acceptance and evidence

- Confirm the first intent transaction before any store mutation. Inject initial
  SQL failure and ambiguous commit acknowledgement: no put/create follows. A
  committed pending row survives later failure; absent intent cannot authorize
  publication. Replay real migrations in offline PGlite fixtures.
- Inject create wrote-then-threw, activation update failure, response loss,
  process abandonment, duplicate scoped request ids and request-body conflicts.
  Never replay plaintext or reset consumption. Background recovery is revoke-only.
- API revocation persists desire first, confirms external completion second.
  Failure before/after revoke and SQL failure afterward retain retryable intent.
  Desired revocation is never reported as confirmed external revocation.
- Playground pending remains charged until current expiry rules permit release;
  late observed usage remains monotonic and can settle a released grant. No
  retry creates an additional grant or extends its original expiry.
- Deterministic barriers exercise marker-before-prepare, marker-between-prepare-
  and-publication, delayed external completion, repeated deletion and account
  removal. Completion requires terminal projection cleanup; tombstones defeat
  late creates. Account absence also refuses issuance. Test cross-org/project
  ids and membership removal, not only happy-path ownership.
- Verify logs, status, database and fixture files contain no token/secret,
  encrypted token, recovery seed, credential payload or raw SDK error. Record
  snapshots must contain only the contract's salt/digest verifier material.
- Prove old/new consumer compatibility and explicitly exclude mixed old put
  writers from activation. No reset of worker consumption, unknown fields or
  revoked state. Validate record timestamps with the existing contract tests.

Recheck actual migration journal (discovery: 15 entries through 0014) and use
then-next-free numbering; #212 schema is proposed, not reserved or approved.
Generate additive migration, snapshot and journal together. Verify populated
old schema and old readers before authorized apply; deploy consumers only after
schema. Keep publication disabled until old issuers drain and new semantics are
reviewed. Rollback stops new issuance, retains intents/tombstones and compatible
revoke-only processing; never fall back to unconditional put or drop repair data.

Run focused offline Vitest checks, formatting, lint and typecheck. Main runs full
integration/build verification. A driver COMMIT proxy and independent-session
locking evidence remain mandatory beyond the discovery callback-abort test.
Local fakes cannot satisfy live Azure/worker compatibility gates. Attach exact
commands, no-secret assertions, failure matrix and independent reviewer findings.
