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

## Hard invariants — these are not style preferences

These constrain every choice below. Breaking one is a defect, not a trade-off.

- **The front ends make no third-party network call of any kind.** No
  analytics, no trackers, no third-party scripts, no remote images, no embedded
  services, no font CDN. On `speechrelay-www` this is partly enforced by
  `tests/content-policy.test.tsx`, which asserts that the rendered home page
  embeds no script, image or stylesheet and that every absolute link points at
  a `speechrelay.online` origin.
- **Fonts are served from our own origin or from the system.** A typeface under
  an open licence — for example the SIL Open Font License — may be used if its
  files are committed to the repository and served same-origin. Google Fonts,
  `next/font/google` and any other third-party font request stay forbidden
  (owner, 2026-09-18). Until a typeface is chosen with the visual identity, the
  stack is `--font-sans` and `--font-mono`, which are system stacks, so the
  personality has to come from the setting.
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

One family, used well, beats two used casually.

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
- **Give output its own voice.** Transcript text, code and data should be
  typographically distinguishable from the interface chrome around them.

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
