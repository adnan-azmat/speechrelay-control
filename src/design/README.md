# SpeechRelay design system

This directory is the canonical design-system copy. The five public apps are separate repositories and separate Vercel projects. There is no private package registry, and publishing a public npm package is an outward-facing action that has not been authorised. For that reason, consumers vendor this directory byte-for-byte, using the established `contracts/v1/` pattern.

`manifest.json` checks that a repository's vendored copy is internally consistent. It cannot prove that a consumer still matches this canonical supplier: it hashes the consumer's own files against its own metadata. Cross-repository drift is caught by updating every consumer in the same change with `cp` followed by `cmp`, and by reviewer inspection.
