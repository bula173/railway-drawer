# E2E specs (tests/e2e)

- CI fails on flaky tests (`failOnFlakyTests` with CI set): the 2 retries only absorb infrastructure failures and a
  test that passes only on a retry fails the run. `tests/e2e/warmup.ts` (global setup) opens the app once before the first
  test, so no test meets a cold dev server (Vite transforms the modules on the first request). Production code has no `console.log`/`info`/`debug` (eslint
  `no-console` error, warn/error allowed): log through `src/drawio/logger.ts` (debug only in dev builds).
- All specs run on any port, headless and offline (`E2E_PORT`, default 3000). The chromium project uses
  `devices['Desktop Chrome']`.
- vitest includes `src/**/*.test.ts`; Playwright only runs `tests/e2e/*.spec.ts` (`testMatch`). `tsconfig.json` only covers `src`.
- `tests/e2e/legacy-smoke.spec.ts`: drop shape, Ctrl+Z/Ctrl+Y, reload keeps it; no editor switch in the top bar or
  the View menu; `?editor=drawio|legacy|main` opens the editor and drops `railway-drawer-editor-mode`; the former
  draw.io view's autosaved document (`railway-drawer-drawio-doc`) opens once as new tabs.
- `tests/e2e/drawio-compat.spec.ts`: File > Open of draw.io files (compressed multi-page fixture, draw.io desktop
  fixture) -> labels render -> File > Export As… writes a valid `<mxfile>` with the same pages, ids, cells, wrapper
  attributes and styles, hidden pages unchanged, stable re-export; Templates > Import… of the ERTMS library
  (37 entries) and Export… as `<mxlibrary>`.
- `tests/e2e/drawio-palette.spec.ts` (any port): Shapes tab (no draw.io/Stencils tabs) renders the palettes, one merged "General" (no "Basic" section/menu entry, flag migration, merged app shapes insert, search without duplicates), "More shapes…" toggles, inserts keep draw.io styles, autosave
  writes real draw.io shape names; palette tiles (preview-fit.ts): ERTMS tiles 56 px wide, a balise drawn smaller than a
  signal, the Distance arrow shortened with a >= 1 px stroke, the Gradient profile cropped to a legible height.
- `tests/e2e/share.spec.ts` (any port): Share dialog, `#R` link round trip into a fresh browser context, downloads.
  Provider sections: "Not configured — <reason>" (user text), admin steps (`availability.details`: VITE_* variables, app
  registrations) + `helpUrl` ("Setup guide") only in the collapsed "How to enable" disclosure (`share-provider-<id>-howto`);
  runtime settings (`share-provider-<id>-settings`) are collapsed by default.
- `tests/e2e/gitlab.spec.ts` (any port): GitLab "Not configured" -> runtime settings -> Open/Save + sign-in button,
  File-menu items without reload, `?gitlab=` link on an unconfigured browser. Requests to the fake GitLab URL are
  intercepted and must not happen.
- `tests/e2e/remote-persist.spec.ts` (any port): dev-only fake provider (below): open a "remote" file, edit (dirty dot),
  reload (beforeunload prompt accepted), binding restored unverified, Ctrl+S saves with the stored version; after a
  reload signed out + remote changed -> sign-in dialog -> conflict dialog; status-bar menu Reload (confirm), File >
  Unlink (also after reload); File > Open from disk unbinds.
- `tests/e2e/scenarios.spec.ts` (any port): new scenario, 3 steps, ←/→ presentation, Esc restores the live drawing and
  its undo history, rename/reorder (↓ and drag)/delete step, reload, File > Save pages "<Scenario> / <n>. <step>",
  reopen; replace drawing (confirm, Ctrl+Z).
- `tests/e2e/scenario-uml-text.spec.ts` (any port): step editor with PlantUML sequence + Markdown (live previews), 2 steps,
  view step 1 -> side panel UML svg + Markdown heading/list, Next -> step 2 content (drawing too), ← back, collapse kept
  over a reload, edit keeps the values, File > Save `.drawio` has `rdStepUml`/`rdStepText`, File > Export Scenario (HTML)
  has 2 drawings (data: SVG images), 2 UML SVGs and the Markdown. Fails if anything goes to a PlantUML server.
- `tests/e2e/scenario-doc.spec.ts` (any port): 3 steps that add/move/restyle/remove hexagons (graph via the service
  registry), "Show changes" (legend, data-diff-* counts, Changes list, highlight strokes in the view SVG, snapshots without
  `rdDiff`), autoplay (1 s, Space plays to the end and stops, Space pauses), File > Export Scenario (PDF)… landscape (%PDF,
  pages >= 4, DejaVu embedded, 3 images, no "UML as vector failed" warning), Slides from the panel button (3 step slides,
  highlighted drawings, opened as a data: page under its CSP: keys move, counter); "Export ▾" of a row (disabled without
  steps, one row with Present and ⋯ in the 280 px panel, Enter/Space/arrows/Home/End/Esc, PDF via the keyboard -> download) and
  of the view banner (keys stay in the menu, Esc keeps the view; slides and HTML document downloads).
- `tests/e2e/templates.spec.ts` (any port): ERTMS palette 18 entries, Templates tab 19 ERTMS templates (search,
  insert, open as new diagram, drag), tab bar labels not cut, Save as Template… -> reload -> insert, rename, delete.
