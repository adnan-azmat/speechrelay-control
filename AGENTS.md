# AGENTS.md — speechrelay-control

Stable entry point for every agent (Claude Code, Codex CLI, opencode) working
in this repo. `CLAUDE.md` keeps the repo-specific working agreement and
references this file; do not duplicate the content of one in the other.

## Role

Control plane for SpeechRelay: organisations, projects, users, plans, API-key issuance and the customer dashboard (Next.js). Vendors the worker key verifier at `interop/dicon_serve_keystore.py` byte-for-byte; the hygiene gate must never flag or reformat it.

## Tracking — one queue only

All work status lives in the central issue queue:
https://github.com/adnan-azmat/speechrelay/issues

This sibling repo has **no issue tracker of its own**. Do not create issues,
issue forms, backlogs or trackers here; file and amend everything centrally.

## Toolchain

- Node `24.3.0` (pinned by `.nvmrc`), package manager `pnpm@10.15.0`
  (pinned by `packageManager` in `package.json`), exact versions declared in
  `.speechrelay/manifest.json`.
- Next.js 16 App Router, TypeScript 5.9, Vitest 3.2, ESLint 9, Prettier 3.6.
- The fast tier is deterministic and offline: no network, no real servers, no
  skips. A missing prerequisite is a failure, not a skip.

## Checks

| command             | proves                                         |
| ------------------- | ---------------------------------------------- |
| `pnpm format:check` | Prettier formatting (gate only, never rewrite) |
| `pnpm lint`         | ESLint over `src`, `tests`, config             |
| `pnpm typecheck`    | `tsc --noEmit`                                 |
| `pnpm test`         | Vitest fast tier                               |
| `pnpm build`        | production build                               |

`pnpm build` needs `DATABASE_URL` to be set, and needs nothing else. Without
it the NextAuth route's page data cannot be collected and the build fails with
`Error: DATABASE_URL is required`. **No credential is involved**: the value is
never connected to during a build, so a placeholder is enough, which is why CI
passes exactly `postgresql://replace-me`. Measured 2026-09-06 on `main` at
`ad54b7b` — the build succeeds with only that variable set and every `AUTH_*`
variable absent, and fails with it removed.

```bash
DATABASE_URL=postgresql://replace-me pnpm build
```

Never satisfy a check by typing a real credential into a terminal.

Foundation gates added by Phase 1 (N02/N03):

- `node scripts/session-doctor.mjs` — read-only doctor. Anything it cannot
  verify reports **unknown or stale, never success**. Run it at session start.
- `node scripts/check-text-hygiene.mjs` — changed-file gate that fails on a
  missing final newline. It never reformats anything; vendored, generated and
  binary paths are excluded (`--print-excludes` lists them).
- `.speechrelay/manifest.json` — the strict manifest (role, default branch
  `main`, exact toolchain, check commands, central queue URL, env-var names
  only). The doctor validates it against the repo; drift fails the doctor.
- Check evidence is recorded per SHA in `.speechrelay/state/evidence/<sha>.json`
  (schema 1: `sha`, `checks` all `"pass"`). The doctor only reports evidence
  that matches the checked-out SHA; anything else is stale. Evidence and
  session state live under `.speechrelay/state/`, which is gitignored. The
  opt-in producer is `node scripts/session-doctor.mjs --write-evidence`; it
  refuses a dirty tree and writes gitignored, per-checkout local evidence only
  — never shared state. In this repo, build needs its placeholder, so produce
  a green receipt with
  `DATABASE_URL=postgresql://replace-me node scripts/session-doctor.mjs --write-evidence`
  (otherwise build records `fail`).

## Working model — required, not guidance

Future sessions run with **Claude Code (Opus) as orchestrator**, delegating
implementation to CLI models in isolated git worktrees. The following are
measured operational facts from prior sessions, not preferences.

### Roles

The orchestrator **investigates, judges evidence, decides, reviews, verifies,
commits and integrates**. It does not type implementation. Lanes type.

### The three delegate models, and how to route work

All three are capable. Route by **task shape — blast radius and how much
judgement about this repo's invariants is required** — not by a quality
ranking.

