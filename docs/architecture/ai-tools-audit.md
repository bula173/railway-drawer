# AI / MCP tool audit

What an MCP client (Claude Code via `/mcp`, Claude Desktop, a claude.ai connector, the local
`tools/mcp-local` server) or the in-app chat can do with Railway Drawer, feature by feature, and
what this branch (`feature/mcp-tools`) added. Tool definitions: `src/ai/tool-defs.ts`; executors:
`src/ai/tools.ts` and the `*-tools.ts` modules next to it; the remote and local MCP servers list
exactly `AI_TOOLS` (`src/ai/mcp/mcp-server.ts`), so every tool below is available in all three
places unless the "headless" column says otherwise.

## Design principle: semantic railway data in, geometry out

A language model knows what a station *is* (tracks, points, signals, sections, routes, balise
groups, km chainages); it is bad at pixel geometry. The tool surface is therefore layered:

1. **Templates** (`list_templates` → `describe_template` → `insert_template`): complete ERTMS/ETCS
   layouts to start from.
2. **Railway Script** (`apply_railway_script`, the front door for railway layouts): the caller sends
   semantic data (YAML text, a JSON object, or a *patch*: upsert by id + delete list); the app does
   the layout with the ERTMS library symbols in their standard sizes
   (`src/railway/symbol-sizes.json`). km values are kilometres (`1.250` or `"1+250"`). Missing
   optional data gets defaults and comes back as warnings, never as a failure. `get_drawing` /
   `get_railway_script` return the same semantic model (ids by kind, YAML or JSON) for a round
   trip; `describe_railway_script` gives the compact grammar and worked examples;
   `validate_railway_script` checks without drawing.
3. **Library shapes** (`list_libraries` → `list_library_shapes` / `search_shapes` → `add_shapes`,
   `connect_cells`, `update_cells`, `arrange_cells`): the palette's ready-made elements for what the
   script does not express (platforms, km posts, boards, block diagrams, legends, title blocks),
   placed by x/y or relative to another cell, in the standard symbol size; `place_on_track` places
   trackside library shapes (platforms, km posts, boards) by km instead of coordinates.
4. **Raw draw.io styles** only when no library shape fits.

The server instructions / system prompt (`src/ai/system-prompt.ts`) state this order:
"templates → Railway Script → library shapes; never draw raw geometry when a library shape exists".

## Feature × tool matrix

Legend: ✔ covered before this branch · **new** added in this branch · ◐ partly · ✘ not exposed.