- `tests/e2e/ertms-data.spec.ts` (any port): ERTMS palette signal/balise get their kind and IDs on insert, Data panel
  fields (km chainage `12+345`, enum, text with Polish characters), duplicate signal ID -> Checks error + badge,
  click selects the cell, Edit -> fix clears it, Ctrl+Z/Ctrl+Y, File > Export > Railway Data > Signals (CSV: BOM, rows),
  reload keeps the data, File > Save writes `<object rdKind=... rdId=...>`.
- `tests/e2e/theme-contrast.spec.ts` (any port): light and dark theme (localStorage `rd.theme` with the opposite
  system preference emulated, and View > Dark Mode both ways): opens every surface (menus incl. Railway + File > Import / Export > Railway Data / Scenario submenus, toolbar, left tabs
  Shapes/Templates/Layers/PlantUML/ERTMS, Properties canvas/Text/Style/Arrange, Data, Checks, Scenarios, AI (settings, pairing), scenario
  dialog + step editor + view, context menu, Save as Template (with error), Share, Keyboard Shortcuts, About, Save As
  (with error), image upload,
  shape designer, all 4 notification types, status/tab bars; a second test per theme: context menu with the railway Position ▸ submenu open, Railway > Object State submenu,
  states legend, Route tool panel + Route
  Table/Interlocking dialog on a loaded layout (route table, conflicts matrix, interlocking table tabs; Rule settings
  dialog; ETCS data editor of BG1 after Recompute: badges, mismatch, problems, Save error; telegrams tab), Train run panel + events list, scenario view with "Show changes" legend/Changes list and autoplay
  running, scenario PDF export options, fake-remote (`rd.fakeRemote`) Open dialog, status menu, Reload confirm; a third test
  per theme: Railway Script tab with an example made invalid (error + warning: problem list, gutter, inline marks), conflict
  banner and toolbar; the editor's text-transparent highlight mirror carries `data-contrast-skip` (its text is skipped only
  while fully transparent) and its `mark`s are checked instead: underline >= 3 on the editor and mark background, editor
  text >= 4.5 on the mark background) and requires WCAG contrast >= 4.5 (3 for large or
  symbol-only text; disabled exempt) between each visible text's color and its effective background (ancestors
  composited until opaque). Diagram content (tab graphs, thumbnails, SVG, canvas) is skipped. Offenders are listed as
  `theme: surface | selector | "text" | fg on bg = ratio`. Screenshots: `test-results/theme-contrast/<theme>-*.png`.
- `tests/e2e/dark-shapes.spec.ts` (any port): dark theme diagram content. Inserts an ERTMS signal, balise, track, point,
  train, a Text and a default Rectangle from the palette plus a `mxgraph.basic.star` with `strokeColor=#000000`, an
  inline `stencil(...)` whose own XML paints `#000000`, a dark-grey HTML label and blue text, and requires every
  rendered SVG stroke >= 3:1 and every label colour >= 4.5:1 against the canvas (#121212); the stored cell styles stay
  unchanged; selection border/handles and `feedbackColor('#0000FF')` >= 3:1. General + ERTMS + the three railway library thumbnails (strokes
  and text against the thumb's background) and the first template thumbnails (strokes) likewise; the Track thumbnail has
  the canvas's stroke; View > Dark Mode back to light re-renders thumbnails light. File > Export As (.drawio, minus
  `modified`/`etag`/`agent`/`version`) and the PNG export (decoded pixels, SHA-256) are identical in light and dark.
  Screenshots: `test-results/dark-shapes/*.png`.
- `tests/e2e/ertms-routes.spec.ts` (any port): loads a layout (T1, T2, points W1, S1-S3) with `tab.document.load`,
  Route tool (toolbar `#btn-route-tool`, clicks on signals) creates R1 (S1->S3, W1 reverse) and R2 (S1->S2, W1 normal),
  Railway > Route Table… rows + CSV/XLSX, Interlocking tab lists R1/R2, route edited in the Data panel, wrong points
  position -> `route-points` issue, Railway > Show Routes, ERTMS signal dropped near T1 snaps (side, rdTrackId, km),
  moved next to T2 re-snaps, Ctrl+Z/Ctrl+Y, Railway > Recalculate km, km ruler.
- `tests/e2e/railml.spec.ts` (any port): layout (T1/T2, W1, S1-S3, BG1 with B1/B2, AC1, route R1) loaded with
  `tab.document.load`; File > Export > railML 3.2… dialog (counts, checks, extension box) -> download parsed in the
  page (4 netElements, a None relation, signals, switch branchCourse, balise group, axle counter, route entry ->
  signalIL -> signalIS, facing switch); File > Import > railML 3.2… (file chooser, `station-topology.railml`) -> new active tab
  "Station Arnau", notes dialog, cells per kind, signal data incl. `rdRailmlId`, ERTMS group symbol, route on
  `rd-routes`; re-export keeps the preserved `operationalPoint`; File > Open of a `.railml` and a file drop on
  `#graph-container` (`station-visualization.railml`) open new tabs at the visualization coordinates.
- `tests/e2e/editor-commands.spec.ts` (any port): Arrange > Bring Forward / Send Backward (multi-selection, one undo
  step each) + To Front / To Back on the layer's child order and the SVG stacking, Edit > Select All and Ctrl+A (layer
  cells + descendants like draw.io; not while typing in the title field), File > Export > PNG/SVG in light and dark
  theme (PNG signature, white corner, the cell's own light fill; SVG parses, has the labels, `#dae8fc`, white
  background), `exportAsJson()` of the active tab, project rename in the top bar -> Export As… file name +
  `<diagram name>`, kept over a reload, Esc cancels.
