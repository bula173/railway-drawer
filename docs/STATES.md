# Object states (occupancy, route set, aspects, points position)

Runtime states of railway objects for scenarios and presentations: a track section shown occupied,
a route set, a signal at proceed, points in reverse. They are **not infrastructure data** and are not
exported to railML.

## Where a state lives

| Attribute | Objects | Values (missing = default) |
|---|---|---|
| `rdState` | track sections, tracks, points, routes | `free` (default), `occupied`, `reserved` (route set), `overlap`, `locked`, `disturbed` |
| `rdState` | level crossings | `open` (default), `closed`, `disturbed` (failure) |
| `rdState` | balises, LEUs, axle counters, insulated joints | `free` (working, default), `disturbed` (failed) |
| `rdAspect` | signals (main / shunting; not marker boards or ETCS stop markers) | `stop` (default), `proceed`, `caution`, `shunt`, `dark` |
| `rdPosition` | points (also the points' Data field "Position") | `normal` (default), `reverse`, `moving`, `outOfControl` |
| `rdBaseStyle` | any object with a state look | JSON of the drawn values of the style keys a state changed, per part |
| `rdRouteRestore` | a set route | JSON of the points positions before "Set Route" |

All are draw.io object attributes (`<object rdKind="trackSection" rdId="TC3" rdState="occupied" …>`),
so draw.io's Edit Data shows them and they survive draw.io saves.

## The colour scheme (one table)

`src/railway/states.ts`: `STATE_SCHEME` (allowed states per object group + their look) and
`STATE_COLORS`. Change a colour or add a state there; the context menu, the Railway menu handler,
the Data panel, the legend and the change lists all read it.

| Group | State | Look |
|---|---|---|
| Sections, tracks, points | Free | as drawn |
| | Occupied | stroke `#ff0000` (red), **thicker**: drawn `strokeWidth` x 1.5, at least + 2 (6 -> 9, 2 -> 4) |
| | Reserved (route set) | stroke `#009e00` (green) |
| | Overlap | stroke `#7a9a00` (yellow-green), dashed `8 4` |
| | Locked | stroke `#2979ff` (blue) |
| | Disturbed | stroke `#e000e0` (magenta), dashed `2 2` ("flashing") |
| Points position (the diverging leg = the points cell) | Normal | leg at opacity 30 (faint) |
| | Reverse | leg as drawn; the straight continuation faded (view overlay, 30 % visible) |
| | Moving | leg dashed `4 4` |
| | Out of control | stroke `#e000e0`, dashed `2 2` |
| Routes (edges on the Routes layer) | Not set | as drawn (translucent orange) |
| | Set | stroke `#009e00`, opacity 80 |
| | In use (occupied) | stroke `#ff0000`, opacity 80 |
| Signals (lamps) | Stop | lamp fill `#ff0000` |
| | Proceed | lamp fill `#00c853` |
| | Caution | lamp fill `#ffd600` |
| | Shunt (lunar white) | lamp fill `#9aa7ff` |
| | Dark (no light) | lamp fill `none` |
| Level crossings | Open / Closed (secured) / Failure | as drawn / stroke `#2979ff` / stroke `#e000e0` dashed |
| Balises, LEUs, axle counters, joints | Working / Failed | as drawn / stroke `#e000e0` dashed |

A position look wins over the state look (points out of control are magenta even when occupied);
occupancy and position combine otherwise (occupied + normal = red, faint leg).

**Occupied vs. lines drawn red**: some ERTMS library templates (and users) draw tracks and
points legs red (`#e00000`, `#dc0000`); a red stroke alone would make an occupied section look
like them. Occupied therefore also widens the line (`OCCUPIED_WIDTH_SCALE` 1.5, at least
`OCCUPIED_WIDTH_MIN_ADD` 2 more than drawn; `widthScale` of the visual): the drawn `strokeWidth`
is remembered in `rdBaseStyle` like the colour and put back by Free / Reset. Dashes stay reserved
for overlap / disturbed / moving, so occupied stays a solid line.

**Colour rules**: every state colour is saturated (chroma >= 0.3), strokes have >= 3:1 against the
white and >= 4.5:1 against the dark canvas (#121212). The dark rendering (`colors.ts`) keeps saturated
colours and floors strokes at 4.5:1, so the colours are drawn unchanged in both themes
(`src/railway/__tests__/states.test.ts` guards this, `tests/e2e/object-states.spec.ts` checks the
rendered SVG in the dark theme).

## What gets coloured

- Line objects (sections, tracks, points, routes, level crossings, equipment): a single cell gets
  `strokeColor` (`fillColor` when it has no stroke but a fill), `dashed`/`dashPattern`, `opacity`. A group
  (e.g. the ERTMS "TC" marker) colours its drawn parts: edges and stroked vertices by stroke, solid
  stroke-less parts (the marker bar) by fill; text parts never.
- Signals: the lamps = round-ish filled leaf vertices of the symbol (|w - h| <= 25 %, not text; the
  ERTMS signal groups' 9x9 lamp stencils); they get `fillColor` + `gradientColor=none`. Only the head
  lamp (the one farthest from the mast / arm lines, where the ERTMS library draws its lit lamp)
  takes the aspect colour; the other lamps are drawn unlit (`light-dark(#ffffff, #323200)`; dark: no
  fill). A signal without mast lines lights every lamp; one without lamps gets its own fill. The
  library's signals are drawn at stop (red head lamp) by default.
- Points: the points cell is the diverging leg (ERTMS "Point Left/Right"): faint while normal. The
  straight leg belongs to the track (one track edge), so in **Reverse** it is faded by a view overlay
  (`points-fade.ts`): from the junction along the straight continuation, for the length of the
  diverging leg along it (at least 15), a line in the canvas colour at 70 % opacity (2 wider than the
  drawn track / section) covers the track, so it shows at the same 30 % as a normal-position leg.
  Chosen over splitting the tracks at the points: no model change (topology, railML, templates and
  saved files unchanged); the overlay follows the model and the zoom but is not saved and not in
  image exports (like the km ruler).

## Applying and resetting (`src/railway/state-apply.ts`)

`applyObjectStates(graph, items)` writes the attributes AND the style keys in ONE undoable model edit
(`setRailwayData` + the style-edit helper `applyStyleToCells` inside one `beginUpdate`). Before a key
is overwritten, its drawn value (or "absent") is recorded in `rdBaseStyle` under the part's path (`""` =
the object cell, `"0.2"` = `children[0].children[2]`). A state without a look (Free, Reset) puts exactly
those values back and drops `rdBaseStyle`; keys keep their order and the remembered draw.io style
string, so a reset file is byte-identical to the drawn one (tested on every ERTMS template).
**Reset State** removes `rdState` / `rdAspect` and the look; the points position (data) stays.

Route commands (`runRouteCommand`, one undo step each):

- **Set Route**: route edge Set (green), its `rdSections` reserved, `rdOverlap` sections overlap, its
  `rdPoints` in the required positions (previous positions saved in `rdRouteRestore`), entry signal proceed.
  A section that is already occupied (a train stands in it: OS / permissive route) stays occupied; the
  result lists it in `keptOccupied`.
- **Occupy Route**: route In use (red), its sections occupied, entry signal stop (train passed it).
- **Release Route**: route, sections and overlap free, entry signal stop, points back to the saved positions.

**Occupy / Free Sections Under Train**: track sections (lines, not TC markers) within 30 units of the
train's base line, else tracks.

**Auto-occupy Under Trains** (Railway > Object State, on by default, remembered in the browser): when
you move a train (drag, arrow keys, drop or paste a train, AI `place_on_track` / a move without follow),
the track sections under it become **occupied** and the sections it left get back the state they had
before (free, or e.g. reserved by a set route). The move and the occupancy are **one undo step**.

- Under the train = the section lines below its drawn symbol (the nearest line, at least 5 units of
  overlap: a parallel track or a section the train only touches is not taken), plus the sections its
  km extent covers (front `rdKm`, `rdLength` or 200 m, direction, track).
- Only occupancy the train set is taken back: such a section carries `rdAutoOccupied` (its previous
  state). A section you occupied by hand stays occupied when a train leaves it; a section you changed
  while a train stood on it is no longer the train's.
- AI `set_states {at, follow: true}` sets the states itself; auto-occupy does not change them then, it
  only records that the train owns the occupied sections (so dragging the train later frees them).
- A moved train that has a km gets its `rdKm` / `rdTrackId` from where it is drawn.
- Opening a file, switching pages or inserting a template / a pasted layout (with its track sections)
  keeps the states as drawn; the next move of its train takes over. Switch it off in the menu to place
  trains without touching the states.

## UI

- Context menu on a typed object: **State ▸**, **Aspect ▸** (signals), **Position ▸** (points) with the
  allowed values (radio check = the common current value, colour sample), Set / Occupy / Release
  Route on routes, Occupy / Free Sections Under Train on trains, Reset State. Several selected objects
  are set together (only those that allow the value), one undo step.
- Railway > Object State ▸: State ▸, Signal Aspect ▸, Points Position ▸, Set / Occupy / Release Route,
  Occupy Sections Under Train, Auto-occupy Under Trains (on/off, localStorage `rd.railway.autoOccupancy`),
  Reset State, Reset All States, State Legend (legend over the canvas, localStorage `rd.railway.stateLegend`).
- Data panel: "State" / "Aspect" selects for objects with states; the points' Position field applies
  its look too.
- Keyboard (selected objects; `src/railway/state-shortcuts.ts`, dispatched by install-railway-states.ts):
  **Alt+F** free, **Alt+O** occupied, **Alt+R** reserved, **Alt+N** / **Alt+V** points normal / reverse,
  **Alt+1..4** aspect stop / proceed / caution / shunt. Matched by `event.code` (Alt types characters
  on macOS: ⌥O = "ø"); no Ctrl/Cmd/Shift, so no clash with the app's bindings (only Alt+Shift+A uses
  Alt); only while the focus is on the canvas (not in fields or panels). Shown in Railway > Object
  State, the context menu's state submenus and Help > Keyboard Shortcuts.
- Scenarios: a step stores the drawing, so states are part of the step; "Show changes" lists
  `TC3: free → occupied`, `S1: aspect stop → proceed`, `W1: position normal → reverse` (the colour
  keys and lamp parts are folded into that line).

## Not exported

railML export skips `rdState`, `rdAspect`, `rdBaseStyle`, `rdRouteRestore`, and the rd extension's
`style` is the drawn style (state keys put back). `rdPosition` stays a points data field.
Railway Script (docs/RAILWAY-SCRIPT.md "Runtime states"): optional `state` / `aspect` keys (and the
points' `position` field) describe states in text; applying sets the look, canvas changes update the text.
