# Templates

- Built-in **ERTMS templates**: `splitErtmsLibrary` (`ertms-templates.ts`) classifies `public/libraries/ertms.xml`
  by content: more than `TEMPLATE_CELL_THRESHOLD` (80) drawable cells (`mxCell` vertex/edge, nested included)
  = template (scenarios have 102..265, the simple elements 1..44). 37 entries -> 18 elements / 19 templates
  (tested against the real file). Display names from the labels (`templateDisplayName`: first matching ERTMS topic in
  `TOPICS`, e.g. "Level transition L0 → L1", "Section timer (L1)" + the ETCS level label; repeats numbered "… 2"),
  `originalName` "ERTMS scenario <n>" (library order) in the tooltip and search; subtitle = the 3 rarest
  labels across scenarios (phrases before ids); every label is a search tag. Ids `ertms-tpl-<library index>`.
  `ertmsPaletteSource` (Shapes and ERTMS tabs) filters to the elements, entry ids keep the library index
  (`ertms-<index>-<slug>`); `loadErtmsTemplates` shares the one download. `drawio-compat.test.ts` parses the
  whole library (all 37 entries) as the draw.io compatibility guard.
- App library vs the user's export: scenarios 14, 15 and 18 of `ERTMSDrawioTemplate/ERTMS.xml` ("On-sight
  acknowledgement area (L2)", "On-sight movement authority (L1)", "PCA window and berth (L2)") were removed on the
  user's request; `REMOVED_ERTMS_SCENARIOS` keeps the original numbers in `originalName` (scenario 16 stays
  "ERTMS scenario 16"). Template ids `ertms-tpl-<library index>` follow the app file.