- `tests/e2e/interaction.spec.ts` (any port, real `page.mouse` input): press+drag in the middle of a rectangle/ellipse moves
  it (one undo step, no edge), a multi-selection moves together, a connection starts from a connection point (A -> B),
  group: first click selects the group, second the child, a drag on a child moves the group; an edge moves by its body
  and reconnects by its end handle; ERTMS (Signal Right 3/Left 3, Single Balise Right, Train) and General palette shapes
  move when dragged by the middle (the signal's centre is a gap of its group); locked cell / cell on a locked layer:
  Arrange X/Y/W/H/rotation/flip disabled, late change events ignored; arrow keys nudge (1 px, Shift = grid, one undo
  step each, never locked cells, not while typing); right-click Lock/Unlock keeps the selection (single, multi, group via
  its child or a gap, edge); project name per tab (rename, switch, label = project name relabelled, export names,
  reload); File > Open of a file with old app layers (`rdLayerId`) -> 3 draw.io layers, unsaved, saved without rdLayerId.
- `tests/e2e/hover-arrows.spec.ts` (any port, real `page.mouse` input): hover shows 4 arrows just outside the shape
  (constant size at zoom 2), leaving / Escape / a pressed button hide them; click on the right arrow -> clone 80 to the
  right + edge, selected, one undo removes both (faded clone preview on arrow hover); a shape in the arrow's direction is
  connected instead (target preview), Cmd/Ctrl+click clones anyway; drag from an arrow onto B -> edge A->B, onto the blank
  canvas -> connected clone at the drop point (one undo step), an arrow lying on an edge is hidden; locked cell / locked
  layer: none; Alt hides; View > Connection Arrows off (persisted over a reload), Alt+Shift+A on; ERTMS Signal Right 3
  clone keeps kind/direction and gets `S2` (no duplicate-id check); a signal clone on a track snaps in the same undo
  step (`rdTrackId`, `rdKm`); no arrows on the track edge or with the Route tool; arrow fill >= 3:1 on the light and dark canvas.
- `tests/e2e/move-connect.spec.ts` (any port, real `page.mouse` input, 1600x1100 viewport): drags of a rectangle, an ERTMS
  signal (group), a balise, a track (edge) and a template text cell land where released (±1 px) with the grid off and on the
  grid with it on, at zoom 100 % and 150 %; Alt held while dragging ignores grid and track snap; a signal 60 px from a track
  stays, 8 px snaps beside it with the track highlighted during the drag (`.rd-track-snap-highlight`,
  `data-rd-track-snap` on the graph div); ArrowDown moves a snapped signal 1 px; a balise dropped on a track does not split
  it, nor goes into a signal; the dragged cell is the one under the pointer; connecting: 16 visible 'x' points on a
  rectangle, from a quarter point (fixed exit, floating entry, blue target), balise -> signal group, signal point ->
  rectangle, a new edge ends at the release point, an edge end dropped on a body connects floating, hover-arrow drag.
- `tests/e2e/interlocking.spec.ts` (any port): a crossover layout (T1/T2 with km, W1/W2, S1-S4) with three routes on
  `rd-routes` loaded with `tab.document.load`; Railway > Conflict Matrix… (matrix cells `td[data-row][data-col]`,
  symmetric, S P F / free / ×, pairs), matrix CSV, Interlocking table tab (roles, flank protection, aspects), the XLSX
  download unzipped in node (stored ZIP) and its sheets parsed (Polish PKP headers, then "English headers"),
  Railway > Rule Settings… (min overlap 150 m -> 3 live `overlap-length` findings with a related link, stored as
  `rdRuleSettings`; min > max refused; Reset to defaults -> findings and attribute gone), rule notes. In CI.
- `tests/e2e/etcs-data.spec.ts` (any port): ERTMS template `ertms-tpl-20` opened as a new diagram (T1, single-balise
  groups BG1/BG4/BG6, three main signals); T1 length + speed limit in the Data panel; BG1's Data panel "ETCS data…"
  opens the editor; packets 5 + 27 added (missing D_LINK listed), Recompute from drawing fills D_LINK to BG4 / BG6
  (from the geometry and the length), NID_BG, Q_LINKORIENTATION and the SSP (120 km/h, `end` at S6) marked "from
  drawing"; Q_LOCACC 99 -> problem + `aria-invalid` + Save refused; a hand-set D_LINK -> mismatch "drawing: … m" +
  Use; telegram view (830 bits, hex `A1…`); Save -> `rdEtcs` JSON, Data panel summary, live checks
  (`etcs-no-packets` ×2), Railway > ETCS Data…; File > Export > Railway Data > Balise ETCS data (.xlsx) parsed
  (sheets "Balise groups" / "Balise data", D_LINK row source "drawing"); Ctrl+Z / Ctrl+Y of the save; File > Save
  keeps `rdEtcs`. Screenshots in the test output dir. In CI.
- `tests/e2e/press-to-move.spec.ts` (any port, real `page.mouse` input, 1600x1100): every kind of object (draw.io
  rectangle 40x20 / 120x60, ellipse, text, image, AWS icon, mxgraph.basic stencil, ERTMS signal group, balise, PKP semafor
  group, turnout, track, connector, template group) hovered, pressed over a grid incl. near edges/corners and dragged 30 px:
  each press moves it unless it is on a visible connection point (helper rule = `isOnSourcePoint`), at 100 % (small ones
  also 200 %); on a point of an unselected rectangle connects, 2 px inside / selected moves; background pans, Shift+drag
  rubber band; Shift+click toggles, Alt+click selects behind (cycling); a selected small symbol moves from its body (no
  resize); a signal in a track's hit halo moves itself; a turnout leg follows its track. Shared helper
  `tests/e2e/helpers/press-probe-lib.ts`; the full 5x5 grid at 100/200 % is `tests/e2e/helpers/press-probe.spec.ts`
  (`PRESS_PROBE=1 PRESS_PROBE_OUT=<file.md>`), drag smoothness `tests/e2e/helpers/drag-perf.spec.ts` (`DRAG_PERF=1`);
  both are skipped otherwise.
- `tests/e2e/deselect.spec.ts` (any port, real `page.mouse` / keyboard, 1600x1100, light theme, 100 %): for a draw.io
  rectangle, a text, an ERTMS signal group, a track and a template group a click on the empty canvas, Escape and a click
  with 3 px jitter deselect; label editor (rectangle, text) and railway ID editor (signal, track): a click on the empty
  canvas commits and keeps the edited cell selected, the second click deselects; Escape cancels the editor (selection
  kept), the next Escape deselects; Ctrl/Cmd+Enter commits a label; editing then a click on another object selects it;
  Properties / Data panel field + canvas click deselects, Escape blurs the field and a second Escape deselects; a click in
  a draw.io group's gap selects the group; the scroll padding and the canvas edge deselect (also ending an edit first);
  a pan drag (right button) keeps the selection and opens no menu; the > 10 cells selection box lets background clicks through. Each test prints its
  scenario table. In CI.
- `tests/e2e/print-sheets.spec.ts` (any port; `PRINT_SHEETS_SHOTS=<dir>` keeps the screenshots and the PDF): File >
  Page Setup… A3 landscape + Title Block… + Revisions… (Polish text) -> the sheet border overlay (format, title block
  fields, sheet 1 z 1, frame) on the canvas; View > Pages… adds a page; View > Insert Sheet Reference… markers on both
  pages, a real click goes to the target page; File > Export > Sheets (PDF): 2 pages, MediaBox A3 landscape, DejaVu
  embedded, the text of each page read through the fonts' ToUnicode maps (title block, revision, drawing labels, marker
  labels with the target sheet number, legend); File > Print… (window.print stubbed): 2 sheets in `#rd-print-root`, app
  hidden under print media, container removed on afterprint; the .drawio keeps page/pageScale/pageWidth/pageHeight,
  rdSheetTitle, rdTitleBlock and the page links.
