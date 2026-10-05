# AGENTS.md — speechrelay-control

The working agreement for every agent (Claude Code, Codex CLI, opencode) in this
repository. `CLAUDE.md` only points here; do not put rules there.

## Role

Control plane for SpeechRelay: organisations, projects, users, plans, API-key issuance and the customer dashboard (Next.js). Vendors the worker key verifier at `interop/dicon_serve_keystore.py` byte-for-byte; the hygiene gate must never flag or reformat it.

## What this is

`speechrelay-control` is the **control plane** for SpeechRelay, the CPU-only
streaming speech-AI API at `speechrelay.online`. The inference worker —
Sortformer diarizer + DiCoN encoder + RNNT ASR behind a FastAPI/WebSocket
service — lives in the separate private repository `dicon_serve`
(`github.com/adnan-azmat/speechrelay`) and stays a **pure inference worker**: it
will never gain account or billing routes.

What exists in this repository today (check `src/` before trusting this list):
tenancy, Auth.js login and HTTP key issuance (#68); the dashboard for keys,
usage, session history and retention settings (#34, #99); playground token
issuance with lifetime and per-grant allowance accounting
(`src/lib/playground-ledger.ts`, #29) and the playground status and attempt
routes; session history synced from blob storage on view
(`src/lib/session-sync.ts`); and the API waitlist. Stripe checkout and webhook
routes exist but do nothing unless every `STRIPE_*` variable is set
(`src/lib/billing/config.ts`). **Lago metering is not built.** Paid billing is
deferred on the roadmap; do not build it opportunistically.

It is deployed on Vercel as the `speechrelay-app` project at
`app.speechrelay.online`, with Neon Postgres (`dicon_serve/docs/GO_LIVE.md`).

## Tracking — one queue only

All work status lives in the central issue queue,
<https://github.com/adnan-azmat/speechrelay/issues>, which belongs to the core
repository. This repository's issues carry the `repo:speechrelay-control`
label:
`gh issue list -R adnan-azmat/speechrelay --label repo:speechrelay-control`.

This sibling repository has **no issue tracker of its own**. Do not create
issues, issue forms, backlogs or trackers here; file and amend everything
centrally.

## Toolchain

- Node `24.3.0` (pinned by `.nvmrc`), package manager `pnpm@10.15.0`
  (pinned by `packageManager` in `package.json`), exact versions declared in
  `.speechrelay/manifest.json`.
- Next.js 16 App Router, TypeScript 5.9 (strict), Drizzle ORM + drizzle-kit
  (SQL migrations in `drizzle/`), `pg` in production and `@electric-sql/pglite`
  in tests, Auth.js v5 + `@auth/drizzle-adapter`, Vitest 4.1, ESLint 9,
  Prettier 3.6.
- `python3` on `PATH` for the interop test; CI pins Python 3.10 on purpose (see
  invariant 1).
- The fast tier is deterministic and offline: no network, no real servers, no
  skips. A missing prerequisite is a failure, not a skip.

## Checks

| command             | proves                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm format:check` | Prettier formatting, Markdown included (gate only, never rewrite)                                  |
| `pnpm lint`         | ESLint over `src`, `tests`, config                                                                 |
| `pnpm typecheck`    | `tsc --noEmit`                                                                                     |
| `pnpm test`         | Vitest fast tier                                                                                   |
| `pnpm build`        | production build (needs the placeholder below)                                                     |
| `pnpm doctor`       | read-only readiness report (`scripts/session-doctor.mjs`)                                          |
| `pnpm text-hygiene` | changed-file gate for a missing final newline; never rewrites                                      |
| `pnpm check-bundle` | first-load JavaScript per prerendered route against the committed budget; needs `pnpm build` first |

`pnpm build` needs `DATABASE_URL` to be set, and needs nothing else. Without it
the NextAuth route's page data cannot be collected and the build fails with
`Error: DATABASE_URL is required`. **No credential is involved**: the value is
never connected to during a build, so a placeholder is enough, which is why CI
passes exactly `postgresql://replace-me`. Measured 2026-09-06 on `main` at
`ad54b7b` — the build succeeds with only that variable set and every `AUTH_*`
variable absent, and fails with it removed.

```bash
DATABASE_URL=postgresql://replace-me pnpm build
```

Never satisfy a check by typing a real credential into a terminal.

- The doctor reports anything it cannot verify as **unknown or stale, never
  success**. Run it at session start.
- `node scripts/check-text-hygiene.mjs` excludes vendored, generated and binary
  paths (`--print-excludes` lists them). This repository's copy deliberately
  also excludes `interop/` (the vendored verifier) and `drizzle/` (drizzle-kit
  output, which never ends with a final newline); keep those exclusions.
- `.speechrelay/manifest.json` is the strict manifest (role, default branch
  `main`, exact toolchain, check commands, central queue URL, env-var names
  only). The doctor validates it against the repository; drift fails the doctor.
- Check evidence is recorded per SHA in `.speechrelay/state/evidence/<sha>.json`
  (schema 1: `sha`, `checks`), gitignored from inside `.speechrelay/state/`. The
  doctor reports only evidence that matches the checked-out SHA; anything else
  is stale. The opt-in producer is `node scripts/session-doctor.mjs
--write-evidence`; it refuses a dirty tree and writes per-checkout local
  evidence only. Build needs its placeholder, so produce a green receipt with
  `DATABASE_URL=postgresql://replace-me node scripts/session-doctor.mjs --write-evidence`
  (otherwise build records `fail`). The core repository uses a different layout
  on purpose; the mapping is in `docs/DELEGATION.md` in the workspace repository.

## Tests

Fast, deterministic tier only. No network, no real server, no real OAuth
provider, no real Azure. **No skipped tests** — a missing prerequisite (no
`python3` on `PATH`, no DB) must **fail** the run, not skip it, because a skip
is exactly how a broken interop contract would reach a customer unnoticed.

Tests run against `@electric-sql/pglite` (real Postgres, in-process,
deterministic) — never a service container, never a real cloud Postgres.
`tests/integration.test.ts` runs the vendored verifier with `python3` against
records this app writes; `tests/contracts.test.ts` checks the pinned
`contracts/v1/` fixture.

CI runs on every push to `main` and every pull request: install with a frozen lockfile, format:check, lint,
typecheck, test, build, and text hygiene on changed files. `pnpm test` is the one
check that is cheap enough to run on every change; keep it that way — no network
calls, no sleeps, no real database.

There is no Playwright suite in this repository. Browser journey gates are
tracked centrally (#90); do not add a suite outside that issue.

## Hard invariants — do not violate these

1. **The key-record contract, enforced by the vendored verifier.**
   `interop/dicon_serve_keystore.py` is the worker's own `keystore.py`, vendored
   verbatim below a provenance header. **Never edit, minify, or hand-regenerate
   it.** Re-vendor only via `scripts/revendor-keystore.sh`; `dicon_serve` pins
   this file's body hash in its own tests, so a hand edit here silently breaks
   that pin.
   - Alphabet `abcdefghijklmnopqrstuvwxyz234567` (32 chars); `key_id` 16 chars,
     `secret` 32 chars; customer token `srk_<key_id>_<secret>`, length 53.
   - `salt`: 16 random bytes, stored lowercase hex. `digest`:
     `SHA-256(salt_bytes || utf8(secret))`, stored lowercase hex — the salt is
     hashed as **raw bytes**, never as its hex string.
   - **The plaintext token is returned exactly once, by the issuance response,
     and is never stored or recoverable.** Every other read of an API key
     returns the record, never the secret.
   - Timestamps: `YYYY-MM-DDTHH:MM:SS.ffffff+00:00` — UTC, exactly 6 fractional
     digits, literal `+00:00`. **Never `Z`.** The worker parses with Python's
     `datetime.fromisoformat`, which rejects `Z` and only accepts 0/3/6
     fractional digits. `Date.prototype.toISOString()` emits `Z` with 3 digits
     and is wrong here — do not use it to stamp a key record.
   - Two backends, asymmetric on unknown fields: the worker's **file** store
     rewrites the whole file from decoded records on every mutation and
     **drops** any field it doesn't know about (e.g. a later `plan_code`); the
     **Azure Table** store patches with `MERGE` and **preserves** them.
     Production is Azure Table. Write records so both behaviours are covered by
     test, not assumed.
2. **No synchronous admission call from the worker to this control plane.**
   That design was considered and rejected: it would put control-plane latency
   on every session start, and a control-plane outage would stop every new
   session fleet-wide. The worker reads key records with its own verifier
   behind a 5-second cache (`cache_seconds` default in `keystore.py`).
   Consequence to state plainly whenever it's relevant: a control-plane outage
   makes key data **stale**, it does not stop sessions.
3. **Plan lives at the organisation, not the project.**
   `organizations.plan_code` is the scoping level; don't add a per-project plan
   column, and don't put a plan on the key record.
4. **Every dependency pinned to an exact version, `pnpm-lock.yaml` committed.**
   No `^`/`~` ranges. Never change a lockfile to add the doctor or hygiene
   scripts; they are dependency-free Node builtins.
5. `dicon_serve/docs/API.md` is the authoritative wire protocol for the worker.
   Never duplicate its service logic into this repository.
6. **Vendored copies are never edited here.** `contracts/v1/` is a pinned copy
   of the core repository's fixture; update it only by copying from the
   supplier and checking with `cmp`. `src/design/`,
   `scripts/session-doctor.mjs` and `scripts/vendor-pin.mjs` are copies of
   `speechrelay-www`, pinned to a supplier commit in `src/design/manifest.json`
   and `scripts/vendored.json`; change them there, commit, then update the
   copies here. `scripts/check-text-hygiene.mjs` is the one declared variant
   (its extra exclusions, above) and is never overwritten. The offline test
   only proves the copies match their own pins; comparing with the supplier
   needs its checkout:

   ```bash
   node scripts/vendor-pin.mjs check --supplier ../speechrelay-www
   node scripts/vendor-pin.mjs update --supplier ../speechrelay-www
   ```

7. **Read `src/design/DESIGN_PRINCIPLES.md` before any front-end work here.**
   It is the standard every UI or UX change is reviewed against — the hard
   invariants, typography, colour, spacing, motion, interface writing and the
   accessibility floor — and it is required, not background reading. Like the
   rest of `src/design/`, it is changed in `speechrelay-www` and re-pinned here.

## Decided architecture (settled with the owner 2026-08-25 — do not re-litigate)

- **Customer auth: Auth.js (NextAuth v5)**, GitHub + Google OAuth, **database
  session strategy**, sessions in Postgres. Rejected: email magic links (a link
  in spam is a failed signup) and self-hosted Keycloak/Ory (premature).
- **Worker coupling is a shared record format, not a network call** — see
  invariant 2.
- **Metering + billing: Lago, self-hosted (AGPLv3)**, with **Stripe** payments
  (#27, #28). Not built; paid billing is deferred on the roadmap until the free
  playground is proven. Do not fork Lago into a proprietary product.
- **Hosting** was decided as Azure Container Apps + Azure Database for
  PostgreSQL; the owner **superseded that on 2026-08-30 with Vercel + managed
  Postgres** (Neon). See "Go-live shape" in `dicon_serve/docs/DECISIONS.md`.

### Tenancy schema

`plans` (plan `code` PK) · `organizations` (plan lives here) · Auth.js
`users` / `accounts` / `sessions` / `verification_tokens` · `memberships`
(org + user, role owner/admin/member) · `projects` (org-scoped) · `api_keys`
(project-scoped, holds `salt` + `digest`, never a plaintext token). Postgres is
the source of truth for tenancy; the key store the worker reads is a
**projection** of `api_keys`, not the other way round. The playground, billing,
waitlist, rate-limit and stored-session tables are in `src/db/schema.ts`.

## Security and cost rules

- **Never print or commit a secret.** No real OAuth client IDs/secrets,
  connection strings, or Azure subscription/tenant IDs — placeholders only,
  everywhere, including this file. `.env` is gitignored and is the first line
  of `.gitignore`.
- **The plaintext API-key token is returned exactly once**, by the issuance
  response. The dashboard reveals it once in client state, then must never log,
  persist, or otherwise make it recoverable afterward.
- **Ask the owner before creating or changing any billable cloud resource or
  exposing anything publicly.** Existing Vercel and Neon resources do not make
  the next one pre-approved.
- Every tenant-scoped query must filter by organisation (and project, where
  applicable) — do not trust a client-supplied id alone. Cross-org access and
  IDOR on project/key ids are the first things a reviewer should try.
- **No third-party scripts, trackers or off-origin calls, and no analytics
  but one:** cookieless page-view counting from Vercel Web Analytics on this
  origin (owner, 2026-10-04, #313). The vendored
  `src/design/site-analytics.tsx` loads `/_vercel/insights/script.js`, sends
  page views only, drops query strings and fragments, and shortens every
  route in `src/lib/analytics.ts`, as the published privacy policy promises.
  A new page route with an identifier in its path goes in that list;
  `tests/analytics.test.ts` fails until it does, and also fails if another
  module adds a script or an analytics package is imported. Never add a
  custom event or identify call.

## Repo layout

| path                              | what lives there                                                            |
| --------------------------------- | --------------------------------------------------------------------------- |
| `src/app/`                        | Next.js App Router — dashboard pages, API handlers                          |
| `src/lib/keystore/`               | token generation, record encoding, the file and Azure Table backends        |
| `src/lib/`                        | auth, billing, playground ledger, sessions, retention, rate limiting        |
| `src/db/schema.ts`                | the Drizzle schema                                                          |
| `drizzle/`                        | SQL migrations generated by drizzle-kit, checked in                         |
| `interop/dicon_serve_keystore.py` | the worker's key verifier, **vendored byte-for-byte** — see invariant 1     |
| `scripts/revendor-keystore.sh`    | the only way to update the vendored file                                    |
| `contracts/v1/`                   | the pinned cross-repository contract fixture                                |
| `src/design/`                     | the shared design system                                                    |
| `tests/`                          | Vitest: schema, auth, key issuance, playground, sessions, interop, contract |

## How to work here

- **Measure, don't assume.** If you state a number, say where it came from.
  **Never invent completed work in a doc. If something was not measured, say it
  was not measured.** Never invent a benchmark, a cost, or an issue number.
- Smallest complete change that satisfies the stated acceptance criteria. No
  drive-by refactors.
- **Commit at meaningful boundaries.** A finished ticket, a reviewed lane, a
  defect fixed with its regression test — anything coherent enough to describe
  in one line and worth finding again in the history. Run the verification first
  and quote its real numbers in the message. Never commit broken or
  half-finished work, and never batch unrelated changes into one commit.
- **Never `git add -A`** — a live Cloudflare token sits in an untracked `.env`.
  Stage explicit paths, always.

**Session start and end.** Sessions run from the workspace folder and follow
its session cycle: `../AGENTS.md` from a standard checkout, or
<https://github.com/adnan-azmat/speechrelay-workspace/blob/main/AGENTS.md>.
An agent given a single task in this repository without that cycle runs
`pnpm doctor` first, and at the end updates the issue and, when the issue needs
one, the check receipt.

## Delegating to other CLI models

The orchestrator investigates, decides, reviews, verifies and commits; delegated
lanes type in isolated worktrees and never commit. Routing, launch commands and
lane rules for all six repositories live in one file in the workspace repository:
`../docs/DELEGATION.md` from a standard checkout, or
<https://github.com/adnan-azmat/speechrelay-workspace/blob/main/docs/DELEGATION.md>. If
you cannot read it, do not guess model names or flags, and do not launch lanes;
the rules in this file still apply.

## Claude Code

Claude Code also reads `.claude/agents/` (`reviewer`, `security-reviewer`; both
read-only) and `.claude/settings.json`, whose deny list blocks reading `.env`,
`git push`, destructive git and `rm -rf`, `az`, and database migrations.

## Writing: plain English, and comments that earn their place

- **Write plain, standard English.** In instructions, comments, commit messages,
  issue updates and customer-facing copy. No ornamental or cryptic phrasing, no
  padding. A reader who was not in the conversation should understand it.
- **Delete comments that restate what the code plainly does.** Keep and require
  comments that explain **why** a non-obvious choice was made — a constraint, a
  measurement, a bug that a naive change would reintroduce. Those are the most
  valuable text in this project and several actively prevent regressions.
- Prefer reuse and small modules over repetition. Do not add a second way to do
  something that already has one.
- **Test what matters** (owner, 2026-09-15). Add tests for real behaviour and
  real failure modes, not for every line. Keep them neither verbose nor too
  narrow, and do not restate what another test or a framework guarantee already
  covers. Code and tests are concise, correct, clean and easy to read, with no
  bloat.

## Traps

Traps this repository has already sprung: `docs/TRAPS.md`. Read it before
changing the areas it names.
