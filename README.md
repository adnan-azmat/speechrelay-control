# speechrelay-control

**Pre-release.** Nothing described here is deployed. No dollar figure in this
repo (or in `AGENTS.md`) is a quote — it's an estimate pending the owner's
approval to provision anything.

## What this is

The control plane for SpeechRelay: organisations, projects, users, plans,
API-key issuance, and the customer dashboard for the CPU-only streaming
speech-AI API at `speechrelay.online`.

## What this is not

- Not the inference worker. Diarization, transcription, and the WebSocket
  streaming protocol live in the separate `dicon_serve` repo; its wire
  protocol is authoritative in `dicon_serve/docs/API.md` and is not
  duplicated here.
- Not metered or billed yet. Lago (self-hosted) and Stripe are decided but not
  built (issues #27/#28).
- Not quota-enforcing yet.
- Not metered or billed yet, and no Playwright suite is included.

## Prerequisites

- Node, pinned by `.nvmrc` (`24.3.0`) — `nvm use`, or any Node version manager
  that reads `.nvmrc`.
- `corepack enable`, then `corepack prepare pnpm@10.15.0 --activate` — pnpm
  itself is not installed separately; corepack pins the exact version.
- A local Postgres for running the app itself (tests do **not** need one —
  they run against `@electric-sql/pglite`, an in-process Postgres).
- `python3` on `PATH`. The interop test shells out to it to run the vendored
  worker verifier (`interop/dicon_serve_keystore.py`) against records this app
  writes, so the two sides of the key-record contract are checked against the
  same code the worker actually runs.

## Install

```bash
corepack enable
pnpm install --frozen-lockfile
```

## Environment variables

Copy `.env.example` to `.env` and fill in real values locally — never commit
`.env`. Placeholders below; do not put a real secret in this table or in any
commit.

| variable                  | example / placeholder                                                                 | notes                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                | `development`                                                                         |                                                                                                                                                                                                                                           |
| `DATABASE_URL`            | `postgres://user:password@localhost:5432/speechrelay_control`                         | production Postgres connection string; unused by the test tier                                                                                                                                                                            |
| `AUTH_SECRET`             | `replace-with-a-generated-secret`                                                     | Auth.js v5 signing secret; generate one, don't reuse this placeholder                                                                                                                                                                     |
| `AUTH_URL`                | `http://localhost:3000`                                                               | Auth.js base URL; required once OAuth callbacks leave the default port/host                                                                                                                                                               |
| `AUTH_GITHUB_ID`          | `github-oauth-client-id`                                                              | GitHub OAuth app client id                                                                                                                                                                                                                |
| `AUTH_GITHUB_SECRET`      | `github-oauth-client-secret`                                                          | GitHub OAuth app client secret                                                                                                                                                                                                            |
| `AUTH_GOOGLE_ID`          | `google-oauth-client-id`                                                              | Google OAuth client id                                                                                                                                                                                                                    |
| `AUTH_GOOGLE_SECRET`      | `google-oauth-client-secret`                                                          | Google OAuth client secret                                                                                                                                                                                                                |
| `KEYSTORE_BACKEND`        | `file`                                                                                | `file` for dev/tests, `table` in production                                                                                                                                                                                               |
| `KEYSTORE_FILE_PATH`      | `./.data/apikeys.json`                                                                | dev/test only; mirrors the worker's `FileKeyStore` format                                                                                                                                                                                 |
| `KEYSTORE_TABLE_ENDPOINT` | `TableEndpoint=https://REPLACE.table.core.windows.net/;SharedAccessSignature=REPLACE` | production only; an Azure Table **connection string** (not a URL); the worker's `DICON_KEYSTORE_TABLE_ENDPOINT` is a URL because the worker uses managed identity, so the two sides of this seam take different values for the same table |
| `STRIPE_SECRET_KEY`       | `replace-with-a-stripe-secret-key`                                                    | enables billing only when all Stripe variables below are set                                                                                                                                                                              |
| `STRIPE_WEBHOOK_SECRET`   | `replace-with-a-stripe-webhook-secret`                                                | verifies incoming Stripe webhook signatures                                                                                                                                                                                               |
| `STRIPE_PRICE_ID`         | `price_replace_me`                                                                    | the Stripe price for USD $0.90 per processed audio-hour                                                                                                                                                                                   |
| `STRIPE_SUCCESS_URL`      | `http://localhost:3000/billing/success`                                               | Checkout redirect after successful payment                                                                                                                                                                                                |
| `STRIPE_CANCEL_URL`       | `http://localhost:3000/billing/cancel`                                                | Checkout redirect after cancellation                                                                                                                                                                                                      |

Prefer a **SAS** connection string (`TableEndpoint=…;SharedAccessSignature=…`) over an
account-key one (`AccountName=…;AccountKey=…`): an account key gives account-wide write
access to the storage account, which also holds the immutable model artifact and the usage
and content containers. This is a recommendation, not something deployed or tested against
real Azure.

`WORKER_HEALTH_URL` is the unauthenticated `/ready` URL of the worker fleet.
When it is unset, the status route answers `"unknown"` and never probes.

None of these are provisioned yet. Creating the Azure resources behind
`DATABASE_URL` or `KEYSTORE_TABLE_ENDPOINT` needs the owner's approval first.

## Migrations

```bash
pnpm db:generate   # drizzle-kit: write a new SQL migration into drizzle/ from schema changes
pnpm db:migrate    # apply pending migrations in drizzle/ to DATABASE_URL
```

Migrations are checked-in SQL, not applied ad hoc — review the generated file
before running `db:migrate` against anything but a local database.

## Dev server

```bash
pnpm dev
```

## Dashboard

With the required environment variables configured and migrations applied, run
`pnpm dev`, then open `/`. Sign in through Auth.js; signed-in users are sent to
`/dashboard`, where they can switch organisations and projects and manage API
keys. A newly issued plaintext token is shown once only, so copy it immediately.

## Tests

```bash
pnpm test
```

No network, no real server, no real OAuth provider, no real Azure, no skipped
tests — a missing prerequisite (`python3` absent, etc.) must fail the run, not
skip it.

## Lint, typecheck, build

```bash
pnpm lint
pnpm typecheck
pnpm build
```

CI runs install (frozen lockfile), lint, typecheck, test, and build on every
push.

---

None of the commands on this page have been run by the agent that wrote this
file — it did not install dependencies, run migrations, start the dev server,
lint, typecheck, test, or build. Treat this as the intended developer
workflow, not a verified one, until someone runs it.
