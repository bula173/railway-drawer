# Railway engineering tools

- **Topology** (`topology.ts` `buildTopology(objects)`, model only): links = cells of kind track/trackSection/points
  with a centre line (edges, or vertices whose long side >= 3x the short side, >= `MIN_LINK_LENGTH` 15; a 10x12 TC marker
  is no link). A points edge (ERTMS "Point Left/Right") is the diverging leg; a compact points vertex is a junction node.
  A section lying on a track (ends + middle within `JOIN_TOLERANCE` 8) is not a link but names the track pieces it covers.
  Links are cut where another link's end, a points vertex or a covering section's end touches them; ends within 8 are
  one node (edges with vertex terminals end at the vertex centre). Node with 3 pieces + a points leg (or at a points
  vertex) = points junction: reverse = leg (vertex: piece outside the straightest pair), toe = straight piece most
  opposite to reverse. **Points hand convention** (user-confirmed): read from the TOE: standing at the toe (blade tips)
  looking towards the frog, the diverging leg to the left = left-hand (screen: toe left + leg up = left, toe left + leg
  down = right, toe right + leg down = left). ONE helper `src/railway/hand.ts` (`handFromGeometry(toe, leg)`,
  `handOfLeg` for a leg between two horizontal tracks: rising to the right = left, `legSide` for layouts,
  `handOfLegCell`) used by `junctionHand(topo, node)` (railML export when the hand is empty), railML import layout,
  Railway Script layout, ERTMS palette inserts; the generators mirror it as `hand_from_geometry` (both scripts);
  tests: `hand.test.ts`, `railml-hand.test.ts`, library data tests (stored rdHand = geometry). `passage()`: turns over 90° impossible; toe<->normal needs normal, toe<->reverse reverse,
  normal<->reverse impossible. **Direction convention** (confirmed project convention, not an assumption): nominal =
  left to right, i.e. increasing x (vertical pieces: increasing y), like the ERTMS "Signal Right" symbol; reverse =
  the opposite. `locate()` puts objects on the nearest piece within 40, preferring their `rdTrackId` (pieces whose bounding box
  is further away are skipped); `locateObject` is cached per topology (a topology is a snapshot: the route search asks
  for every signal once per route).
