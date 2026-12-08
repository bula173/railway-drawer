# Railway Script

- Language: YAML or JSON, `railwayScript: 1`, km based (nominal = increasing km = left to right); lists `tracks` (with
  `startKm/endKm`, aliases `kmStart/kmEnd`, metres `start/end/StartPos/EndPos`, `lane`, `kind`, `bufferStops`, nested lists),
  `points` (`at`, `to`, `hand`), `signals`, `baliseGroups` (`balises`: count or list; `etcs`: the ETCS data object = `rdEtcs`, [etcs-data.md](etcs-data.md)), `balises`, `axleCounters`, `sections`
  (`from`/`to` km or detection point IDs), `levelCrossings`, `bufferStops`, `leus`, `rbcs`, `trains`, `borders` (kind `border`: ETCS level / NTC / RBC borders and announcements,
  `type`, `fromLevel`/`toLevel`, `ntc`, `fromRbc`/`toRbc`; board symbol `borderBoardSymbol` in `src/railway/schematic.ts`; data by
  km: `src/railway/borders.ts` `bordersOnTrack` / `trackLevelAt`), `routes` (`from`, `to`,
  `via`, `overlap`); catalogue field names are keys, `x`/`y` override positions; unknown keys = warnings (kept).
  `language.ts` (lists, aliases, EXTRA_ATTRS `rdTrackKind/rdLane/rdPointsType/rdDivergingTrack`, train `rdTrackId/rdKm/rdDirection`).
  Runtime states: optional `state` / `aspect` keys (`STATE_KEYS` -> rdState/rdAspect, enums from `STATE_SCHEME` per kind,
  `stateValuesFor`), points `position` = catalogue field; the script is the source (missing = default): `apply.ts`
  `stateChangeFor` -> `applyObjectStates` (look) in the same edit only where the effective state differs; `sync.ts`
  writes/unsets the keys on canvas state changes; `generate.ts` writes non-default states.
- Schema: `schema.ts` builds the draft-07 JSON Schema; `public/schemas/railway-script-1.schema.json` must equal it (test;
  `UPDATE_RS_SCHEMA=1 npx vitest run src/railway-script/__tests__/schema-storage.test.ts` rewrites it). `validate.ts` is a
  small validator interpreting that schema (agreement with ajv is tested: devDependency `ajv` 8.20.0 pinned, test-only,
  strict mode with `allowUnionTypes` + the `x-expected` annotation keyword); `model.ts` = semantic checks.
