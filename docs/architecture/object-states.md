# Object states

- Runtime states (not infrastructure, not exported to railML): `rdState` (sections/tracks/points/routes: free | occupied |
  reserved | overlap | locked | disturbed; level crossings open | closed | disturbed; balises/LEUs/axle counters free |
  disturbed), `rdAspect` (signals except marker boards / stop markers: stop | proceed | caution | shunt | dark), `rdPosition`
  (points: the catalogue field, normal | reverse | moving | outOfControl). Missing = default (free / open / stop / normal) =
  as drawn. **One table** `STATE_SCHEME` + `STATE_COLORS` (saturated, >= 3:1 on white and >= 4.5:1 on #121212, so the dark
  rendering keeps them unchanged; unit-tested). Occupied
  also draws the line thicker (`widthScale` 1.5, at least +2; drawn width kept in `rdBaseStyle`) so it differs from tracks drawn red.
- `applyObjectStates` = attributes + style keys (`strokeColor`/`fillColor`/`gradientColor`/`dashed`/`dashPattern`/`opacity`)
  of the object, its drawn parts (groups) or a signal's lamps (round-ish filled leaf vertices; only the head lamp away from the mast takes the aspect, the others
  `UNLIT_LAMP`; else the signal's own fill)
  via `applyStyleToCells`, ONE undo step; the drawn values are remembered in `rdBaseStyle` (JSON per part path) and put back
  exactly (key order + remembered draw.io string: `applyStyleToCells` now copies `copyRawDrawioStyle`, so a reset saves
  byte-identical styles; tested on every ERTMS template). Reset State keeps `rdPosition` (data), drops state/aspect/look.
  `runRouteCommand` set / occupy / release (sections, overlap, points with `rdRouteRestore`, entry signal);
  `occupyUnderTrains`.
- UI: context menu section `[data-rd-state-menu]` before Edit Data (State ▸ / Aspect ▸ / Position ▸ as `.rd-ctx-sub` with
  `position: fixed` `.rd-ctx-submenu` lists of `menuitemradio`s `[data-state-cmd]`, route/train items, Reset State; hover or
  →/Enter opens, ←/Esc closes); Railway > Object State ▸ (`data-action="railwayState:<cmd>"` -> the `railwayState:` command -> bus event
  `railway-state-request`, handled on the active tab's selection); State Legend (`rd.railway.stateLegend`); Data panel
  State/Aspect selects (points Position field applies its look). Scenario diff: `TC3: free → occupied`, colour keys and
  lamp parts folded in (`describeStateChanges`). railML export skips the state attributes and writes the drawn style.
- Keyboard: Alt+F/O/R (free/occupied/reserved), Alt+N/V (points), Alt+1..4 (aspects) on the selection
  (`state-shortcuts.ts` by `event.code`; keydown listener in install-railway-states.ts, canvas focus only; hints via
  the `railwayState:` command's `memberShortcuts` / key binding (ui/commands/railway.ts), context menu kbd, Help section "Object states").
- Points reverse: the straight continuation (part of the track) is faded by a view overlay (`points-fade.ts`
  `installPointsFade` per tab graph from install-railway-states: topology junction -> normal piece for the leg's
  length, canvas-coloured line at 70 % in the overlay pane, class `rd-points-fade`; not in the model/exports).
- **Auto-occupy under trains** (Railway > Object State > Auto-occupy Under Trains, command `toggleAutoOccupancy`,
  `rd.railway.autoOccupancy`, default on). Eager part `auto-occupancy-hook.ts`: the setting and the setup-graph installer
  `auto-occupancy` (editor graphs) on the model's BEFORE_UNDO, like snap to track, so the pass is appended to the SAME edit
  (one Ctrl+Z undoes the move and the occupancy; undo / redo fire no BEFORE_UNDO, so no re-run, no loop; a `busy` flag
  guards the nested update). `classifyEdit`: a GeometryChange / ChildChange of a train or track section (or a group holding
  one), a ValueChange of a train -> `run`; the edit also changes a section's `rdState` (MCP `set_states {follow: true}`, train
  run "Keep final state", scenario snapshots applied with a move) -> `adopt` (no state change: the edit decides); a RootChange
  (file load, page switch) or an insert that brings track sections (template, pasted layout) -> nothing (kept as drawn). Lazy logic `auto-occupancy.ts` (import() at install while on, or when switched on;
  an edit made before it loaded gets its pass as its own edit):
  - under a train = sections whose line runs under the train's drawn base line (each sample, every 2.5 units, counts for
    its NEAREST section line within `TRAIN_SECTION_DISTANCE` it projects inside of, so a parallel track or a section the
    train only touches is not taken; overlap >= `MIN_OVERLAP` 5 units) plus the km extent (`sectionsUnderStandingTrains`);
  - not occupied / disturbed -> occupied + `rdAutoOccupied` = the previous state (`none`: no state); a marked section no
    train covers -> previous state back, marker removed; occupancy set by hand (no marker) is never freed; a marked section
    whose state changed (by hand, a route) only loses the marker; `adopt` marks occupied sections under a train (`none`),
    so a later drag frees what follow occupied;
  - a moved train with an `rdKm` gets `rdKm` / `rdTrackId` from its drawn position on the nearest track with a km scale
    (front = higher km end for nominal, lower for reverse), unless the edit set them (follow), so the km checks
    (`train-section-state`) and the next follow start from where the train is drawn.
  `rdAutoOccupied` is a runtime state attribute (`RUNTIME_STATE_ATTRS`: not in railML, folded into scenario diffs); Reset
  State / Reset All drop it. A template inserted with a train on a section keeps it as drawn (like Open as tab); moving
  the train then takes over. Switching the setting on or off changes no state by itself.
- Tests: `src/railway/__tests__/states.test.ts`, `states-templates.test.ts`, `points-fade.test.ts`, `auto-occupancy.test.ts`,
  `tests/e2e/object-states.spec.ts`, `tests/e2e/auto-occupancy.spec.ts`.
