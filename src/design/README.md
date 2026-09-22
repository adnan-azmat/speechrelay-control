# SpeechRelay design system

This file is the mechanics: supplier, vendoring, pins. What the design should look like and why is in `DESIGN_PRINCIPLES.md` next to it, which is required reading before front-end work in any of the five repositories.

The supplier of this directory is `speechrelay-www`. The copies in `speechrelay-control`, `speechrelay-play`, `speechrelay-docs` and `speechrelay-status` are vendored from it byte-for-byte: change the design system in `speechrelay-www` first, commit it there, then update each consumer. The five public apps are separate repositories and separate Vercel projects, there is no private package registry, and publishing a public npm package is an outward-facing action that has not been authorised, which is why the files are copied rather than imported.

## Brand assets

`icon.svg`, `apple-icon.png`, `favicon.ico` and `opengraph-image.png` are the icons and the share card (#152). They live here so all five sites show the same mark, but Next serves them by file name from `src/app/`, so each repository also keeps a copy there and its `tests/brand-assets.test.ts` fails if the two drift. `speechrelay-control` takes the icons and no share card on purpose: it is `noindex` (#131) and nothing should encourage sharing a dashboard link. `speechrelay-status` is not deployed and has the icons so it matches the others the day it is.

All four come from the one owner-approved drawing — transcript turns, alternately indented on a 24-unit grid, `stroke-width` 2.6 with round caps — whose authority is `SiteMark` in `site-chrome.tsx`. Changing the drawing goes back to the owner.

- `icon.svg` is the three-turn compact form, written by hand. It carries both modes itself in a `prefers-color-scheme` block, because a tab strip has no page behind it to take a mode from.
- `apple-icon.png` is those three turns on a paper tile, because an app icon is composited onto a background the design does not control.
- `favicon.ico` is **not** a scaled-down vector: at 16px the round caps and the gaps between turns smudge together, so its 16 and 32px bitmaps have their bars placed on whole pixels.
- `opengraph-image.png` is the four-turn mark with the wordmark and the site description, set in Source Serif 4 at 600 and converted to outlines so the card depends on no installed font. It carries no number and no claim, as the content rule requires of anything published.

They were made with a throwaway script — fontTools to instance the variable font and take glyph outlines, `rsvg-convert` to rasterise, Pillow for the two bitmaps. It is not committed: it needs Python, librsvg and Pillow, none of which this repository has or should gain. Redrawing these is rare and deliberate, and the geometry above with `SiteMark` is everything needed to do it again.

## Pins

`manifest.json` is not copied. In each repository it records the file hashes and, under `supplier.revision`, the supplier commit that copy was taken from (`null` in the supplier itself). `tests/design-system.test.ts` checks the local files against it offline. Only a comparison with the supplier shows that a copy still matches it, so in a consumer run `node scripts/vendor-pin.mjs check --supplier ../speechrelay-www`, and adopt a newer supplier commit with `node scripts/vendor-pin.mjs update --supplier ../speechrelay-www`. In the supplier, run `node scripts/vendor-pin.mjs rehash` after changing a file here.

## Conversation audio

`RecordedTranscriptReplay` uses the authored Café example selected in #223.
Its cue times are in `transcript-cues.json`; they illustrate speech and are not
measured transcription latency. The marketing and playground variants use three
and two synthetic voices respectively. Each host that renders the component must
serve its matching `public/audio/conversation-cafe-{variant}.mp3` from its own
origin. The marketing asset lives in www and the playground asset in play; the
other consumers vendor the component but do not render it or load audio.

Authoring uses Kokoro 0.9.4 (Apache-2.0 model), voices af_heart, am_fenrir and
af_bella. Model revision f3ff3571791e39611d31c381e3a41a3af07b4987. Deterministic
filtered room noise and synthesized cup rings provide the ambience. Reproduction,
word timing and mix measurements are in workspace
`docs/planning/2026-09-23/cafe-final/`; the model and engine are not runtime assets.
