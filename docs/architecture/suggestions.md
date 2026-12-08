# Smart suggestions (`src/railway/suggestions`, `src/ui/smart-suggestions{,-bar}.ts`)

Resting the pointer on a railway object shows a small bar of objects that can be created next. It complements the
draw.io hover arrows (never replaces them).

## UI

- **Eager part** (`smart-suggestions.ts`, a few kB in the main chunk): View > Smart Suggestions (`data-action=
  "toggleSmartSuggestions"`, localStorage `rd.smartSuggestions`, default on) and `SmartSuggestionsHover`, one per tab
  (`tabs.ts`, destroyed with the tab). After `SUGGESTION_DELAY` 400 ms of rest on a cell whose railway object (the cell
  or an ancestor with `rdKind`) is of a kind in `SUGGESTION_KINDS` (signal, balise group, train, points, track, track
  section; a unit test keeps it equal to the rules table) the bar chunk is imported. Not while a button is down, while
  editing, in the scenario / train-run views, with the Route tool, for touch.
- **Bar** (`smart-suggestions-bar.ts` + `smart-suggestions.css`, lazy chunk with the engine): `[data-testid=
  smart-suggestions]` `role=toolbar`, ghost buttons `.rd-suggest-btn[data-rule]` (16 px pictogram + short label,
  tooltip = what is created where). Placed below the object outside its hover arrows (`hoverArrowAnchorBounds` +
  tolerance + arrow height), above it (also clearing the top-right problem badge) when there is no room below, inside
  the visible canvas; for a track 22 px below / above the hovered point. Hover / focus a button: dashed ghost boxes /
  lines where the objects land (`.rd-suggest-ghosts`). Click / Enter applies. Tab moves into the bar (first button
  `tabindex=0`), ←/→/↑/↓/Home/End between buttons, Esc hides it and returns focus to the canvas; keys in the bar never
  reach the shell shortcuts (keymap interceptor `isSuggestionBarKey`). Hidden on mouse down (drag start), zoom /
  scroll, Escape, edit start, any model change, leaving the canvas, or when the pointer leaves the object + bar area
  (+16 px). On a track a rest more than 40 px from the shown point moves the bar there. Theme tokens only (audited by
  theme-contrast in both themes).
- Help > Keyboard Shortcuts: section "Smart suggestions (hover a railway object)".

## Engine (`engine.ts`, `context.ts`, `rules.ts`, `walk.ts`)

- `suggestFor(model, target, libraries)`: target = `{cellId, point?}` (a cell or a railway ID; tracks: the hovered
  point) or `{trackId, km, side?}`. Builds objects + topology (`buildTopology`), locates the spot objects, the subject's
  place and travel direction: its Direction field (trains: `rdDirection`, else a mirrored symbol = reverse); on a
  track the pointer's side: **below a left-to-right track = nominal** (where snap puts nominal signals), above =
  reverse (vertical tracks: left / right).
- `walk.ts`: a cursor on a topology piece with a travel direction; `walk` follows nodes (points: the normal leg, else
  the straightest piece; metres from the piece's scale, else 1 unit = 1 m); `objectsAhead` (nearest first) and
  `blockBoundaries` (section / track changes).
- `Draft` writes new cells through the Railway Script's `ModelBuilder` / `Symbols` (ERTMS library symbols, fallback
  shapes, balise group box + balises at the standard pitch, marker boards in the board box): rd data with `rdTrackId`
  and `rdKm` from the track's km scale, IDs from `nextConventionalId` (numbering.ts: the diagram's Renumber Objects
  conventions incl. PKP parity, `{side}`, station prefix; other kinds `S1`, `BG1`, …), signals on the snap side.
  Applying inserts all cells in ONE model edit (snap to track joins it) and selects the main object.
- Ids: `<rule>:cell=<id>[@x,y]` / `<rule>:track=<id>@<km>[/above]`; `applySuggestionById` computes again on the
  current drawing (AI).
- Libraries: `public/libraries/ertms.xml` and `track-layout.xml` loaded once on the first bar; missing = fallback shapes
  (Track layout items are then not offered).

## Rules (`SUGGESTION_RULES`, add a row to extend)

