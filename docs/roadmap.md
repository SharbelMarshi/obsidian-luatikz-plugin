# Roadmap

Written 2026-12-05 from measurements against the code as it stands. Every
number below came from running something, not from reading the source and
guessing. Each item says what it costs, what it risks, and how you would know
it worked.

Ordering follows one rule: **a feature that exists but never fires is cheaper
to fix than a feature that does not exist, and worth more than one you have
not built.** Two of the three biggest wins here are already written and simply
unreachable.

---

## Contents

- [Measurements](#measurements)
- [Phase 0 — Land what exists](#phase-0--land-what-exists)
- [Phase 1 — Make the freehand tool fire](#phase-1--make-the-freehand-tool-fire)
- [Phase 2 — The component library](#phase-2--the-component-library--done) — **done**
- [Phase 2b — Pin anchors](#phase-2b--pin-anchors--done) — **done**
- [Phase 3 — Draw what you cannot edit](#phase-3--draw-what-you-cannot-edit--done) — **DONE**
- [Phase 4 — Edit named coordinates](#phase-4--edit-named-coordinates--done) — **DONE**
- [Phase 5 — Scope](#phase-5--scope--done) — **DONE**
- [Phase 6 — Editor functionality](#phase-6--editor-functionality--done) — **DONE**
- [Phase 7 — Housekeeping](#phase-7--housekeeping--done) — **DONE**
- [Not on this list](#not-on-this-list-deliberately)

---

## Measurements

### Coverage

Fifteen hand-written diagrams covering what people actually put in notes —
shapes, arrows, styled nodes, scopes, flowcharts, circuits, plots, curves,
grids, relative and named coordinates.

| | |
|---|---|
| Statements parsed | 37 |
| Locked (not visually editable) | 10 (27%) |
| Fully editable diagrams | 9 of 15 |

| Count | Lock reason |
|---|---|
| 5 | inside a scope environment |
| 2 | path syntax outside the supported subset (named coordinates) |
| 1 | node syntax outside the supported subset (`[right=1cm of a]`) |
| 1 | `\foreach` loops are source-only |
| 1 | nested `axis` environment |

*Measured before phases 3–7. Of the ten, nine are now editable: scopes
(Phase 5), named coordinates and relative placement (Phases 3.1 and 4), and
polar coordinates (Phase 3.2). `\foreach` and a nested `axis` environment
stay source-only, which is correct — one is control flow, the other another
package's environment.*

A lock is not the whole story. `resolveLockedGhosts` gives some locked
statements an approximate outline so they still appear. Whether a statement
gets one decides how bad the lock is:

| Case | Locked | Drawn on the wireframe |
|---|---|---|
| Scope, numeric contents | yes | **yes** |
| `\draw (a) -- (b);` | yes | **no** |
| `\draw (0:1) -- (90:1);` | yes | **no** |
| `\foreach` | yes | **no** |

### Shape recognition

`recognizeStroke` run against twelve synthetic strokes — line, steep line,
square, wide rectangle, triangle, diamond, pentagon, circle, small circle,
ellipse, open arc, scribble — at four levels of hand-wobble:

| Wobble | Correct |
|---|---|
| ±0 cm | 12 / 12 |
| ±0.05 cm | 12 / 12 |
| ±0.12 cm | 12 / 12 |
| ±0.22 cm | 11 / 12 |

**The recognizer works.** See Phase 1 for why nobody sees it.

### Component library

| | |
|---|---|
| Components in the plugin's Circuit menu | **19** |
| Bipole names the canvas recognizes (aliases) | 54 → 21 glyphs |
| Bipole families circuitikz ships | **108** |
| Node shapes circuitikz ships | **88** |
| Electrical components tikzmaker.com exposes | ~250 across 22 categories |

### Dead code

12 exported functions appear exactly once in the whole repository — their own
declaration. About 100 lines, of which one function is 61.

*Phase 7 removed all of them, plus a thirteenth and four helpers the removal
exposed, and added `scripts/test-unused-exports.mjs` so the count cannot
climb again silently.*

---

## Phase 0 — Land what exists — **the only one left**

**Nothing else here can be validated until this is done.**

Roughly 1,150 changed lines across 18 files plus 6 untracked ones. The CI
workflows have never executed — they cannot, until they are on a branch.

*Still true, and larger now: phases 1–7 are all in the same working tree, so
the figures below understate it. Nothing has been committed — on instruction
— which means the suite and `npm run build` are the only things that have
ever checked any of this.*

Four separable pieces are stacked in one working tree with no review boundary:

1. Security and repository hygiene — `-no-shell-escape`, circuitikz detection
   fix, README links, CI and release workflows.
2. Colour palette — `colorPalette.ts`, document colour registry, exact
   `\definecolor` output, Style-panel swatch bands.
3. Circuit symbol atlas — generator, generated atlas, the
   `toSegmentPrimitives` rewrite, regenerated icons, `oscope` and `battery`
   naming fixes.
4. Conditional package loading — `heavyPackages.ts`, the preamble change, the
   renderer retry.

**Verify:** CI green on each branch; the release workflow produces a draft
with `main.js`, `manifest.json` and `styles.css` attached.

---

## Phase 1 — Make the freehand tool fire — **DONE**

*Landed 2026-12-05. `toolEnd` now recognizes on release; Escape puts the raw
stroke back in place; a **Snap to shapes** switch sits beside Freehand
smoothing in the Style panel. Six tests in `test-visual-editor-dom.mjs` cover
it, verified against a control run with the change reverted.*

*One thing that turned up in the process: a wobbly straight stroke is a bad
test probe, because `generateFreehandStatement` already collapses it to a
plain `--`. The snap and the raw stroke are then textually identical, and a
test using one passes whether or not snapping works. The new tests use a
circle, where `circle[radius=…]` and a chain of Béziers cannot be confused.
The pre-existing hold-to-snap test has this weakness; the new held-snap test
covers that path properly.*

**Smallest change on this list. Probably the largest perceived improvement.**

The recognizer scores 12/12 at realistic wobble. It is not weak. It is
unreachable.

`toolEnd` for a freehand gesture does this:

```ts
case 'freehand': {
    this.clearFreehandHold();
    if (gesture.recognized) {          // set only by the hold timer
        this.commitRecognizedShape(gesture.recognized);
        break;
    }
    // …otherwise commit the raw wobbly stroke
}
```

`gesture.recognized` is set in exactly one place: a `setTimeout` of
`FREEHAND_HOLD_MS` (600 ms) armed from `toolMove`. So the only way to get a
clean shape is:

1. draw the shape,
2. **keep the pointer down**,
3. hold perfectly still for 600 ms,
4. then release.

Draw a circle and lift — what every person does — and `recognizeStroke` is
never called at all. **Recognition on release does not exist.**

### The work

1. **Recognize on release.** Call `recognizeStroke` in `toolEnd` when the hold
   timer never fired. This is a handful of lines and it is the whole fix.
2. **Make it reversible, visibly.** Snapping silently would be worse than not
   snapping — someone who wanted the wobble has lost it without being told.
   Commit the shape and announce "Snapped to circle — undo to keep freehand".
   The announcement channel already exists (`this.announce`).
3. **Keep the hold gesture** as the "snap now, while I'm still drawing" path.
   It is good; it is just not the only way in.

Only after those three is the recognizer itself worth touching. If it needs
anything, it is arcs and open curves — the one case it correctly declines
today, and the one a diagram tool wants most after line and circle.

- **Touches:** `toolEnd` in `src/visual/visualEditor.ts`; `shapeRecognition.ts`
  only if arcs are added
- **Risk:** low
- **Verify:** extend `test-shape-recognition.mjs` to drive a stroke through
  the gesture path and assert a clean primitive lands without any hold

---

## Phase 2 — The component library — **DONE**

19 components became **218**, and the editor now recognises **241** `to[...]`
spellings when reading somebody else's diagram.

### What shipped

**One catalogue.** `src/visual/circuitCatalog.ts` is the single source of
truth: one row per component with its id, label, category, circuitikz name,
search keywords and the characters its symbol carries. The atlas generator,
`sceneGeometry.ts`, the editor's menu and `heavyPackages.ts` all read from it,
so adding a component is one row plus `node scripts/generate-circuit-symbol-atlas.mjs`.
The four tables this replaced (`GLYPH_BIPOLES` and `ICON_GLYPHS` in the
generator, `BIPOLE_GLYPHS` in `sceneGeometry.ts`, `CIRCUIT_COMPONENTS` in
`visualEditor.ts`) are gone.

**The generator asks circuitikz what exists.** Guessing component names is how
`to[oscilloscope]` shipped — a name circuitikz does not define, which drew a
circle on the canvas and then failed to compile. The generator now dumps
LuaTeX's own macro hash table (`tex.hashtokens()` via `\directlua`) and reads
every `/tikz/<key>` style body out of it: **428 bipole keys and 399 node
shapes**. Every catalogue row is checked against that list before anything is
compiled, so a typo is a build failure.

The same dump gives the aliases. A bipole style's body names the symbol it
draws, and grouping on that name — not on the path macro — puts `R`,
`resistor` and `american resistor` together while keeping `american resistor`
(symbol `resistor`) apart from `european resistor` (symbol `generic`), which
share circuitikz's generic bipole path. Four generic keys (`voltage source`,
`current source` and the two controlled ones) resolve through a TeX
conditional on the american/european option; the generator takes the branch the
preamble actually compiles. Hand-listing these got 40 spellings; reading them
gets 241, and they cannot fall behind an upstream synonym.

**Node shapes have their own atlas path.** A node is compiled as
`\node[<shape>] at (0,0) {};` inside a reference rectangle of known size, and
its geometry is recorded *around its origin* — which is the point a wire
attaches to, not the middle of its body. That distinction is the whole reason
for the reference rectangle: a ground hangs entirely below its point, `vcc`
rises entirely above it, and a logic port's origin is its output pin with the
body to the left. Inferring the origin from the page instead was off by 0.46 pt,
enough to lift a junction dot off the wire it marks.

**One compile, not 216.** `standalone` puts each picture on its own page, so
the generator compiles the whole catalogue in a single LuaLaTeX run and pulls
the pages out with `pdftocairo -f N -l N`. A run per component would have been
three minutes of reloading circuitikz.

**Search, categories and recents.** The menu has a search box that matches
labels, keywords and the circuitikz key itself (`ldr` → photoresistor, `D*` →
diode); every term must match, so two words narrow rather than widen. Enter
takes the first match. Escape clears the query first and only closes the menu
on a second press. Twelve category headings, each hidden when a search empties
it. A Recent row keeps the last eight components picked. Every button's
tooltip shows the circuitikz name it writes, so the menu doubles as a way to
learn the keys.

**A fixed bug found on the way.** A parsed node object rendered as a `nodeMark`
carrying its text — and a circuit node has no text, so a placed
`\node[ground]` was *invisible* on the wireframe once reparsed. It showed
during the hover preview and then vanished on commit. `resolveNodeGeometry`
now draws the shape's compiled glyph. Pre-existing, and it would have made 79
new node components look broken.

Also pre-existing, and caught by an existing test: the first version of the
widened package detector used `[a-z]*ground`, which matches `\node[background]`
— a plain TikZ option — and would have pulled circuitikz into every diagram
using the backgrounds library.

### What the categories hold

| Category | Count | |
|---|---|---|
| Passive | 27 | resistors, capacitors, inductors, fuses, sensors |
| Sources | 25 | independent, dependent, AC waveforms, cells, solar |
| Transistors | 24 | MOS, BJT, JFET, IGFET, IGBT, HEMT, UJT, valves |
| Diodes | 22 | plain/empty/stroke variants, Zener, LED, thyristor, triac |
| RF & lines | 19 | lines, attenuators, antennas, couplers, transformers |
| Blocks | 19 | filters, converters, ADC/DAC, DSP, FFT |
| Logic | 18 | gates (american + european), Schmitt, flip-flop, chips |
| Transducers | 16 | lamps, audio, piezo, and the mechanical set |
| Grounds & terminals | 15 | ten ground variants, rails, dots, connectors |
| Switches | 15 | contacts, push buttons, relay, rotary, jumpers |
| Meters | 10 | ammeter, voltmeter, ohmmeter, scope, probes |
| Amplifiers | 8 | op amp, FD, instrumentation, transconductance |

### Verified

- `test-circuit-symbols.mjs`: catalogue integrity (unique ids, exactly one
  placement, category in the menu order), all four generated tables agree with
  it, the alias groupings are right (`european resistor` ≠ `american resistor`,
  the three diode variants stay distinct, the three battery symbols stay
  distinct), node origin semantics, plain bipoles draw a bare wire, and every
  icon belongs to a catalogue row with leads iff it is a bipole.
- `test-lualatex-compile.mjs`: **all 218 components compile**, in one picture,
  through the plugin's own wrapper — which also proves the detector fires on
  the catalogue's own output. The catalogue is committed and the generator
  needs a TeX installation, so nothing else proved the file on disk still
  compiles.
- `test-visual-editor-dom.mjs`: search by label, keyword, node-shape name and
  circuitikz key; multi-term narrowing; no visible section without visible
  items; the empty state; Enter-to-pick; two-stage Escape; recents ordering,
  deduplication and placement; a transistor placed as a node and drawn around
  its point; a ground drawn entirely below its point.
- `test-heavy-packages.mjs`: unchanged contract, with the example of an
  undetected shape moved from `muxdemux` (now catalogued) to `magnetron`.

Bundle cost: **+127 KB** (7.72 → 7.85 MB, +1.6%) for 216 compiled symbols,
241 alias entries and 216 generated icons.

### Corrected since

- **The resistor geometry override is gone.** The editor used to write
  `\ctikzset{bipoles/resistor/height=.16, bipoles/resistor/width=.6}` into a
  fence alongside the first `to[R]`, shrinking the zigzag to roughly half of
  circuitikz's `.3`/`.8`. circuitikz strokes the symbol at a weight meant for
  the full height, so the result was a thick squiggle whose teeth barely rose
  above its own leads — at note size it stopped reading as a resistor at all.

  The override existed so the compiled symbol would match the canvas glyph.
  That reason died with the generated atlas, which traces whatever the
  preamble sets: remove the line, regenerate, and the two agree at stock
  proportions. The regeneration moved exactly what it should — the resistor
  (half-width 0.434 → 0.574, teeth 0.112 → 0.21 cm), the two transformer
  variants that draw a resistor body, and three icon paths. Nothing else in
  the 3,900-line table changed.

  It also removes a cross-contamination nobody would have expected: the
  `\ctikzset` is fence-wide but was triggered only by `to[R]`, so placing a
  plain resistor silently resized every variable resistor and photoresistor
  already in the picture.

### Deliberately left

- **Persisted recents.** In memory per editor instance. Persisting means
  plugin settings plumbing; worth doing, separate change.
- **The remaining ~190 bipole spellings.** They belong to symbols not in the
  catalogue (cute/european variants of catalogued parts, the jumper family,
  quantum meters). They fall back to the generic box, which reads as "a
  component is here". Adding one is a catalogue row.

- **Touched:** `src/visual/circuitCatalog.ts` (new),
  `scripts/generate-circuit-symbol-atlas.mjs`, `circuitSymbolAtlas.generated.ts`,
  `sceneGeometry.ts`, `icons.ts`, `visualEditor.ts`, `heavyPackages.ts`,
  `styles.css`, four test files

---

## Phase 2b — Pin anchors — **DONE**

Phase 2 placed a transistor and left the wiring to the user. This makes a wire
dropped on a terminal *stay* on it:

```tikz
\node[nmos] (Q1) at (1, 1) {};
\draw (-2, 1) -- (Q1.gate);
```

### What shipped

**Terminal positions, measured not guessed.** The atlas generator gained a
second pass: for every node shape in the catalogue it asks circuitikz where
each anchor of that shape's pin family actually is, via
`\pgfpointanchor{probe}{<anchor>}` under `\makeatletter`, and stores the
offsets in cm. **175 pins across 54 shapes.** Pins within 1e-4 cm of the
origin are dropped as uninformative.

The anchor *names* cannot be derived from the positions, which is why
`PinFamily` is a catalogue field rather than something the generator infers:
circuitikz defines `base`/`collector`/`emitter` on an `nmos` at the same three
points as `gate`/`drain`/`source`, so deduplicating by position would pick an
arbitrary one of each pair.

**References in the scene model.** `CoordinateToken` gained `ref`, and the
parser resolves `(Q1)` and `(Q1.gate)` against a per-picture name map,
iterating node references to a fixed point before resolving path references.
A reference it cannot resolve locks the statement with a reason naming the
cause instead of silently placing it at the origin. `\coordinate (a)`
references resolve too — a Phase 4 item that fell out for free.

**One anchored type, not a parallel coordinate system.**
`AnchoredPoint = TikzCoordinate & { ref?: CoordinateRef }` is structurally a
plain point, so geometry, hit testing and previews never learned about
anchors; only `formatPoint` branches. That is what kept the editor change to
imports and a dozen small edits rather than a second pipeline.

**Pins outrank other snap targets.** A transistor's gate is both a named
terminal and the end of a drawn lead, in the same place. Landing on the lead
would look identical and write numbers, so `snapPoint` tests pins first. A
ring is drawn on the terminal while a gesture is over it — without it, an
attached endpoint and a near miss are indistinguishable until the component
is next moved.

**Names at placement time.** Schematic prefixes per category (`Q`, `D`, `V`,
`U`, `T`, …), numbered against the raw fence source so a `\coordinate` or a
locked statement's name is never shadowed. Allocating later would mean
rewriting the statement the first time a wire wanted it.

**Carried by the wire tools only** — Line, Arrow, and the click-to-place Path.
A rectangle corner that happens to land on a gate is a coincidence, and
`(Q1.gate)` there would drag the whole shape along with the transistor. A
bezier's on-curve points are numeric for the same reason: its control points
are, so an anchored end would slide away from its own handles.

**A move preview that shows what gets written.** Moving a selection was an
SVG translate on the rendered groups — one attribute per frame, and a
promise the commit then broke for a wire with a pinned end, which appeared to
jump back on release. A move now builds a preview object the way
`previewObjectWithHandle` already did for handles: anchored tokens stay, the
rest shift, and `resolveCoordinateChain` re-walks the `+`/`++` chain so a held
point becomes the base the rest of the path measures from. The translate is
kept whenever nothing is held — every move in a diagram with no pinned wires,
and every *group* move, where the reference carries the endpoint along by
itself.

### The rule, and where it bit

Phase 4's rule — *never rewrite a reference into literal numbers* — is the
one that matters, and the first cut of `translateObjectPatches` broke it by
resolving an anchored endpoint to its position plus the delta. The group move
is what settles it: select a transistor and its wire together and the
reference already follows the transistor, so offsetting it as well moves it
twice. An anchored token is now left exactly as written. A lone wire's pinned
end stays put while the rest moves, which is what an attachment looks like;
dragging that endpoint is how you detach it, and that *is* a coordinate edit
because the user aimed at the endpoint.

Also honoured: a node is never anchored to itself (`\node (G1) at (G1)` has
no position to resolve), and a shifted path never takes a reference, because
its coordinates are measured from the shift.

### Verified

- `test-visual-writer.mjs` — `formatPoint`, name allocation (`Q10` does not
  take `Q1`), the patch for an absolute vs. a `++` token, translate leaving a
  reference alone, a node hanging off another node's pin
- `test-visual-editor-dom.mjs` — place an NMOS, read its three pins out of the
  scene, drag a wire onto the gate, assert the source says `(Q1.gate)` and the
  endpoint resolves there, move the transistor and watch the endpoint follow,
  drag the endpoint off and watch it become numbers again; the glyph-id
  indirection via `op amp`, whose atlas key is `op-amp`
- `test-visual-editor-dom.mjs` — the move preview, read back out of the
  rendered SVG: a pinned wire is re-drawn with its end still on the gate and
  no group transform, and the committed source is what the preview showed;
  moving the component with it keeps the cheap translate
- `test-visual-scene-parser.mjs` — six reference-resolution cases
- `test-circuit-symbols.mjs` — pin table integrity against the catalogue
- `test-lualatex-compile.mjs` — all 175 anchors wired up in one document and
  compiled with the real LuaLaTeX. A wrong anchor name is this feature's worst
  failure: it draws on the canvas, the source looks right, and the note will
  not compile. It also caught a real mistake — the pin table is keyed by glyph
  id, so `and-port` has to come back through `NODE_GLYPHS` to the `and port`
  shape

### Deliberately left

- **No way to rename a component.** The generated name is what it is until you
  edit the source by hand. Renaming has to rewrite every reference to it.
- **Bipole endpoints do not anchor on placement.** A dropped bipole gets a
  fixed 2 cm span either side of the click, so neither end is snapped. Its
  endpoints anchor fine once dragged.

- **Touched:** `scripts/generate-circuit-symbol-atlas.mjs`,
  `circuitSymbolAtlas.generated.ts`, `circuitCatalog.ts`, `sceneTypes.ts`,
  `tikzSceneParser.ts`, `sceneGeometry.ts`, `snapping.ts`, `tikzWriter.ts`,
  `visualEditor.ts`, three test files

---

## Phase 3 — Draw what you cannot edit — **DONE**

*Landed 2026-12-08. All three parts: `tikzStatementGeometry.ts` now builds a
symbol table (`collectNames`, `pointSpans`) and resolves `(a)`, `(b.north)`
and relative placement for display; the scene parser reads polar coordinates
as first-class points and writes them back polar; `\matrix` is a locked
object instead of nothing at all. Covered by `test-statement-geometry.mjs`
and `test-visual-scene-parser.mjs`.*

*Anchors did not need the "wrong by millimetres beats absent" compromise —
the generated circuit-symbol atlas already carries real anchor offsets, so
`(b.north)` resolves to the actual anchor.*

Display only — no statement becomes editable, nothing new is written back to
source. Small blast radius, immediate result, and it builds what Phase 4 needs.

### 3.1 Resolve named coordinates for display

`tikzStatementGeometry.ts` describes its own model as "deliberately shallow:
explicit numeric coordinates". That is why `\draw (a) -- (b);` gets no ghost.

Give it a symbol table: collect `\coordinate (a) at (…)` and `\node (b) at (…)`
in a first pass, resolve references against it in a second. The parser already
produces both as fully-parsed objects with known positions — the information
exists and is thrown away. Anchors (`(a.north)`) can resolve to the node
centre at first; wrong by millimetres beats absent.

**Why it matters:** a flowchart is nodes plus named edges. Today the editor
draws the nodes and not one edge. On mobile that is the entire picture,
because `updateUnderlay` skips the compiled underlay when there is no
calibration bbox and TikZJax emits none — its own comment says so. A flowchart
on a phone is boxes floating in space.

### 3.2 Polar coordinates

`(0:1)`, `(90:2)` are purely numeric and currently neither parsed nor ghosted.
Smallest item here.

### 3.3 `\matrix` vanishes

It produces **no object at all** — not editable, not locked, no notice. The
user sees nothing and is told nothing. Make it a locked object so it is at
least listed and ghosted.

The four other statements that produce no object — `\tikzset`, `\tikzstyle`,
`\def`, `\newcommand` — are **correct**. They declare; they do not draw. Only
`\matrix` is a bug.

- **Touches:** `src/latex/tikzStatementGeometry.ts`, `scanStatements` in
  `tikzSceneParser.ts`
- **Risk:** low
- **Verify:** every statement in the corpus has a geometry or a ghost

---

## Phase 4 — Edit named coordinates — **DONE**

*Finished 2026-12-08 on top of Phase 2b. The remaining piece was relative
placement (`[right=1cm of a]`), which now resolves through the same symbol
table; `node distance` is read from the picture options. The rule below held:
no operation other than a deliberate drag on a named endpoint ever turns a
reference into numbers.*

Phase 2b needed this and so built it: the parser resolves `(a)`, `(Q1)` and
`(Q1.gate)` against a per-picture name map, and a path with a named endpoint
is a fully editable object rather than a locked ghost. What is written below
is what remains.

Builds directly on 3.1: once a reference resolves to a position, the path can
become editable rather than locked.

**The rule that makes or breaks this:** never rewrite `(b)` into literal
numbers. The reference is the user's intent — it is why the edge follows the
node. A patch that resolves it to `(2,2)` is silent data loss, and nobody
notices until they move the node.

That constraint shapes the design:

- Dragging an edge's **named** endpoint is not a coordinate edit. Refuse it,
  or move the referenced node. *Settled differently in Phase 2b:* a drag that
  starts on that endpoint is aimed at it, so it detaches and writes numbers.
  What stays forbidden is resolving a reference the user did not touch —
  translating, styling or duplicating the statement leaves it alone.
- Dragging a **numeric** endpoint of a mixed path (`\draw (0,0) -- (b);`)
  edits only that endpoint.
- Styling, deleting and duplicating are safe immediately — they never touch
  coordinates, and they are most of what people want.

Ship selectable-and-styleable first: most of the value, little of the risk.

- **Touches:** `tikzSceneParser.ts`, `sceneTypes.ts`, `tikzWriter.ts`, handle
  logic in `visualEditor.ts`
- **Risk:** medium-high — the one phase that can corrupt a user's source
- **Verify:** a round-trip test asserting a named reference survives every
  operation the editor offers; extend `test-visual-writer.mjs`

---

## Phase 5 — Scope — **DONE**

*Landed 2026-12-08. A `scope` is a `ScopeFrame` on a stack in
`scanStatements`; its options go through the same `parsePictureTransform` a
picture's do, composed outwards, and the frame is attached to each object as
`scopeTransform`. `objectTransform(object, picture)` composes the two, so
every path between source and display — drawing, hit testing, dragging,
patching — works in the frame the statement was written in. Style-only and
bare scopes are editable with no transform at all; a scope option the editor
cannot mirror still locks its contents, inner scopes included.*

*Chosen over treating a scope as a pseudo-picture: name resolution,
insertion points and `insertionPicture` all stay per-picture, which is what
the rest of the editor expects.*

The largest single lock reason (5 of 10) but less urgent than Phase 3, because
scoped statements *are* drawn. Visible-but-unselectable is annoying;
invisible is baffling.

A scope is a nested transform frame and the machinery exists:
`composeTransforms`, `applyToPoint`, `invertTransform`, `isAxisAligned`
already handle picture-level transforms.

- **Transform scopes** (`shift`, `scale`, `rotate`) — composable, the main win.
- **Style scopes** (`[thick,blue]`, `[on background layer]`) — no transform at
  all; contents could be editable immediately. Likely the cheaper half.

Reuse the picture-level refusal path: a scope with options we do not
understand keeps locking its contents, exactly as an unsupported picture
option does now.

- **Touches:** `scanPictures` / `scanStatements` in `tikzSceneParser.ts`,
  `pictureTransform.ts`
- **Risk:** medium
- **Verify:** scoped statements become editable; an unsupported scope still
  locks; moving an object inside a shifted scope writes coordinates in the
  scope's frame

---

## Phase 6 — Editor functionality — **DONE**

*Landed 2026-12-08. Z-order, align/distribute and persisted recents. The
table below is what the phase set out to do; the notes under it are what the
work turned out to be.*

Measured against what a drawing editor is expected to have.

| Missing | Why it matters | Note |
|---|---|---|
| **Z-order** (bring to front / send to back) | In TikZ, z-order *is* statement order. With span-based patching this is reordering statements — unusually cheap here | none |
| **Align / distribute selection** | Standard, and hand-aligning coordinates is exactly what a visual editor should remove. The existing `align` control is the *diagram's* placement on the page, not objects within it | none |
| **Component search** | Shipped with Phase 2 — labels, keywords and circuitikz keys, Enter picks the first match | done |
| **Favourites / recents** | 150 components without this is a scrolling exercise | |
| **Figure caption and label** | tikzmaker surfaces `\caption` and `\label` as fields; an Obsidian note may want the same for export | lower value inside Obsidian |

Z-order and align/distribute are the two worth doing. They are what makes a
diagram look deliberate, and both are mechanical given the patch
infrastructure that already exists.

**Z-order was as cheap as predicted, with one catch.** `reorderObjectsPatches`
moves whole statement lines, so a trailing comment travels with its statement
and nothing else in the fence shifts. It returns no patches when the
selection is already at the end it is being sent to, which keeps a no-op
press out of the undo history. The catch: object ids are positional
(`p0:s3`), so reordering renames them. `reorderSelection` re-finds the moved
statements as the run at one end of each picture rather than by id.

**Align/distribute lives in `arrange.ts`**, pure and working on display-space
bounds; the editor maps each delta back through the object's own frame, so a
scaled picture or a scope needs no special case and a pinned endpoint keeps
its reference. Align goes to the selection's own bounding box; distribute
leaves the two extremes where they are and evens out the centers between
them.

**Recents are persisted in `localStorage`**, not plugin settings: it is a UI
preference, not configuration, and nobody wants it in a synced settings file.
Ids are validated against the catalog on load, so a component renamed in a
later version cannot leave a dead button behind.

Caption/label stayed out. It is an export concern, and nothing in Obsidian
reads it.

---

## Phase 7 — Housekeeping — **DONE**

*Landed 2026-12-08.*

### Dead code — removed, and the category closed

All twelve went, plus a thirteenth the removal exposed
(`LUATIKZ_COLOR_PREFIX`, left behind by `customColorTexName`) and four
helpers that existed only for `rgbToTikzExpression`. `cmToViewBoxPoint` is
the one survivor: `revealViewBox`, written for keyboard selection, needed
exactly that conversion, so it is live now rather than deleted.

| Lines | Function | File |
|---|---|---|
| 61 | `rgbToTikzExpression` | `src/visual/tikzColors.ts` |
| 9 | `commandsUsedInSource` | `src/latex/tikzBlockContext.ts` |
| 6 | `assertBundledAssetName` | `src/utils/tikzJaxAssets.ts` |
| 4 | `customColorTexName` | `src/visual/colorPalette.ts` |
| 3 | `getCategoryCompletions` | `src/editor/latexAutocomplete.ts` |
| 3 | `paletteColorByTexName` | `src/visual/colorPalette.ts` |
| 3 | `spanLength` | `src/visual/sourcePatches.ts` |
| 2 | `resolveTikzBlock` | `src/editor/inlinePreview.ts` |
| 2 | `findMatchingEnvLine` | `src/latex/tikzBlockContext.ts` |
| 2 | `normalizePatches` | `src/visual/sourcePatches.ts` |
| ~2 | `firstMapKey` | `src/utils/guards.ts` |

One of these is worth a note: `findMatchingEnvLine` was dead because
`tikzIdeGutter.ts` has its own `findMatchingEnvLineInBlock`. The duplicate is
the one in use; the export was the copy nobody called.

**The lint rule is `scripts/test-unused-exports.mjs`**, in `npm test` and so
in CI. No new dependency: it scans exported values in `src/`, counts
references across `src/` and `scripts/`, and fails on any name used only by
its own declaration. It found the thirteenth on its first run. Scope is
deliberately narrow — exported *values* only, with an allowlist that requires
a reason, since the ~120 file-local exported types cost nothing at runtime.

### Other small gaps — done

- **Keyboard selection.** Tab and Shift-Tab walk the objects in source order,
  panning the view to each with `revealViewBox` (pan only — changing the zoom
  as a side effect of moving the selection is disorienting). It falls through
  at the ends of the list instead of swallowing Tab in both directions: a
  canvas that traps the keyboard is worse than one with no keyboard
  selection. Arrow-nudge, delete, style and arrange are all reachable without
  a pointer now.
- **`\shade`, `\shadedraw` and `\pattern`** are editable paths. It was
  nearly a command list, as predicted, but not quite: the commands carry
  their fill action in the *name*, so the canvas and the Style panel would
  have read a gradient as an unfilled path. `commandImpliedStyle` supplies
  what the command implies (options the author wrote win over it), and
  `fillModeCommand` rewrites the command when the fill style changes —
  switching a `\shade` to a solid fill writes `\fill`, because
  `\shade[fill=red]` would compile as a gradient with a dead option.
- **`[right=1cm of a]` positioning** went with Phase 4.

---

## Not on this list, deliberately

**Splitting `visualEditor.ts`.** 4,598 lines, 124 methods, and the obvious
suggestion. 5,315 lines and 144 methods after phases 2b–7, which strengthens
the case rather than the counter-argument. Still not yet. What is underneath is sound: rAF-coalesced rendering,
span-based minimal patching, undo delegated to the host CodeMirror history,
unsupported syntax preserved verbatim rather than dropped. It is large but not
tangled, and ~2,800 lines of tests across six scripts hold its behaviour.

A refactor would be a very large diff with no user-visible result, and it
would collide with every phase above — all of which touch this file. Do it
after Phase 5, when the parser's shape has settled, or when a specific change
is genuinely hard to make. That is the real signal.

*Phase 5 is done, so the first of those conditions is met. Nothing in phases
6 or 7 was hard to make, which is why this still has not happened; the next
person who finds it hard should do it.*

One warning for whoever works in it: **`grep` silently returns nothing on
`visualEditor.ts`.** Use `awk` or `python3`. This cost me a wrong conclusion
once already.

---

## Order, and why

```
Phase 0  Land what exists            ← blocks everything; CI cannot run
   │
   ├─ Phase 1  Freehand fires        ← DONE: shape snap on release, Escape reverts
   │
   ├─ Phase 2  Component library     ← DONE: 19 → 218 components, with search
   │     └─ Phase 2b  Pin anchors    ← DONE: wires attach to named terminals,
   │                                        which built most of Phase 4
   │
   └─ Phase 3  Draw the invisible    ← DONE: named, relative and polar
          │                                 coordinates; \matrix is listed
          ├─ Phase 4  Named coords   ← DONE: references survive every edit
          ├─ Phase 5  Scope          ← DONE: a scope is a composed frame
          ├─ Phase 6  Editor features ← DONE: z-order, align/distribute,
          │                                  persisted recents
          └─ Phase 7  Housekeeping   ← DONE: dead code out, Tab selection,
                                             \shade editable, lint in CI
```

Phases 1, 2 and 3 are independent of one another and can run in any order or
in parallel. Phase 1 is first only because it is the cheapest thing on the
list with the largest visible effect: the code is written, tested and good,
and one `if` in `toolEnd` stands between it and the user.

**Phase 0 is the one that remains.** Everything above it is implemented and
tested in one working tree, which is exactly the problem the phase names:
nothing is on a branch, so the CI workflows still have never run. Phases 4
and 5 both edited `tikzSceneParser.ts`, which the diagram above said not to
do in one tree — they were done together instead, and the suite is the only
thing holding them apart.
