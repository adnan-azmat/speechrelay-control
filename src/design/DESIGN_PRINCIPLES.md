# SpeechRelay design principles

The mechanics of this design system — who supplies it, how the copies are
pinned, how to rehash — are in `README.md`. This file is the other half: what
the design should look like and why. It is written for whoever is implementing
a front-end ticket, human or agent, on any tool.

Read this before starting front-end work in `speechrelay-www`,
`speechrelay-control`, `speechrelay-play`, `speechrelay-docs` or
`speechrelay-status`. Nothing here needs a particular tool. If you are on
Claude Code you can also load the `frontend-design` skill, which covers the
same ground in more general terms; this file is the SpeechRelay-specific
version and it wins wherever the two differ.

## What this product is

SpeechRelay turns live, overlapping speech into text. The subject matter is
conversation as it happens: several voices, turn-taking, words that arrive a
moment late and then settle. Design decisions should come from that, not from
what a dark SaaS dashboard usually looks like. When you are choosing between
two treatments, prefer the one that says something true about speech arriving
over time.

The audience is developers evaluating an API, and the primary job of every page
is to let them find out quickly whether this does what they need and how to
start.

## The identity: Transcript

The owner chose this direction on 2026-09-18 from three that were drawn
(`dicon_serve/docs/DECISIONS.md`, "The identity is Transcript"). It is the
reason the tokens have the values they have, and a reviewer should be able to
read this section and predict what a new page ought to look like.

**The argument.** What the product makes is a document. So the identity is a
document: paper, ink, a serif for the words people read, and rules and indents
instead of cards. Every competitor in this space is a dark console; this is the
one that looks like the thing it produces. That is also the discipline — if a
treatment would not appear in a printed interview transcript, it needs a reason
to appear here.

**Two modes, same document.** Paper is the default, and it is what
`speechrelay-www` and `speechrelay-docs` use. Ink is the same document after
dark, and the app surfaces — `speechrelay-play` and `speechrelay-control` — opt
in by setting `data-mode="ink"` on `<html>`. Every token name carries the same
job in both modes, so no page module ever branches on the mode. A change to
either mode is checked in both.

**Typefaces.** Source Serif 4 sets the words the product produces: headings,
and transcript output. IBM Plex Sans runs the interface around them, and IBM
Plex Mono sets code, timestamps and data. The split is the point — output and
chrome are never mistaken for each other.

**What each colour is for.** Every token has exactly one job:

- **Act** is the green. Links, the primary button and the focus ring, and
  nothing else. The focus ring shares the accent's value but not its form: a
  ring is always an offset outline, never a fill. That is how the two roles
  stay distinct without spending a second hue.
- **Capturing** is the red, and it appears only while audio is actually
  arriving. It is a state of the _session_, not of the page.
- **Success, danger and info** are the three states a page reports about
  itself. Danger shares the capture red, because a page gets one "look here
  now" colour and a second red would weaken both. Success is deliberately not
  the accent green: a success note and a link appear in the same view, so they
  cannot be the same colour, and `tests/contrast.test.ts` holds them at least
  60 degrees of hue apart. None of the three is ever the only cue.
- **Speaker** is a set of eight, because one audio may carry one to eight
  speakers (owner, 2026-09-18). Nothing visual may encode two, or four.
- Everything else is paper, ink and rule. Colour is how you point at the one
  thing that matters; most of a page should have none.

**The two borders are not interchangeable.** `--color-border` is a rule between
blocks. It is quiet on purpose, it measures about 1.3:1, and it may never draw a
boundary that must be perceived. `--color-control-border` draws every such
boundary — a control's edge, the table cell grid, a code-block edge — and clears
the 3:1 non-text floor on every surface. Using the block rule for one of those is
the defect #149 measured in the old palette.

**What this design deliberately does not do.** No cards: a rule and an indent
carry structure at a fraction of the visual cost, and identical rounded
rectangles are how a page stops having hierarchy. No gradient, no shadow as
decoration, no page-load entrance sequence. No colour-only state anywhere —
every speaker turn carries the speaker's name beside its coloured rule, because
eight hues cannot be told apart at a glance and nobody should have to. Past
eight the set repeats and the name does the work alone.