- Signal labels in the app library are `S<n>` (the user's `KBS<n>` labels were renamed in the app copy only); drawings
  opened from files keep whatever labels they have (no migration of user files).
- **The app library is generated**: `python3 -I scripts/ertms-library/build_app_library.py ../ERTMSDrawioTemplate/ERTMS.xml
  public/libraries/ertms.xml` (deterministic; untouched entries keep their bytes; see the script's docstring for every
  rule). Never hand-edit `public/libraries/ertms.xml`; change the script and rebuild. It removes scenarios 14/15/18,
  renames KBS -> S, and stores railway data as draw.io `<object>`/`<UserObject>` attributes (railML needs):
  palette elements = the title presets (`kindForLibraryTitle`, no ID: generated on insert); templates: signals
  (group with heads 229/231: type main / shunting for `SS<n>`, direction nominal when the mast is left of the lamps,
  aspects = lamps, ID from the label), balises (12x12 triangles within 40 of a track; direction west = reverse;
  group/position from a `BG<n>` label within 40, which becomes the `baliseGroup` with NID_BG n and count; a balise
  without a BG label becomes its own group (count 1, next free BG<n>, NID_BG n, `infill` for `*_infill`) on its function
  label within 25 (LTA/LTO/S2_BG/S4_infill in the two "Level transition L1 → L2" templates; not grouped by distance:
  LTA and S4_infill are 26 px apart but different groups); no NID_C (diagram default)), trains,
  tracks (all `vsdxID=17` stroke >= 4 horizontal edges on one y merged into one `track` T<n> edge; extra grey edges
  removed; coloured MA/route highlight edges stay decoration on top), points (diagonal track edges, hand from the leg read from the toe
  (`hand_from_geometry`): falling to the right = right, rising = left; short legs extended onto the track) and TVD sections: `trackSection` TC<n> edges with the track's style on
  top of the track (below the highlights), split at the TC joint markers on it (fallback: points legs, then
  signals, else one section), `rdTrackId`, `rdSectionType=tc`. TC joint markers on a track (centre within 8 of the line)
  = `insulatedJoint` J<n> with `rdTrackId` + `rdSections` (sections starting/ending within 15: railML
  `hasDemarcatingTraindetector`); markers off the tracks, labels, arrows, highlights: no kind.
  Symbol sizes (after that analysis): signals re-laid out in the standard signal box and re-placed beside their nearest
  track at the snap gap (centre along the track and side kept), trains 20 high, TC joint marker groups 10x12
  ([symbol-sizes.md](symbol-sizes.md)); `template-semantics.test.ts` pins objects, routes, interlocking and rule
  checks of every template to the snapshot taken before (`fixtures/template-semantics.json`).
  Data for the live checks (last step, script docstring step 6): **an inserted template shows no problem badge**
  (no error, no warning, no note on a cell; `rule-checks.test.ts` "no problem badge" checks all of them). The L0 | L1
  divider of both "Level transition L0 → L1" templates is an ETCS level `border` LT1 (0 → 1), so S2_Exit in the L0
  area needs no balise group; main signals without a balise group in rear got one (balise in rear of the mast plus a
  small `BG<n>` label, numbered after the drawn groups); tracks have km 0.000 .. length, and signals, balises, groups
  and joints `rdKm` + `rdTrackId` from a piecewise x → km mapping (about 3 m per px, stretched so every BG is 0..45 m
  in rear of its signal and main signals of a direction are >= 210 m apart); points legs have `rdLength`. Routes are
  not part of the templates; for a route drawn later to the last main signal of a direction, the track beyond it
  (its overlap) is lengthened where it was drawn shorter than 60 m at the km mapping, to 70 m (6 templates, rule
  overlap-length >= 50 m: before 25.6..40.5 m, now 61..70 m; `rule-checks.test.ts` draws every route on every
  built-in template and expects no overlap-length problem).
  Sections drawn ON the track = topology.ts "sections on tracks" (names the pieces, not separate links), so routes,
  snap and the railML export (tracks + `tvdSection`s) work; recolouring a section = its own edge's strokeColor.
  The library stores no `rdState`/`rdAspect` (state feature: defaults free/stop/normal). `insertTemplate` renumbers
  taken IDs keeping the prefix (`renumberInsertedObjects`, `src/railway/insert-ids.ts`; references follow) and
  suspends snap to track. Tests: `src/railway/__tests__/ertms-library-data.test.ts` (typed symbols, sections cover
  every track end to end, unique IDs, double insert, routes found, railML export of every template: structure
  checks clean, no unplaced object, `tvdSection` count = sections, re-import keeps kinds/IDs).
- **"ETCS – SUBSET-026 rozdz. 5" templates** (second built-in group): the 30 SUBSET-026 chapter 5 procedures
  (Start of Mission L2 valid / invalid, L1, L0, End of Mission, shunting, override, SR, trip, level transitions,
  RBC handover, emergency stops, joining / splitting, SL / PS / NL, isolation, LS, track ahead free, ...), each a
  drawing with its scenario (3..6 steps: states, ETCS overlay, UML, text). Names lead with the SUBSET-026
  section only where it is certain (5.4, 5.5, 5.6, 5.10, 5.15; `scripts/subset026-templates/names.ts`).
  Files: `public/templates/subset-026/<nn>-<slug>.drawio` (whole project: first page + scenario step pages,
  pages compressed as draw.io writes them) and `index.json` (`{version, group, templates: [{id s026-<nn>, key,
  name, description, file, width, height, steps, model}]}`, `model` = the first page, compressed, for the tile
  and "Insert into diagram"); 2.8 MB in all (12 MB uncompressed). Not in the main chunk (the panel itself, `templates-panel.ts`, is a lazy chunk built when the tab is first shown):
  `loadBuiltInTemplates` (`built-in-templates.ts`) fetches the ERTMS library and `index.json` when the
  Templates tab or the AI template tools need them (a failing SUBSET-026 index leaves the ERTMS group);
  `DiagramTemplate.loadProject` fetches the `.drawio` on "Open as new diagram" (`openTemplateInNewTab`, same lazy
  module: opened
  like File > Open, so the Scenarios panel has the steps). Insert adds the first page only (no scenario).
  **Generated**: `scripts/subset026-templates/procedures.mjs` holds the procedures (Railway Script layout +
  the AI tool calls, from the S026 MCP round 3); `build.s026.ts` replays them in the running app
  (`E2E_PORT=3700 npx playwright test -c scripts/subset026-templates/playwright.s026.config.ts`,
  `S026_ONLY=01,05` for some) and sets Q_LINK = 0 on the last balise group of a line (nothing to link to,
  rule etcs-linking-missing). Like the ERTMS templates they open without a problem badge, and with routes
  drawn between all signals without an overlap-length problem (`rule-checks.test.ts`).
- **User templates**: `TemplateStore` (`template-store.ts`), localStorage `railway-drawer-templates`,
  `{ version: 1, templates: [{ id, name, description?, xml, width, height, created, updated }] }`; `xml` is a
  native draw.io `<mxGraphModel>`. Bare arrays read as v1; a newer version makes the store read-only (writes
  throw, data untouched); a failed write (quota) rolls back and throws `TemplateStorageError` -> notification.
  Export/import as a draw.io library (`<mxlibrary>`, uncompressed `{xml,w,h,aspect,title,description}`; opens in
  draw.io's sidebar); import uses the engine's `parseMxLibrary` (compressed entries, image entries -> image cell).
- **Save as Template…**: File menu and canvas context menu (`data-action="saveAsTemplate"` -> `window`
  event `save-template-request` -> `boot/panels.ts`), and the tab's "Save…" button. `extractTemplate`
  (`template-extract.ts`): selected cells minus those with a selected ancestor (descendants come along) + unselected
  edges whose both terminals are inside; a selected edge to an outside cell is kept dangling; absolute
  coordinates, moved to (0,0), `rdLayerId` dropped, styles verbatim. Nothing selected = whole diagram (all
  layers flattened; a context-menu click on the empty canvas clears the selection, so it saves everything).
  Name dialog `promptTemplateDetails` (`template-dialogs.ts`, name required, Enter/Escape; a window capture
  keydown listener keeps keys away from the shortcut dispatcher while it is open).
- Panel (`templates-panel.ts`): search, "My templates" (Save…/Import…/Export…, empty-state hint, ✎/× on tiles)
  above one section per built-in `group` ("ERTMS templates" = `data-section="builtin"`, then "ETCS – SUBSET-026
  rozdz. 5" = `builtin-1`); tiles 200x120 thumbnails from the shared palette renderer (lazy, IntersectionObserver),
  one-line subtitle, hover = 480x300 preview (`.rd-tpl-preview`).
  Click -> popover: Insert into diagram (`insertTemplate` = `insertEntry` at the view centre, one undoable edit),
  Open as new diagram (`openTemplateAsNewDiagram`: `tabManager.createTab(name)` + `tab.document.load`,
  the tab is closed again if the load fails), Rename…/Delete… (user). Drag (`application/x-rd-template`) onto
  `#graph-container` inserts at the drop point.
- The left tab bar wraps (no cut labels at ~230px); tests in `src/ui/templates/__tests__/`.
