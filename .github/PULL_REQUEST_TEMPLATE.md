## What and why

<!-- One paragraph. Link the central issue — sibling repos keep no tracker. -->

Central issue: https://github.com/adnan-azmat/speechrelay/issues/REPLACE_ME

## Evidence — actual observed output, not a summary

"Not run" is distinct from "passed". Paste real output or say it was not run.

```text
pnpm format:check:
pnpm lint:
pnpm typecheck:
pnpm test:
node scripts/session-doctor.mjs:
node scripts/check-text-hygiene.mjs:
```

## Reviewer checklist

- [ ] Read the final files, never the lane's summary; verified every `file:line` citation.
- [ ] `git diff --stat` line counts match expectations (cheap detector for silently dropped trailing newlines).
- [ ] Only the owned paths named in the issue/spec were touched.
- [ ] No lockfile, runtime, migration, content or styling changes unless the issue owns them.
- [ ] New checks were proven to FAIL against broken input, not only to pass.
- [ ] Lanes did not commit; one agent re-verified in the main checkout and committed there.
- [ ] No unmeasured numbers introduced in user-visible copy.