### Measured contrast

WCAG 2.1, computed over every token pair, against each of the three surfaces
the token can sit on; the figure below is the **worst** of those three, so a
token is safe anywhere it is used. Text needs 4.5:1 and non-text marks need
3:1. These numbers are not maintained by hand: `speechrelay-www`'s
`tests/contrast.test.ts` parses `tokens.css` and re-measures every pair, so a
value changed without re-measuring fails the suite rather than the page.

| token                              | paper   | ink     | floor |
| ---------------------------------- | ------- | ------- | ----- |
| `--color-text`                     | 13.87:1 | 14.08:1 | 4.5   |
| `--color-muted`                    | 5.49:1  | 6.33:1  | 4.5   |
| `--color-accent`                   | 6.12:1  | 7.25:1  | 4.5   |
| `--color-accent-ink` on the accent | 7.06:1  | 8.63:1  | 4.5   |
| `--color-live`                     | 4.79:1  | 5.18:1  | 4.5   |
| `--color-live-ink` on live         | 5.53:1  | 6.17:1  | 4.5   |
| `--color-success`                  | 5.47:1  | 8.86:1  | 4.5   |
| `--color-danger`                   | 4.79:1  | 5.18:1  | 4.5   |
| `--color-info`                     | 6.85:1  | 7.47:1  | 4.5   |
| `--color-control-border`           | 3.45:1  | 3.44:1  | 3.0   |
| eight speakers, worst of the set   | 4.97:1  | 6.63:1  | 4.5   |

Each state colour also has an ink for text written on top of it, and those
pairs are measured too: success 6.31:1 paper / 10.55:1 ink, danger 5.53:1 /
6.17:1, info 7.91:1 / 8.90:1.

`--color-border` is about 1.3:1 in both modes and is excluded deliberately: it
is a rule, not a control edge or text, and nothing that must be perceived may
depend on it.

Two values differ from the sheet the owner approved, both because the drawn
number did not survive measurement against the inset surface: the paper control
border moved from `#8f8878` (2.80:1 on the inset, under the floor) to
`#807966`, and the ink one from `#6e6e66` (3.07:1, over the floor with no
margin) to `#76766d`. Nothing else about the direction changed.

## Hard invariants — these are not style preferences

These constrain every choice below. Breaking one is a defect, not a trade-off.