- **Routes** (`routes.ts`): `findRoutePaths(topo, entry, exit)` = DFS from the entry signal in its direction (none =
  both), each piece once, stops at the next signal facing the same way, ends when passing the exit signal in its
  direction; returns all paths (shortest first, max 8, deduplicated) with points + required positions, sections in
  order (`blockOf`: section, else track; points legs skipped), overlap (first section beyond the exit signal, normal
  preferred), length (metres from the link's `rdLength` (tracks, sections and points legs: the points kind has a `length` field) or km span; drawing units where unknown -> `approximate`).
  Route kind fields: entry/exit signal, `points` (text `W1:normal, W2:reverse`; `parsePointsList` also takes N/R/+/-),
  `sections`, `overlap` (refLists), `length` [m]. `detectConflicts` = pairs sharing a section (path or overlap) or
  needing opposite points positions; `buildRouteTable` / `buildConflictTable` -> report.ts `Table`s.
- **Route objects** (`route-store.ts`): an edge per route on its own layer `rd-routes` ("Routes", a root child, saved as a
  draw.io layer), translucent orange, drawn `ROUTE_OFFSET` (46 px) beside its tracks on the right of its direction of
  travel (`offsetLine`, mitred corners: a left-to-right route under the track, clear of the signals below it and their IDs;
  a right-to-left one above), label `%rdId%` on its far side, `movable/bendable/editable=0`; `addRoute` = one undo step (layer
  if missing + edge + the ID appended to the entry signal's `rdRoutes`). Railway > Show Routes toggles the layer's
  `visible` directly (view state, saved with the file, not undoable). Railway > Update Route Paths recomputes
  geometry/length from the drawing (path with the stored sections). Railway > Migrate Open Diagrams to Latest Version
  (`railwayRoute:migrateAll`, `src/railway/migrate.ts` `migrateDrawing`): every open tab brought up to the current
  drawing conventions, one undo step per tab, only what is out of date is changed (an up-to-date tab gets no edit) —
  today routes drawn over their tracks by older versions are redrawn beside them (`updateRoutePaths(model,
  { onlyChanged: true })`); a new convention that older files lack gets a step in `STEPS`. Route edges are selectable -> Data panel edits them.
- **Routes from signals** (`auto-routes.ts`, lazy; user-confirmed behaviour): a route from every train signal (with an ID
  and a direction, any type except shunting) to the NEXT signal facing the same way: `findRoutePaths` (passing shunting
  signals), one route per path / points positions (max 8 per pair), created with `addRoute` (Routes layer, `R<n>`, in the
  entry signal's `routes`) and marked `rdAutoRoute="1"`. An existing route with the same entry, exit and points positions
  counts as that route (without points text: when the pair has one path). Signals of a Railway Script (`rdScript`) are
  skipped (the script owns its routes). `addRoute` (Route tool, AI `routes add`, suggestions) adopts an auto route with
  the same entry, exit and points instead of adding a duplicate: it takes the wanted ID (rename-id.ts) and loses the
  marker. Dead routes: a route naming a signal that no
  longer exists is deleted (hand-drawn ones too); an auto route whose path is gone (signal inserted between, points leg
  removed, ...) is deleted; hand-drawn routes otherwise stay (route checks). A deleted route's ID leaves its entry
  signal's `routes`. One model update.
  - **Auto** (`auto-routes-hook.ts`, eager and small; setup-graph installer `auto-routes` after `auto-sections`):
    Railway > Auto-create Routes (`toggleAutoRoutes`) and the Data panel's diagram settings: per diagram, root attribute
    `rdAutoRoutes` (`0` = off, missing = on; saved with the file, one undo step). On BEFORE_UNDO, an
    edit that inserted / moved / deleted a signal or changed its ID, type or direction (`classifyRouteEdit`) gets the pass
    appended to the SAME edit, as a one-shot listener (runs last: after snap and the section split). Pairs looked at: the
    changed signals as entry or exit against every signal, plus the pairs between the other ends of routes that named a
    changed signal (S4 deleted between S1 and S2 -> S1>S2 again); routes of changed signals that keep a path get its new
    geometry, sections, overlap and length. RootChange and edits that insert a route (template, paste) are left alone.
  - **Command** `railwayRoute:createRoutes`: Railway > Create Routes, every pair; toast with created / removed IDs or
    "Routes are up to date".
  - Tests: `src/railway/__tests__/auto-routes.test.ts`, `tests/e2e/auto-routes.spec.ts`.
- **Route tool** (`route-tool.ts` `RouteTool`): toolbar `#btn-route-tool` / Railway > Route Tool; while active a
  capture-phase listener on `#graph-container` swallows pointer events (no selection/moves), hit test `signalAt`
  (bounds + 6, else nearest centre within 25). After the start signal: the signals with a path in its direction are
  outlined (`.rd-route-hl-target`), the others dimmed (`.rd-route-dim`), the status names them or says "no route in the
  signal direction" (`.rd-route-none`); Esc cancels the start signal, a second Esc leaves. Floating panel `.rd-route-tool` (`openFloatingPanel`, core/modal.ts: role=dialog "Route tool", Esc only while no modal is open, focus return; status, path radios
  `.rd-route-path`, ID input prefilled `R<n>`, "Create route"), highlight in `graph-overlay.ts` `GraphOverlay` (SVG
  group in the view's overlay pane, transform = scale/translate, not in the model). Esc/✕ leaves; tab switch leaves.
- **Tables** (`route-tables-dialog.ts`): Railway > Route Table… / Interlocking Table… / Conflict Matrix… -> `.rd-route-dialog`
  with tabs Route table / Interlocking table / Conflicts (matrix + pairs), Export CSV (shown tab) and XLSX (PKP sheets
  "Tablica zależności", "Macierz konfliktów" + routes + pairs; "English headers"). Interlocking model (flank protection,
  conflict codes S/O/P/F/D): [rules.md](rules.md).
- **Checks** (`route-checks.ts`, run from `validateObjects`): `route-endpoint` (no entry/exit, same signal, endpoint
  of another kind; the generic missing-reference skips such IDs), `route-path` (no path in the signal direction, or
  sections not a continuous path), `route-points` (syntax, unknown/contradictory points, missing or wrong required
  position; warning: listed points not on the path). Conflicts are not issues (interlocking table).
  The configurable engineering rules (balise group / detection distances, overlap, signal side and spacing, ...) and
  Railway > Rule Settings…: [rules.md](rules.md).
- **Snap to track** (`snap.ts`): signals, balises, axle counters, LEUs inserted or moved so that the gap between the
  shape and a track/section line (centre distance minus the half extent across the line) is at most `SNAP_RADIUS_PX`
  15 screen px (`snapGapAtScale`: 15 / zoom graph units) and the nearest line point is not beyond a track end (the snap
  only moves perpendicular to the track) are put on it (balise/axle counter centred; signal on the right-hand side of its travel direction:
  nominal = below a left-to-right track, reverse above; LEU nominal side; gap `SNAP_GAP` 4), get `rdTrackId` (track
  preferred over a section drawn on it) and, when the track has km start/end, `rdKm`. Runs in the model's
  `BEFORE_UNDO` (like maxGraph's LayoutManager), so it is part of the same undo step; ignores edits with a RootChange
  (loads, snapshots). Off while Alt is held (window capture listeners track `altKey`), data-only for arrow-key nudges
  (`withSnapDataOnly`). While dragging (SelectionHandler), the track a drop would snap onto is outlined (`CellHighlight`
  `#00a8ff`, class `rd-track-snap-highlight`, graph div `data-rd-track-snap=<track id>`; `previewSnap`). Railway > Snap
  to Track, localStorage `rd.railway.snapToTrack` (default on). Installed on every tab graph (`installRailwayRoutes`
  sweeps on start/`tab-changed`). `SNAP_DISTANCE` 40 is only the "belongs to the track" distance (Railway Script sync).
- **Track sections from detection points** (`track-sections.ts`, lazy; user-confirmed behaviour): a track with TC
  joints (insulatedJoint) and/or axle counters is split into track sections at them. Boundaries: points whose centre is
  within `ON_TRACK_DISTANCE` 12 of the track line (or naming the track via `rdTrackId`, within `SNAP_DISTANCE` 40), not
  within `MIN_SECTION` 4 of a track end; points closer than 4 to each other are one boundary. n boundaries -> n + 1
  sections covering the whole track (track end pieces too). Each section = an edge on the track's parent right above the
  track (`SECTION_STYLE` = Railway Script's blue section line, label `%rdId%`), `trackId`, `sectionType` `tc` (all its
  boundaries joints) / `axleCounter` (one is an axle counter), with a km scale `kmStart`/`kmEnd`, with a metre scale
  (`length` or km) `length` [m]. Existing sections lying on the track (topology rule: ends + middle within 8) are reused:
  greedy by overlap, each piece keeps the cell, ID and data of the section it overlaps most (a tie: the first piece / the
  first section); an unchanged span (ends within 1) keeps its values (only an empty `trackId` / `sectionType` is filled);
  a moved span gets the new geometry (a section drawn as a shape or with terminals is replaced by a section line with its
  value); pieces without one get the next free `TS<n>`; left-over sections are deleted and their IDs leave every
  detection point's `sections` (routes naming them: route checks, Update Route Paths). Each boundary point's `sections` =
  its two sections first, then IDs of sections on other tracks it already listed. Tracks with `rdScript` (Railway Script)
  are skipped: the script owns their sections. One model update.
  - **Auto** (`auto-sections-hook.ts`, eager and small; setup-graph installer `auto-sections`, editor graphs): Railway >
    Auto-split Tracks into Sections (`toggleAutoSections`) and the Data panel's diagram settings: per diagram, root
    attribute `rdAutoSections` (`0` = off, missing = on; project-settings.ts, saved with the file, one undo step). On the
    model's BEFORE_UNDO, an edit that inserted / moved / deleted a joint or axle counter or changed its `rdTrackId`
    (`classifySectionEdit`) gets the split of the tracks within 40 of the point's old and new centre appended to the SAME
    edit (one Ctrl+Z). The pass is added as a one-shot listener while the event fires, so it runs last in that dispatch,
    after snap to track (maxGraph's EventSource iterates its live listener array; canary test). RootChange (load, page
    switch) and edits that insert a track section (template, paste of a layout) are left alone; undo / redo replay
    without BEFORE_UNDO. Logic lazy (loaded at install while on); an edit before it loaded gets its own edit.
  - **Command** `railwayRoute:splitSections`: Railway > Split Tracks into Sections, context menu "Split into Sections"
    (shown for tracks, track sections, joints, axle counters): the selected tracks, else the tracks of the selected
    joints / axle counters / sections, else every track with a detection point; toast with created / resized / removed
    counts or "up to date" (and the skipped Railway Script tracks).
  - Tests: `src/railway/__tests__/track-sections.test.ts`, `tests/e2e/track-sections.spec.ts`.
- **km** (`km.ts`): linear from km start (first point of the centre line) to km end; Railway > Recalculate km sets `rdKm`
  of objects naming a track with km start/end (within 60, rounded to metres, one undo step). Railway > km Ruler (toolbar `#btn-km-ruler`)
  (localStorage `rd.railway.kmRuler`): ticks/labels (`12+345`) along the selected track(s) in an overlay; round step so
  ticks are >= 40 units apart, every 5th step and the ends labelled.
- **Train run** (Railway > Train Run…, `railwayRoute:trainRun`, handled by `train-run/install-train-run.ts`): animated run
  over a route chain, see [train-run.md](train-run.md).
- Wiring (`install-railway-routes.ts`, one call in `boot/features.ts`): menu items `data-action="railwayRoute:<cmd>"`
  (tool, routeTable, conflictTable, conflictMatrix, ruleSettings, updateRoutes, createRoutes, recalcKm, splitSections, toggleSnap, toggleRoutes, toggleKmRuler) -> the `railwayRoute:` command
  emits the bus event `railway-route-request` (also the toolbar route tool / km ruler buttons); `aria-checked` kept in sync.
- Tests: `src/railway/__tests__/routes.test.ts` (topology incl. sections/vertex points, path search over points and
  signal directions, route tool, route object draw.io round trip + undo, conflicts/tables, route checks, snapping math +
  undoable snap, km interpolation/recalc/ruler), `tests/e2e/ertms-routes.spec.ts`.