| model                         | invocation                                                                                                   | route here                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| **codex `gpt-5.6-terra`**     | `codex exec -m gpt-5.6-terra --sandbox workspace-write --skip-git-repo-check -C <worktree> "$(cat spec.md)"` | multi-file implementation, security-sensitive files, anything where a wrong answer is expensive |
| **opencode `qwen3.8-max`**    | `opencode run -m opencode-go/qwen3.8-max --variant medium "$(cat spec.md)"`                                  | same tier as terra; use to parallelize hard work across lanes                                   |
| **opencode `muse-spark-1.3`** | `opencode run -m opencode/muse-spark-1.3-contributor-free --variant high "$(cat spec.md)"`                   | bounded single-file edits, applying exact text already decided, docs, config, boilerplate       |

**The prefixes are not interchangeable**: qwen is `opencode-go/`, muse-spark
is `opencode/`. Stagger opencode launches. `deepseek-v4-flash` and
`ox-alpha-free` are retired.

Evidence from 2026-09-05: eight lanes, seven on terra and one on muse-spark,
all landed. The muse-spark lane produced an exact 53-line documentation
insertion with zero unintended deletions. Route to it with a precise spec and
it performs.

### Running lanes

```bash
R=/home3/adnan/repos/SpeechRelay; SP=<scratchpad>
git -C $R/speechrelay-control worktree add -b laneN/topic $R/wt-lN <base>
nohup timeout 21600 codex exec -m gpt-5.6-terra --sandbox workspace-write \
  --skip-git-repo-check -C "$R/wt-lN" "$(cat $SP/specN.md)" > $SP/lN.log 2>&1 < /dev/null &
```

- Run **three to six lanes at once** whenever work is independent. Lanes own
  **disjoint file sets** — two agents in one file corrupts it. Work happens in
  **isolated git worktrees** (`wt-lN` above), never in the main checkout.
- `--sandbox danger-full-access` is blocked. `nohup codex exec` needs
  `< /dev/null` or it exits immediately.
- **Lanes have no outbound network and cannot bind a local socket.** The
  orchestrator has neither restriction and must run every network- and
  socket-level verification itself.
- Lanes routinely cannot finish the full check tier inside their foreground
  limit. **That is not a pass.** The orchestrator re-runs it.
- **Lanes hand back a working tree and never commit.** `git merge laneN/topic`
  reports "Already up to date" — expected, not a failure. Copy files into the
  main checkout, re-verify there, commit there. One agent commits at a time.
- **Never `git checkout <file>` inside a running lane's worktree** — it
  silently discards that lane's uncommitted work. Copy the file aside and
  `cp` it back.
- **Kill only on stall**: static log AND clean `git status` AND no CPU. Never
  on elapsed time. Always check exit status — `124` (or `143` through a pipe)
  means the run produced nothing and looks like success if you only read the
  tail.
- Foreground `sleep` is blocked in the Claude Code harness; wait with a
  backgrounded `timeout N bash -c 'while pgrep -f ...; do sleep 20; done'`.
  **Never `pkill -f`** — it has matched and killed the orchestrator's own
  shell, silently skipping the commit that followed.

### Writing a spec that decides

1. Decided values, not options — say which alternatives were rejected and why.
2. **Owned file paths**, plus "touch nothing else".
3. **What must NOT change, and why.**
4. **EDIT vs REWRITE**, explicitly.
5. Verification commands with baselines the orchestrator measured itself.
6. **Prove each new check FAILS against broken input** — a test that passes on
   a broken implementation is worse than no test, and a check that _hangs_
   instead of failing is a defect in the check.
7. **Do not commit. Never `git add -A`** — an untracked `.env` holds live
   credentials.
8. When several lanes need the same numbers, write one fact sheet and append it
   to every spec.

### Reviewing what comes back

- **Read the final file, never the lane's summary of it.**
- **Verify every `file:line` citation** — these models copy bad citations
  through.
- **Check `git diff --stat` line counts against what you expect.** A lane
  silently deleted a trailing newline in two consecutive sessions; the count
  mismatch is the cheap detector, and the hygiene gate above is the cheap
  enforcement.
- Re-run the full verification yourself before committing.

### Session start and end

Start: run `node scripts/session-doctor.mjs`, read the central issue queue,
pick a `status:ready` issue, say which one you are taking. End: update state,
hand off through the issue and the state file (`.speechrelay/state/`) —
**not** through a hand-written prose prompt.

## Hard limits in this repo

- No runtime app code, migrations, content or styling changes from foundation
  work; the doctor, hygiene gate, their tests, and these agent documents are
  the only files Phase 1 touches here.
- Never change a lockfile to add the scripts above — they are dependency-free
  Node builtins.
- No cloud mutations, nothing that costs money. Never invent a measurement, a
  benchmark, a cost, or an issue number.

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
