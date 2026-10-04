# Traps — speechrelay-control

Traps this repository has already sprung and that are still true. Delete one when it stops applying.

**`tests/integration.test.ts` times out under login-node load, not because of the change.**
It spawns `python3` inside vitest's 5 s default; at load ~18 it failed, then passed 12/12 alone. The doctor receipt then records `test: fail`; rerun it alone, more than once, and trust CI.

**There is no DOM test library (vitest `environment: "node"`).**
Put client request and guard logic in a plain module (`src/app/dashboard/requests.ts`); `renderToStaticMarkup` covers only the initial render.

**A schema edit reaches tests only through `pnpm db:generate`.**
`tests/helpers/db.ts` replays `drizzle/meta/_journal.json` and each SQL file into PGlite; commit the migration, journal entry and snapshot together.

**Adding a NOT NULL column to a non-empty table needs a default in the migration.**
2026-09-22 (#155): `db:generate` emitted `ADD COLUMN "name" text NOT NULL`, which fails on a table that already has rows. The migration adds it with `DEFAULT ''`, drops the default in the same file, and the snapshot records the final not-null column; the PGlite replay proves the SQL and the snapshot agree about what the code expects.

**A push deploys to Vercel without migrating production Neon.**
Every production migration needs its own owner authorization; never run `pnpm db:migrate` against production unasked. Apply an authorized migration before pushing the code whose journal includes it: `/api/health` answers 503 whenever the database is behind the journal, and `ahead` is the safe order (#215, `0015`, 2026-09-23).

**The storage SDK treats an empty continuation marker as "no more pages".**
2026-09-23 (#215): `listBlobsByHierarchy(...).byPage({ continuationToken: "" })` makes no request and ends at once, so a stored empty marker would read as a finished scan. `checkPageRequest` refuses `""`, and a supplied marker that yields no page is an error, not EOF.

**History visibility and the retention sweep must share one expression.**
`sessions.ts` `visiblePredicate` and `retention-sweep.ts` `selectExpiredSessions`: `least(stored_retention, coalesce(current_setting, default))`, `0` as its own clause, clock passed as a JS `Date`, never `now()`.
Off must be explicit: a future-dated `started_at` otherwise stays visible.

**A batch cap alone starves owners, and a single owner cursor skips the one that failed.**
2026-09-23 (#216): the sweep keeps leased per-owner, per-tier progress in `content_scan_progress` with purpose `retention` and serves the least recently served key first, as history does. `content_sweep_state` is no longer read or written; it stays only so an older binary can still run during a rollback.

**Bounded deletion confirms an intent on a later attempt, not the one that deleted.**
2026-09-23 (#216): an intent completes only when all three tiers list empty in one attempt at or after `settle_after`, so the pass that removes the blobs leaves it pending and the next run completes it. Account deletion therefore finishes one daily run after its content is gone; a test that expects both in one sweep is testing the old unbounded path.

**The cron route returns 401 until `CRON_SECRET` is set — the safe state.**
Never ask for or print the value; the owner sets it in `speechrelay-app`.

**`BlobClient.exists()` swallows only a 404; so must any replacement.**
A blanket `.catch(() => null)` turns an auth or network outage into "no stored sessions". Catch `statusCode === 404`, rethrow the rest.

**Test fakes of the content clients must gain every new method.**
The typecheck reports it first, not the test run. Use the shared in-memory `tests/helpers/blob-store.ts`, which has Azure's listing shape (lexical order, opaque marker, `limit` honoured); a fake that ignores `limit` let the #212 symptom pass against the old code (#215).

**History discovery records expired content as a deletion intent, not a row.**
2026-09-23 (#215): a fixture session past its retention on the real clock, or API content under the Off default, is never inserted. Pin `Date` inside the fixture's window (`vi.useFakeTimers({ toFake: ["Date"] })`) and give a fixture project a retention setting.

**A PL/pgSQL `raise` inside a Drizzle PGlite transaction leaves the session aborted.**
2026-09-23 (#215): later queries fail with "current transaction is aborted"; `select 1/0` and a constraint violation roll back correctly. Inject SQL failures in tests with a constraint, not a trigger.

**Fairness tests need distinct timestamps.**
Deletion retry orders by `last_attempt_at`; with every call stamped at one frozen `NOW` the tie always goes to the same intent. Stamp each simulated request later, as real ones are.

**A returned SAS string proves nothing about access.**
Signing is local: `sr-content-control` can mint a SAS for a `models` blob and the service answers 403. Check the HTTP status.

**`project_id` is not an owner.**
Playground keys carry the organization's Playground project; key storage and visibility on the manifest `surface` (#103).

**Do not touch `interop/dicon_serve_keystore.py`.**
It is sha-pinned and differs from `keystore.py` at byte 1 by design (the pin covers the body after the header).

**Pages export their full title from `pageTitle()`; the root layout has no `title.template`.**
A template would append the site name a second time, and `tests/titles.test.ts` reads each page's `metadata.title` as the rendered title (#128).

**Auth.js remembers the last `callbackUrl` in a cookie and reuses it when a later request names none.**
After a playground sign-in, a bare `/api/auth/signin` link would send the visitor to the playground. Every sign-in link names its own `callbackUrl`; sign-out's destination also comes from that cookie, set by the GET page. Cross-origin targets pass only through `allowedRedirect` in `src/lib/playground.ts` (#130).

**Only `reconcileLedger` may write a grant's settled audio or the ledger row.**
2026-10-04 (#283): the lifetime total is the ledger row's excess over the grants' stored `settled_audio_seconds` (consumption of grants account deletion removed) plus the surviving grants. That holds only because one transaction under the ledger lock writes both. A new writer of either, or a grant deleted without reconciling first (as finalization now does), silently moves usage into or out of that excess. Totals are added, never a max: a max hid a recreated account's new usage under its old total.

**A playground session can outlive its token, and its usage can land after expiry.**
The worker checks expiry only at admission and writes usage every `DICON_QUOTA_WRITEBACK_SECONDS` (default 60). A zero-audio grant is `released` only while no audio is observed; `reconcileLedger` re-derives the state each pass, so never make `released` final (#154).

**`next dev` appends a Next.js agent-rules block to `AGENTS.md`.**
It rewrites the file every time the dev server starts (`node_modules/next/dist/server/lib/generate-agent-files.js`). Do not commit that block with unrelated work; restore the file after stopping the server.

**Vitest cannot import `next-auth` unless it is inlined.**
`next-auth` imports `next/server` without an extension, which Node's ESM resolver rejects; `vitest.config.ts` inlines it (`server.deps.inline`). Build the Auth.js config lazily (the sign-in and sign-out actions `import()` it) so rendering a page does not open the database client.

**`describeError` is not safe where an error may carry a key record or bound values.**
2026-09-23 (#221): an Azure Table 400 echoes the entity it was sent, so the token route logged salt, digest, project and label through `describeError`, whose patterns only remove credential shapes. Where the failing call handled a record, log `classifyFailure` (a fixed class and a checked status) and the step, never the message. Since #217 both key-store backends throw a `KeyStoreError` (operation, class, status; no cause) through `guarded` in `keystore/record.ts`, so an uncaught store error is safe too. A new store method goes through `guarded`, and a new catch around one logs `classifyFailure`.

**A playground key has an `api_keys` row too, committed before its put.**
2026-09-26 (#218): the token route inserts `api_keys` and a `pending` grant in one transaction, then writes the store. Code that reads `api_keys` as "API keys" therefore counts every playground key, and code that assumes an `api_keys` row means "already in the store" is wrong for them. `attributeInventory` labelled every playground key `known_api` until `e223fd7`. Let `playground_grants` decide the surface, and seed playground keys in tests with both rows, as production has them.

**A route handler's `notFound()` answers an empty 404, not the site's 404 page.**
2026-09-24 (#238): measured on `next start`; an unknown address gets the rendered not-found page. The test-only login therefore has no route at its public path and `src/proxy.ts` rewrites only secret-bearing requests to the handler.

**Auth.js extends any database session shorter than its 30-day maxAge on the first read.**
2026-09-24 (#238): `@auth/core` updates `expires` once `expires - maxAge + updateAge <= now`, which a one-hour session meets at once. `withFixedTestSessions` keeps the test user's one-hour sessions fixed; any other short session needs the same treatment.

**Every page gets its script nonce from `src/proxy.ts` (#228).** The strict
CSP (`csp-policy.mjs`) is enforced with a per-request nonce that Next copies
onto its scripts, which works only because every page here renders on demand.
A page made static (`○` in the build's route table), or a path added to the
matcher's exclusions, would be served without the nonce policy; a static page
would also have no nonce on its scripts for the policy to match.

**Never roll production back to a deployment older than the #217 fence.**
2026-09-26: deployment `dpl_3HhindANFQeUCRv3sYwobXkPBsQd` (`108c99f`) is the first that issues keys with `createOnce` and a `key_projections` row. Every older build issues with `put`, a Replace upsert that can overwrite a deletion's revocation, and writes no projection. Choose a rollback target from that deployment or later. A key issued without a projection is adopted by the daily repair pass, but an overwritten revocation is not repaired.

**Azure Table continuation markers are opaque, not the keys they point at.**
2026-09-26 (#218): the service's `x-ms-continuation-NextPartitionKey` is an encoded marker (`1!8!YXBpa2V5` for `apikey`), and the SDK wraps it in its base64 JSON token. A check that the token named `"apikey"` passed every offline test, whose fake sent the literal key, and refused the production table's first token, so the one authorized live scan could not resume. Fakes send `marker(...)` in `tests/keystore-inventory.test.ts`; validate a token's shape, never its contents.

**Key issuance has no idempotency key yet; add one before the API opens.**
A retried `POST /api/projects/<id>/keys` or `/api/playground/token` issues a second key, and a client that lost the 201 cannot get its token again (it is returned once, by design). The playground bounds this with its daily grant count and fixed expiry, and a key whose request failed after its first transaction is revoked. API issuance is refused today (#190); before it opens, add a request id scoped to user, organization, project and surface whose retry reports the first outcome without a second token (`docs/designs/key-projection-recovery.md`, #217).

**The strict page CSP governs every load a page makes, including a redirect to storage.**
2026-09-28 (#267): `default-src 'self'` with no `media-src` blocked the session page's player, whose source is a 303 to a signed blob URL, so no stored recording could be played in the page for as long as the policy had been enforced; every test passed, because none plays audio in a browser. A new cross-origin fetch, media or frame target needs its directive in `csp-policy.mjs`, and a browser run that reads the console.

**A signed audio link expires under the player, and `loadstart` fires before hydration.**
2026-09-28 (#267): the player keeps requesting the 60-second signed URL it was redirected to, so a seek after a longer pause hung about 38 s and failed. `session-audio.tsx` re-signs before a fetch once the link is 50 s old. It times the link from `loadedmetadata`: with `preload="none"` the element's `loadstart` fires before React hydrates, so an `onLoadStart` handler never runs. Test playback past 60 s on production (`live/audio-expiry.mjs` in the workspace evidence), not only the first play.

**History lists at most `MAX_SCAN_PAGES` keys per view, and an account has three per grant.**
2026-09-29 (#269): beginning a traversal clears `completed_at`, so claiming more due keys than the page cap can list turned finished keys unfinished and every view read `partial` from 12 keys (four grants). `turn()` leaves a completed key alone once the cap is spent. A change to claiming or traversal needs `tests/history-budget.test.ts`, which steps past the cooldown with more keys than the cap.

**Next's client navigation sets no `:target`, and the fixture harness hides it.**
2026-10-04 (#315): Back to recordings links to `/dashboard/sessions#recording-<id>`; Next scrolls to the hash but changes the URL with `pushState`, so `:target` never matched and the row was not marked. The workspace render harness shims `next/link` as a plain anchor (a full load), where `:target` works, so only the live check found it. `HistoryPanel` reads the hash after mount instead. Check hash or focus behaviour on a real `next start` or production, not the fixture.