- Drawing rules in `layout.ts` / `build.ts` (checked by the drawing quality rounds, [drawing-quality.md](drawing-quality.md)):
  the top lane sits at `origin.y` (loops above stay on the page); with an RBC and no x/y every track moves down by
  `RBC_BAND` and the RBC is parked above; a train is the `TRAIN_SYMBOL` (blue body + nose) on its track line with
  the nose at its km and its ID above the body (`TRAIN_LABEL_STYLE`: the group label inside was painted over by the body); a border
  board at the km of a signal stands on the other side of the track (label follows); reverse balise groups list members from the higher km; members are `BALISE_PITCH_KM` (2 m: whole metres either side of the group km) apart in
  the data; a group drawn too close to an axle counter / joint is shifted clear in the drawing only (km unchanged; rule
  checks use km on one track); detection points closer than 16 drawing units are spread apart in the drawing (a signal at
  the same km moves with its detection point, section ends follow; km unchanged); main signals stand off balise group frames; points legs on short diverging tracks are
  capped (warning "...its points legs are steep; use a larger page.scale..."); after import `placeLabels`
  (`src/railway/label-placement.ts`) moves labels to the least-overlapping candidate place, then the trains' IDs
  (`placeLabels(model, trains)`: above the body, beside it, higher, below). A train with `length` is drawn to it at
  `page.scale` (`scaleTrains`, `TRAIN_MIN_W` 16 .. `TRAIN_MAX_W` 240 units, parts stretched, front kept at the km); its
  label arrow and the symbol (nose mirrored, `orientTrain`) follow `direction` (an existing generated "TR1 ▶" label flips on apply). Trains: `coupledTo` ->
  `rdCoupledTo` (one consist: check_layout does not count the pair as symbol-overlap; the partner id is checked,
  an unknown or own id is a warning; generate writes it back). A consist gets one label on the lead
  (`refreshConsistLabels`: "TR1+TR2 ▶", coupled vehicles' labels hidden in `rdConsistLabel`, restored on split).
- Text -> drawing: `parse.ts` (npm `yaml` 2.9.1, eemeli/yaml, ISC; positions -> `line:col`), `layout.ts` (x from km with
  `page.scale`, y from lanes; auto lanes from points hand (toe rule, `legSide`); legs to the diverging track's nearer end), `build.ts` (cells with
  `src/railway/schematic.ts` = `ModelBuilder`/`Symbols`/fallback styles moved out of the railML import and shared; routes via
  `findRoutePaths`); generated top cells carry `rdScript="<kind>:<id>"` + `rdScriptShape`. `apply.ts` reconciles into the tab
  in ONE undoable edit (inside `withSnapSuspended`, snap.ts): remove gone, add new (generated order), replace on another
  `rdScriptShape` or adoption (unmarked object with the same kind+ID), else geometry + owned data (label/style/user attrs
  kept); unchanged text = no edit.
- Drawing -> text: `session.ts` (one `ScriptSession` per tab with a script; created by `install-railway-script.ts` for tabs
  whose store has text, so it works without the panel) listens to model CHANGE: ignored while applying; RootChange (load)
  = take drawing as synced; undo/redo of an apply edit (UndoableEdit remembered from the model UNDO event) = text before/after
  it; otherwise debounced `sync.ts`: diff against the snapshot of matched cells (moves -> `at`/`track` or `x`/`y`, tracks ->
  `lane`/`y`/`x`, Data edits -> keys, deletes (+ routes of a deleted signal), new palette objects on script tracks and Route
  tool routes -> appended; renamed objects (ID editor, Renumber Objects: rename-id.ts moves the cell's `rdScript` key to
  the new ID, the snapshot keeps matching that cell even in swaps) -> `id`, and sections' `from`/`to` naming a renamed
  detection point; [numbering.md](numbering.md)). `editText` splices changed scalars into the original text (byte-exact elsewhere), structural edits
  re-print via the yaml Document (comments kept); JSON stays JSON. Only while the text is in sync (= last applied/synced text);
  else `conflict` (banner: Apply script / Use drawing).
- Storage: `tab.document.railwayScript` (a project section, `railway-script/project-section.ts`; `RailwayScriptStore`, `script-store.ts`, main chunk) -> main page `<diagram
  rdRailwayScript>` (draw.io keeps it; `\n` as `&#xa;`, tabs -> 2 spaces), share links (`pageAttributes`), cache
  `tabs[].railwayScript`, remote dirty tracking subscribes to it.
- UI (`script-ui.ts` + `railway-script.css`, lazy chunk with yaml): editor (textarea + `pre` highlight backdrop with `mark`s +
  line-number gutter), problems list (`[data-testid=railway-script-problems] li[data-severity]`, click selects the range),
  Apply (Ctrl/Cmd+Enter), Auto-apply (localStorage `rd.railwayScript.autoApply`, default on, 500 ms, only without errors),
  Examples (`templates.ts`), From drawing (`generate.ts`). File > Import > Railway Script… (`importRailwayScript`, new tab) /
  Export Railway Script… (`exportRailwayScript`, dialog `railway-script-export-dialog`, `.rdl.yaml`/`.rdl.json`) -> window
  event `railway-script-request`. `LeftPanelTabs.onTabSwitch` creates the panel on first show.
- Tests: `src/railway-script/__tests__/` (language/positions/aliases/templates, apply/sync/undo/conflict/generate round
  trips, schema vs file vs ajv, storage), `tests/e2e/railway-script.spec.ts`.