- `tests/e2e/canvas-scroll.spec.ts` (any port, real `page.mouse` / keyboard input, scrollbars shown: the spec drops
  Playwright's `--hide-scrollbars`): zoomed in, the tab graph div scrolls (not `#graph-container`) with 12 px scrollbars;
  wheel scrolls, Shift+wheel horizontally, Ctrl+wheel zooms keeping the point under the pointer (±3 px), zoom buttons /
  View menu / zoom select keep the view centre, Fit centres the content; content at negative coordinates is reachable and
  clickable (also at 400 %); grid lines (pixel checks) in all four far corners at 400 %, at 200 %, after enlarging the
  window and after Fit, scrollbar thumb/track pixels (light, dark); hover arrows and the km ruler stay on their shapes
  after zoom + scroll; the State Legend stays fixed above the scrollbar; dragging a shape / Shift+drag rubber band at the
  edge autoscrolls; a right-drag pans (no selection change, nothing moves, no context menu, also starting on a shape),
  a right click opens the context menu; a plain drag on the background draws the rubber band (selects A and B, no
  scroll), Ctrl/Cmd+drag adds, Shift+drag too, a click on the background clears the selection, a press on a shape still
  moves it; Space+drag and middle-drag pan; a tab keeps zoom and scroll across a tab switch.
- `tests/e2e/drawio-mechanics.spec.ts` (any port, real input): the draw.io mechanics of docs/architecture/interaction.md
  — rubber band (plain, Shift adds, Alt over a shape), right-drag pan + right-click menu, Space pan, Alt / Ctrl+wheel
  zoom, wheel scroll; Shift / Ctrl+click toggle, group then child, Ctrl/Cmd+Shift+U ungroup, Ctrl/Cmd+drag clone;
  Enter / F2 edit (Space does not), arrows move, Ctrl/Cmd(+Shift)+arrows resize (one undo step), Ctrl/Cmd+Enter
  duplicate, Ctrl/Cmd+Shift+G grid, Ctrl/Cmd+Shift+H fit. In CI.
- `tests/e2e/object-states.spec.ts` (any port, real right-clicks; layout with sections TC1-TC3, points W1, lamp-group
  signal S1, route R1 via `tab.document.load`): TC2 State ▸ Occupied -> rendered stroke red, File > Save has
  `rdState="occupied"` + `rdBaseStyle` + `strokeColor=#ff0000`, radio check, Reset State restores, one Ctrl+Z step each;
  S1 Aspect ▸ Proceed -> both lamps green (mast unchanged); W1 Position ▸ Normal (opacity 0.3) / Reverse; multi-selection
  (one undo); Data panel State select; route Set (sections/route green, W1 reverse, S1 proceed) / Railway > Object State >
  Occupy Route / Release (W1 back); State Legend; scenario "Show changes" lists `TC2: free → occupied` and `S2: aspect stop →
  proceed`; dark theme renders the state colours unchanged; Reset All States. Screenshots `test-results/object-states/`.
- `tests/e2e/auto-routes.spec.ts` (any port, real mouse / keys; station T1 + W1 + T2, nominal signals S1, S4, S2, S3
  inserted in one edit): Auto-create Routes (default on) -> S1>S4 (W1 normal), S1>S3 (W1 reverse), S4>S2 on the Routes
  layer, rendered, auto-marked, in S1's `routes`; Delete on S4 -> S1>S2 instead, ONE Ctrl+Z restores S4 and its routes;
  dragging S2 moves the end of S4>S2. Switched off for the diagram (menu checkbox -> `rdAutoRoutes="0"`): Edit > Delete of S4
  leaves its routes until Railway > Create Routes (toast "Routes: 1 created …, 2 removed …", then "Routes are up to
  date"); the Data panel checkbox switches it back on. Screenshot
  `test-results/auto-routes/routes.png`.
- `tests/e2e/track-sections.spec.ts` (any port, real mouse; track T1 km 1-1.6 with TC joints J1 / J2 inserted in one
  edit, no sections): Auto-split Tracks into Sections (default on) -> TS1-TS3 between the joints and the track ends, rendered,
  joints' `sections` = their two sections; dragging J1 moves the boundary (IDs kept), ONE Ctrl+Z undoes the drag and the
  split; Delete on J2 merges its sections (a tie keeps the first ID). Switched off for the diagram (Railway menu checkbox -> root
  attribute `rdAutoSections="0"`) a drag changes no section; the track's context menu "Split into Sections" brings them up
  to date (toast "Split T1 …"), Railway > Split Tracks into Sections then reports "up to date"; the Data panel's diagram
  settings show it unchecked, a new tab has it on. Screenshot `test-results/track-sections/split.png`.
- `tests/e2e/train-run.spec.ts` (any port; layout TC1-TC4 200 m, S1-S3, R1/R2, train TR1 ETCS L2 72 km/h 100 m via
  `tab.document.load`): Railway > Train Run… (defaults from TR1, routes "R1, R2", 13 events), t = 0 reserved green /
  overlap / S1 proceed in the view graph, play at 10×: a MutationObserver log of `data-occupied` = '' → TC1 → TC1,TC2 →
  TC2 → TC2,TC3 → TC3 (times within 1 s), the train cell moves monotonically to S3, live model untouched while playing,
  end state, scrubber t = 17 s (TC1/TC2 rendered #ff0000, head 240 m), ⏭ / ←, Esc restores the exact XML with no undo
  step; selected route preselected, "Create scenario from run" -> Scenarios panel "6 steps" with names, ▶ Present
  shows text + UML (position report), saved project = drawing unchanged + 6 step pages; Keep final state = one Ctrl+Z.
  Screenshots `test-results/train-run/`.
- `tests/e2e/speed-profile.spec.ts` (any port; TC1-TC4 200 m with speed limits 100/60/80/40 and gradients, S1-S3,
  R1/R2, BG1, via `tab.document.load`): Railway > Speed Profile… with R1 + R2 selected: SSP steps, gradient bars,
  markers (S1, BG1, S2, S3, EoA, SvL 800 m), the six curves, the indication warning; preset freight moves the
  curves, a hand-edited value -> custom; Profile / Curves CSV parsed, SVG (inlined colours) and PNG downloads;
  Save train in diagram -> `rdTrainParams`, one undo step; two selected signals; unknown route -> error; the two
  braking rules listed (off) in Rule Settings. `test.slow()`. Screenshots `test-results/speed-profile/`.
- `tests/e2e/compare-review.spec.ts` (any port): station (`rdAutoRoutes="0"`: no automatic routes from the edits) opened via File > Open and edited -> File > Compare… "last saved
  version" (as opened) -> highlights (one rdDiff cell per change), change list in railway wording, kind filter, zoom ring,
  CSV, Esc; comment on S2 with Ctrl/Cmd+Alt+M -> marker top-left of the cell, reply, resolve, status Accepted, reload
  (autosave) keeps it, Review panel item / filters / record CSV / jump, .drawio has `rdReview`; fake remote file with
  history -> stored versions listed, two commits compared. Theme contrast: `compare view, comment markers, thread popover
  and Review panel` per theme (6 surfaces).
- `tests/e2e/scenario-from-description.spec.ts` (any port; Anthropic Messages API mocked with `page.route`, key written
  with `writeSettings`): Extras > Scenario from Description… with the Polish L1→L2 description (light and dark) -> mocked
  tool calls (list_templates, apply_railway_script with the skill's `TRANSITION_SCRIPT`, create_scenario, 3 steps of
  set_states / show_etcs_state / add_scenario_step, check_drawing / check_layout, view_scenario); the reply held at step 2
  to check the progress log (disabled fields, Cancel); then the dialog closes, a new tab, the view plays step 1, 3 steps
  each with occupancy and the ETCS overlay, the request has the skill prompt and no key; the notification's Undo removes
  scenario and layout. Cancel during a request -> "Cancelled."; no provider -> notice, "Open the AI tab"; the Scenarios
  panel's "From description…". Screenshots `SFD_SHOT_DIR` (default: the test output folder). theme-contrast audits the
  dialog (no-provider notice; tool log with an error, status, reply) per theme (2 surfaces).
- `tests/e2e/test-spec-report.spec.ts` (any port): "Level transition L1 → L2" template + 3-step scenario + Polish title block
  (set up through `executeAiTool` on the active tab) -> File > Export > Scenario > Test Specification… XLSX (zip parsed:
  summary + one case sheet, Given / When / Then, state changes) -> File > Export > Design Report (PDF)…: 11 section rows,
  speed profiles off by default (switched on), cover / contents not movable, rule checks moved first; PDF parsed
  (`src/scenarios/__tests__/pdf-text-helper.ts`): >= 10 pages, cover with Polish letters, contents in the chosen order with
  page numbers whose pages carry the section headings, sheet title block, "Strona x z y" + "Nr rysunku" headers / footers;
  Cancel during a run (slow fonts via `setDesignReportDeps`) -> "Cancelled."; AI tool export_design_report (en, 2 sections).
  `REPORT_OUT=<dir>` keeps the XLSX / PDFs. theme-contrast audits the test specification and design report dialogs.
- `tests/e2e/smart-suggestions.spec.ts` (any port; track T1 km 0–1, S1, BG1, TR1 via `tab.document.load`, real mouse
  rests): signal -> bar below it outside the south hover arrow, ghost on hover, "Next signal" = S2 nominal ahead with km,
  selected, one undo step; track below the line -> balise group at that km (2 balises); balise group -> train before
  it; train -> MA curve group (`rdMaCurve`, EoA S1), keyboard focus / ←→ / Enter; Esc hides; View > Smart Suggestions
  off (persisted) shows none; dark theme bars + a reverse signal above the track. Screenshots
  `test-results/smart-suggestions/` (`SUG_SHOTS` overrides). The bar is also in the theme-contrast audit.
- `tests/e2e/ai-scenarios.spec.ts` (any port, Anthropic API mocked with `page.route`, no key/network): "Przygotuj scenariusz
  wjazdu pociągu…" -> mocked list_templates / insert_template (newTab, "Level transition L1 → L2") / build_scenario (3 steps
  with states) / view_scenario -> friendly tool-log lines, new active tab, incremental step states, the scenario view steps
  1/3 -> 3/3, the Scenarios panel lists the steps; confirm mode: Discard of add_scenario_step removes the step and its states.
- `tests/e2e/ai.spec.ts` (any port, Anthropic API mocked with `page.route`, SSE from `src/ai/__tests__/sse.ts`, no key/network):
  AI panel key masked + only in localStorage `rd.ai.settings` (cache/other storage/requests never contain it), Remove; a typed
  request -> mocked tool calls (get_drawing, apply_railway_script, set_states) draw T1/S1/S2 -> "Undo AI turn" (2 steps);
  confirm mode card -> Discard undoes and the next request's tool_result says so; "Create pairing code" (URL `/mcp?pair=rdp1.…`,
  Claude Code command, kept over a reload in sessionStorage `rd.ai.pairing`, Disconnect); local bridge round trip
  (`tools/mcp-local/src/bridge-server.ts` started in the test process, panel connects, relayed apply draws, wrong secret refused).
- `tests/e2e/mcp-setup-script.spec.ts` (any port, offline): AI panel > Connect to AI assistant > Setup script (lazy chunk):
  asks for a pairing code, then the script per OS / client (Windows `.ps1`, Linux `.sh`, macOS `.command`) holds
  `<origin>/mcp` + the token; Claude Code only / Desktop only lines; Copy = clipboard text, Download = same text and file
  name; New code regenerates, Disconnect hides it; local mode refuses a quoting path and accepts a clean one; Test connection
  with a mocked 302 (Cloudflare Access) -> "blocked" warning, mocked Worker 401 `pairing_required` -> OK. theme-contrast
  audits the block (remote with the Access warning, local with the path error) in both themes.
- `tests/e2e/numbering-live-checks.spec.ts` (any port): on a Railway Script layout, Railway > Renumber Objects… with signals
  only, preset `S{n}` PKP parity: nominal signals km ascending -> S1, S3, S5, reverse -> S2; routes' entry / exit, `rdScript`
  keys and the script text follow (no conflict banner); Edit > Undo restores IDs and text. Live checks: aspects 9 on a
  signal -> error badge (`data-cell-id`), hover popup with the message, F8 walks the problems to it (selected, popup open),
  Shift+F8 moves on, View > Show Problems on Canvas off hides all badges (on: back), aspects 3 removes the error.
  theme-contrast audits the Renumber dialog (preview) and the badges + popup in both themes.
- `tests/e2e/railway-script.spec.ts` (any port): Railway Script tab: a typed script (tracks, points, signals, route) is drawn
  by auto-apply ("Applied: 7 objects", `rdScript`, route on `rd-routes`), a text km edit moves the signal, a real mouse drag
  of the signal updates `at` in the text (comments/other lines kept), an enum error is listed at `13:col`, click selects it,
  the drawing stays unchanged, reload keeps the script ("In sync with the drawing"); File > Import > Railway Script… (new
  tab named after `name`), File > Export > Railway Script… (.rdl.yaml = the text, .rdl.json = the data, generated for a tab
  without a script).
- `tests/e2e/all-shapes.spec.ts` (any port): every draw.io library. More shapes… dialog (draw.io's categories, all
  libraries off, ⓘ trademark note on vendor sets, preview pane, filter) turns on UML, BPMN 2.0, AWS 2026; their
  sections render (vendored JS shapes + stencils, no thumbnail errors); Actor, Lambda, Actor Lifeline insert and the
  autosave holds their exact draw.io styles; the choice survives a reload. Search "actor"/"lambda"/"router" lists
  hidden libraries grouped by library (a result inserts, "Show library" adds it). User libraries: ＋ Add library > import
  file, insert + ＋ (add selection), drag a General tile onto it, ✎ rename, reload keeps it, ⤓ export = draw.io
  `<mxlibrary>` (escaped JSON body, 3 entries, style verbatim), × removes.
- `tests/e2e/railway-shapes.spec.ts` (any port): the railway library sections follow ERTMS (ERTMS/ETCS extra, Polish
  signalling (PKP PLK), Track layout; captioned, > 30 tiles each); "Semafor 3-komorowy prawy" inserts as signal S1
  (main, nominal, 3 aspects) and Railway > Object State > Proceed / Stop paints its 3 lamps; a second semafor gets S2;
  search "tarcza" (Polish tarcze) and "marker board" (the 4 ETCS marker boards); "Points 1:9 Left (toe left)" inserts T1
  + W1 (hand left) and File > Export railML 3.2… downloads a parseable file with one `switchIS`; symbol size standard:
  ERTMS, PKP and ETCS-extra signals insert with equal 50x20 boxes (model and rendered, lamps found), marker boards /
  W boards 30x20, balises of every library 12x12.
- `tests/e2e/ux-batch2b.spec.ts` (any port): ERTMS palette first + expanded, captions, EN/PL search in the ERTMS section (zwrotnica, semafor,
  balisa); palette click placement (cascade without overlap, next to the selected shape + edge, balise onto the selected
  track = its track reference, one undo each); scenario "▶ Present" + "⋯" menu (items, Esc, Duplicate, 24 px targets);
  start card (forced via `rd.startCard.force`: Esc, drop passes and dismisses, ERTMS action focuses the palette, "Don't
  show again"); template topic names + hover preview; 390 px `rd-narrow` banner (dismissible) and canvas width > 300.
- `tests/e2e/ux-batch3.spec.ts` (any port): double-click on a railway signal edits its ID in place (`rd-id-editor`; route
  entry follows, one undo step, duplicate refused with `aria-invalid`, Esc), Shift+double-click opens Data, plain shapes keep
  label editing, `user-select: none` on diagram labels; selection colours #0f8bd0 / #29b6f2 (never #00FF00); a template
  opened as a new diagram is at 150–200 %, inserted into a drawing it is one `.rd-multi-selection-box` without handlers and a
  drag moves every cell by the same delta; route tool guidance (2 `.rd-route-hl-target`, S4 `.rd-route-dim`, "no route in
  the signal direction", Esc cancels the start then leaves); one-click "+ Add step" (name field focused, Enter / Esc), row
  details (Markdown -> Text badge), Edit… dialog, step view of a zoomed + scrolled drawing shows the drawing; Arrange (Align,
  Distribute, Group/Ungroup, Rotate 90°, Flip, Lock/Unlock) / Edit (Duplicate, Select Vertices/Edges/None + keys) menus; Esc
  closes More shapes (selection kept), F1 not over Save As; no HTTP >= 400 on load; compact left tabs at 1440 px.
- `tests/e2e/ux-batch.spec.ts` (any port): menubar keyboard pattern (roles, ↓/↑/Home/End, ←/→ between menus, Enter, Esc
  returns focus) and `<kbd>` shortcut hints, Help > Keyboard Shortcuts (keys + mouse), Help > About = `#status-version`
  (package.json), Properties states none / canvas / cell incl. a transparent group selected by a click in its gap and the
  selection header ("Group", "2 shapes"), zoom select 100% at launch and after +/−/select/menu/fit, "+" and File > New open
  and show "Diagram <n>" (title in sync, no native dialog), context menu (13px, hints, Delete last after a separator, kept
  inside the window at the bottom-right), Save As (themed, focus trap, Esc, Enter downloads `<name>.drawio` and renames),
  Share dialog (one "Not configured", "How to enable" and provider settings collapsed), no start-up toast, "Saved in
  browser", Undo/Redo buttons disabled/enabled with the history.
- `tests/e2e/ux-batch2a.spec.ts` (any port): Railway menu (order of items, mouse, keyboard from File with →, End,
  Enter toggles km Ruler and the toolbar button follows; no railway items left in View/Extras, no emoji in the menus), File
  top level + Import / Export submenus (hover incl. nested Railway Data / Scenario, Download .drawio, keyboard → / ← / Enter /
  Esc with aria-expanded, Import > Image opens the upload dialog), toolbar (no emoji, every visible button has an SVG icon,
  aria-label, tooltip starting with it and >= 24 px, removed buttons and freehand tools gone, 6 groups, grid toggle =
  View > Grid, Align dropdown keyboard + Align top), side panels (toolbar / Ctrl+Shift+P / Ctrl+Shift+K / View menu, kept
  after reload, 8 px resize handle with hover line, drag + keyboard resize remembered, `body.rd-narrow` hides both and a
  toggle opens one), left tab strip (one row; at 1440 px all tabs fit as the compact strip; a 180 px panel puts the rest
  behind the » overflow menu with keyboard, chosen tab moves into the row, PlantUML closeable and reopened from Extras, a
  wide panel shows all tabs). e2e helpers in `tests/e2e/menu-helpers.ts`: `clickMenuItem`,
  `revealMenuItem`, `openLeftTab` (row or » menu), `leftTabLabels`.
- `tests/e2e/access-identity.spec.ts` (any port): top-bar Cloudflare Access user (`src/ui/access-identity.ts`; dev-only
  localStorage `rd.accessProbe` = '1' makes the localhost app ask): `/cdn-cgi/access/get-identity` routed to JSON ->
  email (ellipsis, tooltip) + "Log out" button before Share, icon-only below 900 px, click -> `/cdn-cgi/access/logout`;
  404 -> nothing shown, no app console errors; contrast (text 4.5, icons 3) of the element in light and dark.
- `tests/e2e/backlog-ui.spec.ts` (any port, real mouse / keyboard input): Align left / Distribute vertically on a
  rubber-band selection with a locked cell (locked one stays, one Ctrl+Z step each, Ctrl+Y); left tabs: no button in a
  button, PlantUML's "Close PlantUML tab" reached by Tab + Enter, Delete on the focused tab closes it (the selected shape
  stays), with a 180 px panel the » menu's "Close PlantUML" item (keyboard); 390 px: start card "Insert ERTMS symbols"
  opens the left panel for the session (`rd-panel-open-narrow`, stored state unchanged, hidden again after a reload);
  File > Open of a draw.io file with `grid="0" gridSize="20"` -> grid off (View > Grid / toolbar / `.rd-grid-on`), a new
  tab has its own grid, switching back, Download .drawio writes grid/gridSize back, toolbar toggle -> `grid="1"`, kept
  over a reload; palette click next to a selection: below when the east side is taken, Shift east, Ctrl/Cmd north,
  Ctrl/Cmd+Shift west, one undo each; tab label rename renames the matching project (title, export name), Save As
  relabels a tab named like the project, a label of its own stays (also over a reload).
- `tests/e2e/style-edit.spec.ts` (any port; the ERTMS template test switches Auto-create Routes off for its diagram): line color/width/dash and fill through the Properties panel on cells from an
  ERTMS template, a user template and the draw.io/ERTMS palettes (group first click, child second click); checks the
  cell's own style and the SVG. Reads the graph via `import('/src/services/service-registry.ts')` (dev server only).
- `tests/e2e/embed.spec.ts` (dev server with `RD_EMBED_DEV=1`, playwright.config.ts; any port): embed mode as ReqManTool
  frames it ([embed.md](embed.md)): a routed host page on `127.0.0.1` (file-level `--disable-features=LocalNetworkAccessChecks`:
  an address-less routed page framing localhost is blocked otherwise) frames `?embed=1&proto=json&…&lang=pl` in
  `<iframe sandbox="allow-scripts allow-downloads">`. Opaque origin (`window.origin === 'null'`, localStorage throws);
  hidden tabs / Share / AI / save status, the Polish bar; load xmlpng (draw.io file with an unknown shape and an
  `image=data:image/png,…` picture) -> drag a shape -> Save (whole `<mxfile>`, unknown style and picture unchanged) ->
  export xmlpng (ReqManTool's PNG reader finds the saved file, data URL <= 2,800,000 chars) -> status -> Close
  (`modified:false`); no request outside the host and the editor. Lossless Save and close of an unchanged draw.io file,
  Ctrl+S, Close with changes (confirm: Cancel / discard -> `modified:true`); `load` with `xml: ''` and the trimmed File menu;
  small frames (1100×820, 640×480): the three embed-bar buttons, the canvas and the right panel in view, no page
  scroll. Window mode: a routed host page opens the editor with `window.open` (the editor page fulfilled with the CSP
  `sandbox allow-scripts allow-downloads`: `window.origin === 'null'`): load, Save + export keep the window, Save and
  close + export close it. Host helpers: `tests/e2e/embed-host.ts`.
- `tests/e2e/migrate.spec.ts`: Railway > Migrate Open Diagrams to Latest Version on two SUBSET-026 templates whose routes
  were moved back over their tracks (an older file): both tabs migrated (notification "Migrated 2 of 3"), one undo
  step per tab, a second run finds everything up to date; a library balise renamed by double-click shows the ID below
  itself (one undo step).
- `tests/e2e/toolbar-railway.spec.ts`: the toolbar's Railway dropdown has every Railway menu command in its order (Object
  State groups as titles), Snap to track toggled from the dropdown / icon / menu stays in step, Route table icon opens
  its dialog; the Pan pointer pans with a left drag, survives Space, Esc and Select end it; at 1100 and 900 px the
  toolbar does not overflow (View group in view, Railway shortcuts folded into the dropdown).
- `tests/e2e/scenario-motion.spec.ts`: the scenario view's Animate on a SUBSET-026 template (Entry into Full
  Supervision): the step's UML messages play one by one (`g.rd-uml-msg-pending` / `-active`) and run on the drawing
  (`g.rd-scn-msg-overlay[data-message]`: Interlocking -> RBC1, RBC1 -> TR1), the next step glides
  (`data-step-moving`, `data-moved-cells`), Animate off shows the step at once and is remembered.
- `tests/e2e/embed-package.spec.ts` (own `node:http` server on a free port): the BUILT package
  (`dist-embed/railway-drawer-embed`, `npm run build:embed`; skipped locally when missing, required in CI where the e2e
  job runs `npm run build:embed`) served below `/plugin/reqman/drawio/` with ALM OS's content types, `ACAO: *` and
  its editor CSP without `'unsafe-eval'` (plus a report-uri), framed by `/plugin/reqman/view/index.html` (same server).
  Like almos behind Cloudflare Access, every fetch/XHR (`Sec-Fetch-Dest: empty`) gets a 302 to a login page: the
  ERTMS, ERTMS/ETCS extra, Polish signalling and Track layout palettes load, a draw.io stencil shape loads its set as
  a chunk, then the xmlpng flow; no fetch/XHR, no CSP console message or report, no failed or redirected request, no
  request outside `/plugin/reqman/`. Second test: the package in a window (`window.open`, CSP `sandbox …`), Save and
  close + export closes it.