| App feature | Before | Now (this branch) | Notes |
|---|---|---|---|
| Palette libraries (ERTMS, ERTMS/ETCS extra, Polish signalling (PKP PLK), Track layout, General/Misc/Advanced/Basic/Arrows/Flowchart, user libraries) | ◐ `search_shapes` over ERTMS + 7 draw.io palettes + user libraries; the three railway libraries were missing | **new** `list_libraries` (groups with counts, incl. the 500+ draw.io "More shapes" libraries such as UML, BPMN, network), `list_library_shapes {library, query?}`; `search_shapes` searches every app library (optional `library` filter) and returns library, shape id, size, railway kind and ports | Library ids are stable (`ertms`, `etcs-extra`, `rail-pl`, `track-layout`, `general`…, `drawio:<id>`). |
| Placing shapes | ◐ `add_shapes` by x/y with palette size | **new** `add_shapes` accepts `shape` = library shape id / title / search words / style, `place: {rightOf\|leftOf\|below\|above: cell, gap}` or x/y, railway symbols in the standard size, railway data + free ids like the palette drop | One undo step; returns created cell ids and object ids. |
| Connectors | ◐ `add_shapes.edges` | **new** `connect_cells` (presets: connector, orthogonal, straight, curved, dashed, arrow, track, uml-* message/dependency/inheritance/association; ports by side or x/y fraction) | `add_shapes.edges` kept. |
| Labels, positions, sizes, style keys, railway data of existing cells | ✘ (only via script for railway objects) | **new** `update_cells` (label, x/y, dx/dy, width/height, style key merge/removal, rd attributes) | One undo step for the whole batch. |
| Groups, align, distribute, layout | ✘ | **new** `arrange_cells {action: group\|ungroup\|align\|distribute\|row\|column\|grid\|front\|back}` | One undo step. |
| Templates | ✔ `list_templates`, `describe_template`, `insert_template` | – | Saving the drawing as a user template: ✘ (UI only). |
| Railway Script (YAML/JSON, two-way sync) | ◐ `get_drawing` (script text), `apply_railway_script` (complete text only), `export_drawing` script formats | **new** `apply_railway_script` also takes `data` (JSON object) or `patch` (`upsert` by id, nested track lists merged, `delete` ids), `dryRun`; result = counts, ids by kind, warnings, check summary. **new** `get_railway_script {format: yaml\|json}` (text or JSON object, sync state, diagnostics), `validate_railway_script` (errors with line:col, nothing drawn), `describe_railway_script` (grammar, units, defaults, 2 worked examples) | Platforms, km posts, boards, bridges, tunnels (not script kinds): **new** `place_on_track` places Track layout library shapes at a km / km span of a drawn track (upsert by id); read back by `get_drawing` as `trackside`. |
| Railway objects at semantic level (move a signal to km X, change aspects, add points) | ◐ full script rewrite | **new** script `patch` | `set_states` for runtime states (unchanged). |
| Scenarios (steps with drawing snapshot + PlantUML + Markdown) | ✔ 10 scenario tools; step UML/text writable | ◐→✔ `list_scenarios {includeContent: true}` returns the steps' UML and Markdown | |
| PlantUML / UML panel | ✘ (only scenario step UML) | **new** `create_uml_diagram {plantuml, kind?, page?, x?, y?}` (local renderer → editable native shapes in a group, source kept in the group's `rdPlantUml` style key, re-editable in the PlantUML panel), `get_uml_source`, `update_uml_diagram` | Kinds rendered locally: sequence, class, state, activity, component. No PlantUML server involved. |
| Pages (draw.io `<diagram>` pages of a tab) | ✘ | **new** `pages {action: list\|add\|rename\|select\|delete}` (delete with `dryRun`) | Page operations are not undoable in the app either (showing a page clears the undo history, as in a load). Not in headless mode. The Railway Script belongs to page 1: `apply_railway_script` refuses while another page is shown. |
| Tabs (projects) | ◐ `insert_template` newTab opens a tab | – | Opening/closing/switching tabs: ✘ (UI). |
| Layers | ✘ | ✘ | Cells land on the default layer. |
| Styles / themes | ◐ style strings in `add_shapes` | **new** `update_cells.style` | |
| railML 3.2 | ◐ export (`export_drawing railml`) | – | Import: ✘ (UI, File > Import railML). |
| Interlocking | ✔ `routes`, `get_interlocking_table`, `get_route_conflicts` | – | |
| ETCS balise data | ✔ `get_balise_data`, `set_balise_packets`, `recompute_balise_data` | – | |
| Train run | ✔ `simulate_train_run` (+ scenario) | – | |
| Print sheets | ✔ `set_title_block`, `export_sheets` | – | |
| Exports | ✔ `export_drawing` png/svg/drawio/railML/script | – | PDF of a scenario: `export_scenario`. |
| Checks | ✔ `check_drawing` | (also summarised in `apply_railway_script` results) | |
| Undo | ✔ `undo` (every mutating call = one step) | – | |
| Share links, GitLab/SharePoint, shape designer, reports (xlsx) | ✘ | ✘ | UI features with user consent flows; out of scope. |

## Tool count

31 tools before, 44 after (13 new: list_libraries, list_library_shapes, connect_cells, update_cells, arrange_cells, place_on_track, get_railway_script, validate_railway_script, describe_railway_script, create_uml_diagram, get_uml_source, update_uml_diagram, pages). Similar operations are merged: page operations in `pages`, group /
align / distribute / simple layouts in `arrange_cells`; `search_shapes` stays the one search.

## Conventions every new tool follows

- JSON Schema in `tool-defs.ts` with required fields first, units, and a minimal example in the
  description (that is what an MCP client reads); inputs validated by `schema-check.ts`.
- At most one undo step per call (`executeAiTool` reports the edits, so the chat can undo a turn).
- Results are concise: created ids, warnings, counts; never whole XML unless asked for (exports).
- Destructive operations offer `dryRun` (`apply_railway_script`, `pages delete`).
- Executors are in the lazy AI chunk (`src/ai/*`); the MCP servers import only the definitions.

## Remaining gaps (candidates)

- Platforms, km posts and speed boards as first-class Railway Script kinds (today: `place_on_track`
  items; they keep their position when the script later moves a track: place them again).
- Layers, railML import, tab management and "save as template" tools.
- A PlantUML server image shape (draw.io's `plantUml` image cell) for diagram types the local
  renderer does not draw (use case, deployment, timing…).