Standard distances come from the rule settings: signal spacing = rule "Signal spacing" min (200 m), balise group in
rear = middle of "Balise group before signal" (0–50 m → 25 m); default overlap 50 m.

| Subject | Rule (label) | Creates / does | Skipped when |
|---|---|---|---|
| signal | `next-signal` Next signal | main signal, same direction, at the block boundary nearest the spacing (0.6–1.5×), else at the spacing; track end: 15 m before it | a signal / board ahead within 1.2× spacing, < 40 m of track |
| signal | `route-from-here` Route from here | route to the next exit signal ahead (path, points, sections, overlap, length; `addRoute`) | no path / that route exists / no ID |
| signal | `overlap` Overlap | fills `rdOverlap` of routes ending here (first section beyond) | no such route without overlap |
| signal | `balise-group` Balise group | 2-balise group in rear at the standard distance | a group of that direction within 2.4× in rear |
| signal | `marker-board` Marker board | ETCS marker board at the next block position | as Next signal |
| signal | `tc-joint-at-signal` TC joint | insulated rail joint at the signal | joint / axle counter within 10 units |
| balise group | `train-before-bg` Train | train (ETCS L2, same direction) ending 60 units before the group | < 30 units of track in rear |
| balise group | `linked-bg` Linked BG | next group at the signal spacing | a group ahead within 1.2× |
| balise group | `packets` Packets… | opens the ETCS data editor | — |
| train | `ma-curve` MA curve | group `rdMaCurve=<train>`: permitted (green) and EBI (red, dashed) curves above the track (height ∝ speed, 40 units at top speed), EoA / SvL markers, MA arrow. EoA = first signal ahead (with a route from it: the route's exit and the speed profile's SSP / gradient / overlap), SvL = overlap end (next section boundary, else 50 m). `computeBraking` with the diagram train (else ETCS default, V max = train max speed). Replaces the train's previous MA curve. Simplified, not SUBSET-026 | no signal and no track ahead |
| train | `speed-profile` Speed profile… | selects the route from the first signal ahead, opens Speed Profile | no route there |
| train | `train-run` Run… | selects that route + the train, opens Train Run | no route there |
| train | `position-confidence` Position confidence | bar ±(5 m + 5 % of the distance since the LRBG) under the train head (`rdConfidence`); LRBG by `src/railway/lrbg.ts`: the group behind the head, after a change of orientation (`rdTurnKm`) the one ahead of the new head ("LRBG BG1 ahead") | no LRBG (none behind; turned: none ahead) |
| points | `protecting-signal` Protecting signal | signal facing the points 30 m in rear of the toe | a signal facing them within 150 m |
| points | `route-via` Route via | route from the signal in rear of the toe over the reverse leg | none found / exists |
| points | `crossover-partner` Crossover partner | mirrored leg after a leg joining two tracks (opposite crossover) | leg not between two tracks / occupied |
| track section | `occupy-free` Occupy / Free | toggles the object state | not a line |
| track section | `axle-counters` Axle counters | at the section's open ends, `sections` = it + neighbour | ends already have one |
| track / section | `track-*` at the hovered point | balise group, train, signal, TC joint, axle counter, points leg (60 × 40 units towards the hovered side), marker board; track only: km post, speed board, platform (Track layout library, `rdAnchor*` like `place_on_track`), buffer stop at a free end within 15 % / 80 units | an object of that kind within 10 units; no km (km post) |

The MA curve follows the normal legs for its geometry (a route over a reverse leg is drawn along the straight track).

## AI / MCP

`suggest_next_objects {cellId | trackId + km [+ side]}` -> `[{id, label, description, creates}]` (dialog suggestions
left out) and `apply_suggestion {suggestionId}` (one undoable edit) in `src/ai/suggestion-tools.ts`.

## Tests

`src/railway/suggestions/__tests__/suggestions.test.ts` (table, per-kind applicability, track side / km, placement,
numbering parity, BG + train, MA curve replace + undo, route, ids, real library symbols),
`src/ai/__tests__/suggestion-tools.test.ts`, `tests/e2e/smart-suggestions.spec.ts`, the theme-contrast audit.