- **The front ends make no third-party network call of any kind.** No
  trackers, no third-party scripts, no remote images, no embedded services, no
  font CDN, and no analytics except one: cookieless page-view counts from
  Vercel Web Analytics, loaded by `site-analytics.tsx` from the site's own
  origin (`/_vercel/insights/*`), with query strings dropped and identifier
  paths shortened (owner, 2026-10-04, #313). On `speechrelay-www` this is
  partly enforced by `tests/content-policy.test.tsx`, which asserts that the
  rendered home page embeds no script, image or stylesheet, that every
  absolute link points at a `speechrelay.online` origin, and that no other
  module adds a script or an analytics package.
- **Fonts are served from our own origin or from the system.** A typeface under
  an open licence — for example the SIL Open Font License — may be used if its
  files are committed to the repository and served same-origin. Google Fonts,
  `next/font/google` and any other third-party font request stay forbidden
  (owner, 2026-09-18). Three faces are committed next to `tokens.css` under the
  SIL Open Font License, with their notices in the `OFL-*.txt` files beside
  them: Source Serif 4 and IBM Plex Sans as variable-weight Latin subsets, IBM
  Plex Mono at one weight. Every stack still ends in a system fallback, which
  is what renders during the `font-display: swap` period.
- **No unmeasured claims.** No performance, accuracy, latency, capacity or
  comparison numbers that are not measured, no testimonials, no customer logos.
  On `speechrelay-www` the rule is stricter than it sounds:
  `tests/content-policy.test.tsx` fails on any digit in the rendered home page
  or its metadata, and on claim words such as "real-time", "fast", "instant"
  and "accurate". Design must not create a slot that can only be filled by a
  claim — do not build a "3x faster" stat band or a logo wall and then look for
  content.
- **The design system has one supplier.** Change `src/design/` in
  `speechrelay-www`, commit, `node scripts/vendor-pin.mjs rehash`, then update
  each consumer's pin. Never edit a vendored copy, and never make parallel
  edits to the same design file in two repositories.
- **A push to `main` publishes.** `speechrelay-www`, `speechrelay-docs`,
  `speechrelay-play` and `speechrelay-control` auto-deploy on push; there is no
  staging step to catch a visual regression. (`speechrelay-status` is not
  deployed.) Review the change, in a browser, before you push.

## Typography

Three families, each with a stated job: `--font-serif` for the words the
product produces, `--font-sans` for the interface, `--font-mono` for code,
timestamps and data. A fourth needs an argument, not a preference.

- **Use the scale.** Sizes come from the `--text-*` tokens. If a page needs a
  size that is not in the scale, that is a signal to change the scale in the
  supplier, not to write `font-size: 2.4rem` in a page module.
- **Set headings deliberately.** Size alone is not hierarchy. Weight, tracking
  and leading carry as much of it. Large sizes want tighter tracking and
  tighter leading than body text; body text at the prose measure wants roughly
  1.5–1.6.
- **Respect the measure.** `--measure` is `68ch` and exists so prose does not
  run the width of the viewport. This applies to transcript output too — the
  text the product generates is the most-read text on the site and deserves the
  most readable setting, not the widest container available.
- **Give output its own voice.** Transcript text takes `--font-serif`, code and
  data take `--font-mono`, and the chrome around them stays in `--font-sans`.
  That separation is the whole reason there are three families.

Avoid these, which are the commonest tells of a generated page:

- Accenting a single word in a headline in a different colour or weight.
- Tracked-out ALL-CAPS eyebrow labels above headings.
- A label above content that only restates the content, or restates the
  wordmark the user just read in the header.
- Meta strings joined with middle dots, and a `→` glued onto link text.

## Colour

- **Every token has one stated job.** Before adding a colour, say what it is
  for; before reusing one, check it is not already doing three other jobs. An
  accent that marks links, primary buttons, focus rings and data marks at once
  marks nothing.
- **Restraint is the default.** Most of the interface is background, text and
  border. Colour is how you point at the one thing that matters on a screen.
- **Never colour alone.** Any state conveyed by colour — speaker identity,
  session status, success and failure — also carries a label, a shape or a
  position. Assume the reader cannot distinguish your two blues.
- **Check contrast and write the number down.** Every foreground/background
  pair meets WCAG AA for its text size. Record measured ratios next to the
  tokens so the next person does not have to re-derive them.
- **Elevation is information.** More than one surface level exists so that a
  primary panel can outrank a secondary one. If everything is the same surface
  with the same border and the same radius, you have removed your own ability
  to show hierarchy.

## Spacing and layout

- **Space comes from the `--space-*` tokens.** No ad-hoc rem values in page
  modules.
- **Rhythm encodes structure.** The space above a section heading should be
  clearly larger than the space between two paragraphs inside it. If a reader
  cannot see where a section starts without reading it, the spacing is wrong.
- **One column system.** Page chrome and page content share their edges. A
  prose surface and an application surface may use different widths, but that
  is two documented widths, not five accidental ones.
- **Mobile is not an afterthought.** Every page works at 375px with a real side
  gutter and no horizontal page scroll. Check it before you call the work done.

## Structure, not decoration

Borders, rules, numbering, labels and dividers should encode something true
about the content.

- Numbered markers (01 / 02 / 03) belong only on content that is genuinely a
  sequence. Three features are not a sequence.
- Do not chop unrelated content into identical rounded cards. If hero,
  features, and a warning all render as the same surface-plus-border-plus-radius
  rectangle, the page has no hierarchy and reads as a template.
- One border-radius applied to everything regardless of role is the same
  mistake in a different property.

## The control contract

Every control on every site — button, link styled as a button, chip, field —
obeys this. `site-chrome.module.css`'s `.button` and `.buttonSecondary` are the
reference implementation; copy their behaviour rather than inventing a second
one.

- **Geometry comes from tokens.** `--control-radius` is the corner and
  `--control-height` is the minimum height. There is no `--radius-pill` any
  more: the owner retired the 999px pill on 2026-09-18, and nothing else sets a
  radius on a control.
- **The edge is `--color-control-border`**, never `--color-border`.
- **Default.** A primary control is filled with the accent and writes in
  `--color-accent-ink`. A secondary one is the page with a control edge. There
  is at most one primary control in a view.
- **Hover** darkens the edge to `--color-text`, and a secondary control also
  takes the inset surface. A filled control does not underline itself.
- **Active** shifts the label down one pixel. That is the whole press feedback,
  and it needs no animation.
- **Disabled** drops the fill for the inset surface with muted text, set in
  `base.css` for `button:disabled` and `[aria-disabled="true"]`. It does not
  dim, because a control a reader cannot act on is exactly when they need to
  read what it would have done.
- **Focus** draws `--focus-ring` at `--focus-ring-offset`, outside the
  control's own edge, on every surface including a filled one.

Every state changes something besides colour: hover moves the edge, active
moves the label, disabled removes the fill, focus adds a ring.

## Motion and interaction

- **Motion answers an action.** Something opening, saving, confirming or
  changing may move, because the movement shows what changed. Page-load
  entrance sequences, per-section scroll reveals and blanket hover transitions
  on every card are the generated-page default — do not add them.
- **One memorable moment, at most.** If the page needs an orchestrated moment,
  it gets one, and everything around it stays quiet.
- **Honour `prefers-reduced-motion`.** Under it, non-essential motion stops
  entirely, and any information the motion carried is still available as text
  or as a static state.
- **Every interactive element has real states.** Hover, active, focus-visible
  and disabled are distinct and deliberate. A filled button does not respond to
  hover by underlining itself. The focus ring is always visible, including on
  filled backgrounds.
- **Live output must not shout.** Streaming transcript text is not announced
  word by word to assistive technology, and settled text does not re-render or
  reflow as new text arrives.

## Writing

Words in the interface are design content.

- Name things the way a user would: "session history", not "blob retention
  sweep". Never show internal vocabulary — `partial`, `final`, `worker`,
  `speaker_0` — to a user.
- Active voice, sentence case, plain verbs. A control says what happens:
  "Save changes", not "Submit". The name stays the same through the whole flow,
  so a "Publish" button produces a "Published" confirmation.
- Errors explain what happened and what to do about it, in the interface's
  voice. They do not apologise and they are never vague. Do not report a
  worklet failure as a microphone permission problem.
- An empty state is an invitation to act, not a shrug.
- Say only what is true of the product today. A screen never offers something
  that is not built; where a capability is not open, the page says so and
  points at what is.

## Accessibility floor

Not optional, and not a separate ticket:

- One `main` landmark per page; the skip link lands on it.
- Headings describe the real structure; levels are not chosen for size.
- Everything reachable and operable from the keyboard, in visual order, with a
  visible focus ring.
- Status changes are announced politely; failures assertively; streaming
  content not at all.
- Colour is never the only channel. Contrast meets AA.

## Before you call it done

1. Look at the page at 375px, 768px and 1440px. Write down what you saw.
2. Tab through it. Can you always see where you are?
3. Turn on `prefers-reduced-motion`. Does anything still move?
4. Ask whether a stranger would guess this page belongs to the same product as
   the other four sites.
5. Ask whether any part of it is the generic default you would have produced
   for any other brief. If it is, change that part and say why in the commit.
6. Remove one thing. There is usually one decoration that is not carrying its
   weight.
