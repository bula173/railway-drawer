# AI assistant (in-app chat + MCP)

Describe what the drawing should show and have it drawn in the active diagram tab — either in the
app's own **AI** panel with your own API key (Anthropic, OpenAI, Google Gemini, Mistral, Azure OpenAI,
OpenRouter, Groq, DeepSeek, xAI or any OpenAI-compatible server such as Ollama / LM Studio / vLLM), or
from an MCP client (Claude Desktop, Claude Code) paired with your open browser tab.

The **AI** tab: the chat on top, below it two collapsible groups (open state remembered in this
browser, localStorage `rd.ai.groups`):

1. **Connect via MCP to local app** — only the setup script generator (OS / client / Remote or Local,
   script, Copy, Download, Test connection) with the minimal pairing controls (Create pairing code,
   status with expiry, New code, Disconnect; in Local mode Connect local server / Disconnect). There is
   no manual setup UI (no raw token, URL, command or JSON fields): the script is the one way in.
2. **Connect AI API** — provider, API key (stored only in this browser), model (free text with
   suggestions), base URL / Azure endpoint + deployment + api-version where needed, **Test key**,
   **Confirm each change**, and **Advanced** (Anthropic effort, max output tokens).

```
                         ┌──────────────────────────── browser tab (railwaydrawer.mksystemdesign.org) ───────────────────────────┐
 you ── prompt ──► AI panel (src/ai/ai-panel.ts, lazy chunk)                                                                     │
                   │  ChatSession (chat-loop.ts) ── HTTPS, your key ──► provider API (adapter in chat/providers/*, stream)      │
                   │        ▲ tool_use / tool_result                                                                             │
                   │        ▼                                                                                                    │
                   │  runTool (confirm mode, turn undo) ──► executeAiTool (tools.ts) ──► ACTIVE TAB: graph, undo, Railway Script │
                   │        ▲                                                                                                    │
                   │  BridgeClient (bridge/client.ts) ◄── WebSocket ───────────────────┐                                        │
                   └───────────────────────────────────────────────────────────────────────┼────────────────────────────────────────┘
                                                                                        │ wss://<site>/api/ai-bridge/<session>/ws (same origin)
 Claude Desktop / Code / claude.ai ── MCP Streamable HTTP ──► Worker /mcp (worker/index.ts, src/ai/mcp/http.ts)
                                       pairing token            │  validate input (JSON Schema) ─► RPC relayCall()
                                                                ▼
                                                   Durable Object AiBridge (worker/ai-bridge.ts) ── BridgeRelay (src/ai/bridge/relay.ts)

 Claude Desktop / Code ── stdio ──► tools/mcp-local (Node) ── ws://127.0.0.1:7391/bridge ◄── BridgeClient (same page)
                                     └─ no browser connected + RAILWAY_DRAWER_FILE: edits a .drawio file headless (jsdom)
```

One tool core (`src/ai/tools.ts`, definitions in `src/ai/tool-defs.ts`) serves all three paths: the
chat runs it in the page, MCP calls are relayed to the page and run there, the local server's
headless mode runs it in Node.

## Tools

Every tool: JSON Schema (`additionalProperties: false`), input validated before it runs
(`schema-check.ts`; MCP inputs are validated in the Worker / local server too), at most **one undo
step** per call, compact JSON result + a one-line summary for the visible log.

| Tool | What it does |
|---|---|
| `get_drawing` | The tab's Railway Script (stored, or generated from the drawing), railway object counts, other cells (id, label, shape, bounds). |
| `apply_railway_script` | Replaces the tab's Railway Script and redraws what it owns (one undo step). Errors come back with `line:col`; nothing changes then. |
| `add_shapes` | Generic draw.io shapes (catalogue name, title, or style string) + connectors, placed at x/y. ERTMS symbols get their railway kind and ID. |
| `search_shapes` | Searches the draw.io palettes, the ERTMS library and user libraries. |
| `delete_cells` | By cell id or railway object id, or everything. |
| `set_states` | `state` / `aspect` / `position` per object (docs/STATES.md), reset, reset all; trains move with `{id: "TR1", at: <front km>, follow: true}` — the one way to move a train (route / overlap states are kept; also in scenario steps). `follow` drives the infrastructure (sections under the train occupied, left ones freed, passed signals to stop, set routes in use and released when their sections are free, points run over put in reverse; result `follow`); `track` moves the front onto another track over the joining points (siding / branch); `direction` (nominal / reverse) turns a train round where it stands (change of cab: front = old rear end, arrow and symbol flip, occupancy kept); `coupledTo` couples two trains into one consist (joining; `""` splits; one label "TR1+TR2 ▶"); moving any vehicle of a consist moves all of it (`movedWithConsist`). check_drawing warns `train-section-state` when a train stands on a free section once section states are in use. |
| `routes` | list / find / add / set / occupy / release on the drawn topology. |
| `list_templates` | ERTMS + user templates ranked for `query` (English or Polish words; PL stems → EN terms, e.g. "wjazd" → entry/entrance/route, "przejście poziomu" → level transition). Per template: id, display + original name, summary (topic, ETCS level, counts of tracks/signals/sections/points/balise groups, signal ids), size, score. No match → all names. |
| `describe_template` | One template as a Railway Script generated from its drawing (ids, kinds, tracks, km) + ids by kind + its other labels, to plan edits. |
| `insert_template` | `mode: newTab` (default where tabs exist: opens it as a new, now active, tab; ids unchanged) or `intoTab` (one undo step, at `at` or the view centre; taken ids renumbered, returned as `renamed` template id → new id). Returns the object ids by kind. |
| `check_drawing` | The railway data checks (Checks panel), incl. the configurable rule checks of the diagram (Railway > Rule Settings…). |
| `check_layout` | Visual check of the shown page (what `check_drawing` cannot see): symbol-overlap, label-overlap, label-on-track, off-page, not-on-track, non-standard-size, edge-through-symbol, too-close (`src/railway/layout-lint.ts`; label boxes estimated from the text and label position). `skip`, `minSpacing`, `maxIssues`. `apply_railway_script` also returns a short `layout` summary. Read-only. |
| `show_etcs_state` | ETCS on-board view of a train, drawn in a strip below the layout (layer `rd-etcs-overlay`, stable cell ids so scenario steps diff cleanly): confidence interval from the LRBG (Q_LOCACC + odometry % of the distance; after a change of cab the LRBG is the balise group ahead of the new front), min / max safe front, MA arrow to the EoA, EoA / SvL markers, DMI box (mode, level, V / V perm, message), speed-distance chart (MRSP, permitted, SBI, EBI, EBD; simplified, not certified). `routes` omitted = no MA, `eoa: "next"` = MA to the next signal ahead without a route; SvL = EoA + `overlapM` (default the rule settings' minimum overlap, else 50 m); the chart has a km axis and the MA label never goes beyond the SvL. Chapter 5 extras: Railway Script `borders` (level / RBC / NTC) drawn on the strip and the level at the front, `modeProfile` (OS / SH / LS with acknowledgement window, RV reversing area from P138 / P139), `levelTransition` (acknowledgement window L_ACKLEVELTR of a level border), `srDistanceM`, `markers` (trip / override / stop / info), `trains` (other trains with their mode: SL / NL / PS / joining), `radio` (session per RBC: open / establishing / closed restyles the train's radio links). `confidence: false` for an unknown position; `clear: true` removes it. The chart and V perm respect the mode ceilings (SR / SH / OS / LS defaults or `nationalValues`, RV V_REVERSE) and report `overspeed`; the LRBG of a train on a siding is the group read on the main track; colliding overlay texts are staggered automatically. |
| `get_skill` | A guided workflow (skill) as Markdown with the caller's arguments, or a reference text (`resource`); without arguments the list. Same content as the MCP prompts / resources (see "Skills" below). Read-only. |
| `renumber_objects` | Automatic numbering (Railway > Renumber Objects…): conventions per kind (templates `S{n}`, `{side}{n}`, `W{n}`, `TC{n}`, ..., start, step, prefix/suffix, station prefix, PKP direction parity), order by km or x; references follow; one undo step; `dryRun` returns the plan. |
| `get_interlocking_table` | The interlocking table of the drawn routes (points + facing/trailing, sections, overlap, flank protection, conflicting routes with codes, entry signal aspect); `lang: pl` = PKP-style Polish text. |
| `get_route_conflicts` | Conflicting route pairs with reason codes (S/O/P/F/D) and details, plus the conflict matrix. |
| `get_balise_data` | ETCS data of the balise groups: all groups (NID_C / NID_BG / balises / orientation / packet numbers) or one group (header, packets with physical values, telegram bits, problems). |
| `set_balise_packets` | Stores packets (+ header values) on a group, `mode` replace / append; validated against the packet schema (ranges, required, N_ITER), refused with the errors; missing variables with a default take it; iterations: the first entry flat in `vars`, further ones in the array (an all-in-array form is accepted, `notes`); one undo step. |
| `recompute_balise_data` | D_LINK / L_ENDSECTION + V_MAIN (lowest line speed of the MA, never 0) / gradient / SSP from the drawing for one or all groups; hand-set values kept and reported as mismatches; `apply: true` stores (one undo step). `create: [5, 12, 21, 27]` adds those packets to groups that lack them (fresh groups); a packet the drawing cannot fill (e.g. linking of the last group) is reported in `notCreated`. |
| `export_drawing` | png (returned as an image so the model can look at the drawing), svg, drawio, railML 3.2, Railway Script YAML/JSON; optional download. png / svg leave out the route overlay layer unless `showRoutes: true`. Text formats return the whole file up to 600 000 characters; a longer one comes in parts (`truncated`, `nextOffset`: call again with `offset` and join; `contentHash` identical in every part). |
| `undo` | Undo n steps of the tab. |
| `list_scenarios` | The tab's scenarios (Scenarios panel): ids, names, descriptions, steps (number, id, name, has UML / text). |
| `create_scenario`, `update_scenario` | Create; rename / describe / `delete: true`. |
| `add_scenario_step` | `{scenario, name, description?, uml?, text?, states?: [{id, state\|aspect\|position}], routes?: [{id, action: set\|occupy\|release}], resetStates?, captureDrawing = true, position?}`: reset (optional) → route actions → states on the drawing, then the drawing is captured exactly like the panel's "+ Add step". Returns the changes from the previous step (`TC3: free → occupied`). |
| `update_scenario_step`, `delete_scenario_step`, `reorder_scenario_steps` | Edit name/description/UML/text, or apply states/routes to the current drawing and recapture (`recapture: true` without changes); delete; move `step` to `to` or a full `order`. Steps are addressed by number, id or name; scenarios by id or name. |
| `build_scenario` | `{name, description?, resetStates = true, restoreDrawing = false, steps: [...]}` (≤ 30 steps): creates the scenario and every step in ONE call / undo step. |
| `simulate_train_run` | `{routes: [R1, R2], speedKmh, lengthM, train?, useSpeedLimits?, dwellS?, overlapReleaseS?, setupS?, createScenario?, scenarioName?, uml?}`: simulates a train over consecutive routes and returns the timed events (route set, sections occupied / freed, signals back to stop, arrival, overlap release); `createScenario` also adds a scenario (one step per moment, text + Interlocking/RBC/Train sequence) in ONE undo step. The drawing is not changed. |
| `get_speed_profile` | `{routes: [R1, R2]` or `from`, `to`, `train?: {preset: etcs\|passenger\|freight, vMaxKmh, brakeModel, aBrake, lambda, tBe, ...}`, `curvePoints?}`: static speed profile, gradients, markers (signals, balise groups, points, EoA, SvL) and the key points / warnings of the simplified braking curves (not certified SUBSET-026; docs/architecture/speed-profiles.md). Read-only. |
| `suggest_next_objects` | `{cellId}` (cell or railway id) or `{trackId, km, side?: below\|above}`: the editor's smart suggestions (next signal, route from here, overlap, balise group, marker board, TC joint, train before a balise group, MA curve, position confidence, protecting signal, route via, crossover partner, axle counters, objects at a km of a track); `[{id, label, description, creates}]`. Read-only. |
| `apply_suggestion` | `{suggestionId}`: applies one of them on the current drawing (same placement by topology / km, symbols, rd data, numbering conventions) as one undoable edit. |
| `view_scenario` | Opens the read-only scenario view at a step for the user (not in headless mode). |
| `export_scenario` | `pdf` / `slides` / `html` (+ `orientation`, `showChanges`), saved in the browser without the options dialog (not in headless mode). `returnContent: true` also returns the document to the client in `content` (html / slides as utf-8 text, pdf as base64; over 1.5 M characters: `omitted`). |
| `set_title_block` | Title block fields (project, title, drawing number, designed / checked / approved, date, revision, company, status, `lang` pl/en), the revision table, and with `sheet` the shown page's sheet (A0–A4, orientation, `scale` n of 1:n or 0 = fit, sheet title / number). |
| `export_sheets` | The drawing sheets as one PDF (frame, title block, revisions, legend), saved in the browser; `pages` = 1-based page numbers (default all). |
| `generate_test_spec` | Test cases from scenarios (Given / When / Then per step, requirement IDs set in one undo step); optional file `xlsx` / `csv` / `md` / `pdf` saved in the browser. |
| `list_comments` | Review comments (threads: author, time, Markdown text) and review statuses per object (railway name) or page; `page` shown / all, `threads` open / resolved / all. Read-only. |
| `add_comment` | A comment thread on an object of the shown page (`object` = railway id or cell id, `kind` when ambiguous) or on the page, or a reply (`replyTo` = thread id); `resolve` resolves the thread. One undo step, stored in the .drawio file. |
| `set_review_status` | Review status (`toReview` / `accepted` / `rejected` / `needsChange`, optional `note`) of objects (`objects`) or of the page; the history is kept. One undo step. |
| `export_design_report` | The design report as one PDF saved in the browser: `sections` in the given order (cover, toc, sheets, interlocking, routes, balises, checks, speed, scenarios, testSpec, appendix; default all but speed), `lang` pl / en; returns file name, page count and contents. |
| `get_railway_script` | The tab's Railway Script as YAML text or a JSON object (`format: json`), ids by kind, errors, in sync with the drawing. |
| `validate_railway_script` | `script` / `data` / `patch` checked without drawing: errors and warnings with `line:col`, ids, what an apply would add / remove. |
| `describe_railway_script` | Grammar, keys per list, units (km in kilometres, lengths in metres), defaults, patch syntax, 2 worked examples. |
| `apply_railway_script` (extended) | Also `data` (complete script as a JSON object) or `patch` (`upsert` by id incl. items nested in tracks, `delete` ids; comments kept), `dryRun`; result: ids by kind, warnings, checks summary. Refused while a page other than page 1 is shown. |
| `place_on_track` | Platforms, km posts, speed / gradient boards, bridges, tunnels, labels from the Track layout library at a km (or km span) of a drawn track, above / below; upsert by id, `remove`; listed by `get_drawing` as `trackside`. |
| `list_libraries` | Shapes-tab libraries with counts (ertms, etcs-extra, rail-pl, track-layout, general…, user:*); `includeDrawio` adds the draw.io "More shapes" libraries (`drawio:uml`…). |
| `list_library_shapes` | Shapes of one library (paged, optional words): id, title, size, standard size, railway kind, ports. |
| `search_shapes` (extended) | All app libraries (optional `library`, `includeDrawio`); results carry library, shape id, size, standard size, kind, ports. |
| `add_shapes` (extended) | `shape` = library shape id / title / words / style; `place: {rightOf\|leftOf\|above\|below, gap}`, `place: {park: true}` (control boxes such as the Interlocking / LEU: the row above the layout, right of the RBCs or centred over the line without one; never under the track) or x/y; railway symbols in the symbol size standard with railway data and free ids; validated before the first change. |
| `connect_cells` | Connectors between cells with presets (connector, straight, curved, dashed, line, bidirectional, track, uml-*) and ports (side or `"x,y"`). |
| `update_cells` | Label, x/y, dx/dy, width/height, style keys (merge / remove), data attributes; one undo step. |
| `arrange_cells` | group / ungroup / align / distribute / row / column / grid / front / back. |
| `create_uml_diagram` | PlantUML (sequence, class, state, activity, component) drawn as editable shapes in a group with its source (re-editable in the PlantUML panel), optionally on a new `page`. |
| `get_uml_source`, `update_uml_diagram` | List the UML groups / read one's source; replace the source and redraw in place (undoable incl. the source). |
| `pages` | list / add / rename / select / delete (`dryRun`) the tab's drawing pages (not undoable, as in the app; not in headless mode). |
| `tabs` | list / new (blank tab named `name`, made active) / rename / select the app's diagram tabs (each a project; the active tab is the target of every tool). `apply_railway_script` on a fresh tab names it after the script, unless the tab was named here (new with `name` / rename). Not in headless mode. |
| `list_scenarios` (extended) | `includeContent: true` returns each step's PlantUML and Markdown. |

**Scenario semantics.** Step states are *incremental*: a step starts from the drawing as the previous
step left it and changes only the listed objects (`""` = back to the default of that dimension).
`resetStates` on a step resets every object (free / stop / normal) first, which makes that step
*absolute*; `build_scenario` resets once before step 1 by default (the scenario starts from the drawing
as drawn) and leaves the drawing at the last step unless `restoreDrawing: true`. Chosen over
"absolute by default" because railway scenarios are told as a sequence of changes (route set → train
enters TC2 → TC1 released) and listing every object in every step would be long and error-prone.
All ids of a call are checked first: an unknown id changes nothing and the error names it together
with the valid ids by kind (or says that the drawing has no routes yet).

**Undo.** A scenario call records ONE undoable edit on the tab's model: the drawing changes (states,
routes) plus a `ScenarioSetChange` (`scenario-tools.ts`) that swaps the touched scenarios with their
earlier copies (`ScenarioSet.captureState/restoreState`; scenarios changed in the panel meanwhile stay).
So Ctrl+Z / redo, "Undo AI turn" and Discard in confirm mode revert scenario data and states together.
The app writes the tab cache right after a scenario change (like the panel). Headless MCP: scenarios
are read from and written to the file's step pages (`scenario-format.ts`).

**Skills (guided workflows).** `src/ai/skills/` is the one source of ten workflows: `draw-station`,
`draw-line-section`, `etcs-l2-section`, `build-scenario`, `etcs-train-movement-scenario`,
`subset026-procedure-scenario`, `scenario-from-description`, `interlocking-review`, `uml-message-flow`,
`pkp-numbering`. `scenario-from-description {description (required), language}` turns a pasted
free-text scenario (Polish or English) into the layout, the train and an animated scenario (it picks one
of the three scenario skills for the details; its worked example is the description "Pociąg TR1 rusza
ze stacji A w SR, mija BG1, dostaje MA od RBC do S4, przejście L1→L2 na km 12.3."). Each gives
the data checklist, the steps with the exact tool sequence, the conventions, a worked example (tool
calls as JSON) and the verification (`check_drawing` + `check_layout` + `export_drawing` png and look).
They are served as MCP **prompts** (`prompts/list`, `prompts/get` with string arguments, e.g.
`draw-station {layout, tracks, km, direction}`, `subset026-procedure-scenario {procedure (required),
level, variant}`) by the remote Worker and the local server, as the `get_skill` tool in the chat, and
as the Claude Code skill `railway-drawer` (setup script, below). Reference texts are MCP **resources**
(`resources/list`, `resources/read`, `text/markdown`): `railway-drawer://docs/railway-script` (grammar,
keys, examples), `.../symbols` (kinds, trackside types, libraries, connector presets, layout rules),
`.../glossary` (conventions, PKP numbering, PL–EN vocabulary), `.../etcs-glossary` (levels, modes and
transitions, RBC messages, packets 5/12/21/27/41/42/131, confidence, MA and braking curves, DMI,
SUBSET-026 chapter 5 procedures) and `.../lessons` (pitfalls met while drawing with these tools =
`docs/architecture/ai-lessons.md`). Unit tests run every worked example through the headless core
(0 data errors, 0 layout issues) and check that every tool a skill names exists; the e2e
`mcp-skills.spec.ts` runs them in the app with a PNG export.

The system prompt (`system-prompt.ts`) teaches the Railway Script from the same sources as its JSON
Schema (catalogue fields, aliases, state keys, nested lists, joints), the three built-in examples and
the conventions (km chainage, nominal = increasing km = left to right, signals on the right of their
direction, ETCS NID_C/NID_BG/RBC, ID prefixes). It is deterministic, so it is cached.

It also prescribes **templates first**: for "prepare / draw a layout or scenario" requests the model
searches the templates with the user's keywords, picks the closest, inserts it (new tab unless asked
otherwise), inspects and adapts it (move/rename/add/remove objects, routes, states), builds from
scratch only when nothing fits, and tells the user which template it used. It teaches the scenario
workflow (states → step, `build_scenario` for a whole scenario, typical train movement steps, PlantUML
message sequences) and a Polish → English railway vocabulary (rozjazd = points, odcinek izolowany =
track section, przebieg = route, wjazd/wyjazd = entry/exit, zajęty/wolny = occupied/free, …).

## In-app chat

Right panel **AI** (`[data-right-panel="ai"]`, lazy chunk loaded on first show).

- **Connect AI API** group (lazy chunk `chat/api-ui.ts`): **Provider**, the provider's **API key**
  (password field, Show/Hide, Save, Remove; shown masked `sk-ant-…abcd`; one key per provider),
  **Model** (free text with suggestions; empty = the provider's default), **Base URL** (custom server;
  Azure: **Endpoint**, **Deployment name**, **API version** default `2024-10-21`), **Test key** (a free
  model-list request: `GET /v1/models`, `GET …/models`, Azure `GET {endpoint}/openai/models`), **Confirm
  each change**, **Advanced**: effort (Anthropic, default high), max output tokens (empty = default:
  64000 for Anthropic, the provider's own otherwise). The hint under Send says what is missing.

| Provider | API (adapter) | Default model (editable) | Browser (CORS) |
|---|---|---|---|
| Anthropic (Claude) | Messages (`anthropic.ts`, official SDK) | `claude-opus-5-5` (also Sonnet / Haiku 5.5, Fable 5.1) | allowed with `anthropic-dangerous-direct-browser-access: true` (the SDK sends it) |
| OpenAI (GPT) | Chat Completions (`openai.ts`) | `gpt-5` | allowed |
| Google Gemini | `streamGenerateContent?alt=sse` (`gemini.ts`) | `gemini-2.5-pro` | allowed (key in `x-goog-api-key`, never in the URL) |
| Mistral | OpenAI-compatible `https://api.mistral.ai/v1` | `mistral-large-latest` | allowed |
| Azure OpenAI | `{endpoint}/openai/deployments/{deployment}/chat/completions?api-version=…`, `api-key` header | the deployment | only if the resource allows this site's origin (CORS) — otherwise a gateway |
| OpenRouter | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-4.5` | allowed |
| Groq | `https://api.groq.com/openai/v1` | `openai/gpt-oss-120b` | allowed |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | allowed |
| xAI (Grok) | `https://api.x.ai/v1` | `grok-4` | allowed |
| OpenAI-compatible (custom) | `{base URL}/chat/completions`, key optional | `llama3.1` | the server must allow the origin: Ollama `OLLAMA_ORIGINS`, LM Studio "Enable CORS", vLLM `--allowed-origins` |

A base URL must be `https://…`, or plain `http://` only to `localhost` / `127.0.0.1` (the CSP's
`connect-src` allows exactly `http://localhost:*` and `http://127.0.0.1:*`; a key never travels in
clear text over a network). A blocked or unreachable call (CORS, offline, firewall, extension) shows
"Could not reach <host>: the provider may not allow calls from a browser (CORS) …"; for a local server
"Is it running, and does it allow requests from this site (CORS …)?". The model must support tool
(function) calling.

- **Prompt box**: Enter sends, Shift+Enter new line, Esc stops while running. The answer streams;
  the model's summarized thinking is in a collapsed "Thinking" line; Markdown is rendered (images are
  never loaded).
- **Tool log**: one line per call, e.g. `✓ Applied Railway Script: 1 track, 2 points, 5 signals`,
  `✓ Inserted template "Level transition L1 → L2" as new tab (S2, S4_Exit, S6)` (into a tab: the renamed
  ids, `S2→S7, TC1→TC5 …`), `✓ Added step 2 "Train enters TC3" to scenario "Wjazd"`,
  `✓ Built scenario "Wjazd" with 3 steps`; errors show the first `line:col` problems.
- **Confirm mode**: each change is applied, shown on the canvas with a summary (`3 added, 1 changed`)
  and waits for **Keep** / **Discard**; Discard undoes it and tells the model. Scenario tools add the
  line "Scenarios: changed (Discard removes this change too)"; Discard reverts the scenario data with
  the states (same undo step).
- **Stop** aborts the stream or the waiting tool; unanswered tool calls are closed properly.
- **Undo AI turn** undoes every edit of the last turn (only while they are still the newest edits of
  their tab; later manual edits are kept and reported).
- **New conversation** forgets the history (the drawing stays).

Engine (`chat/chat-loop.ts` + `chat/providers/*`): one provider-neutral tool loop with an
append-only neutral history (`user` text, `assistant` text + tool calls, `tool` results); each adapter
translates it on every request and keeps an assistant message's native form for its own family
(Anthropic thinking blocks, Gemini thought signatures). OpenAI family: `tools: [{type:"function",
function:{name, description, parameters}}]`, streamed `delta.tool_calls` assembled by index, results
as `role:"tool"` messages (`tool_call_id`; Mistral also `name`), PNG exports as a following user
message with an `image_url` data URL for vision providers; broken tool-call JSON is re-issued (twice),
`finish_reason: "length"` answers the calls as errors. Gemini: `functionDeclarations` with the JSON
Schema in `parametersJsonSchema` (sanitized: `$schema`, `$id`, `examples`, `default`, … stripped; tools
without parameters declare none), `functionCall` / `functionResponse` (`response: {output}` or
`{error}`; Gemini's call ids echoed), `SAFETY`-like finish reasons = refusal. Errors map to one set
(auth / forbidden / not found / rate limit / bad request / network / server), never containing the key.

Anthropic details (claude-api skill): `client.beta.messages.stream` (official SDK `@anthropic-ai/sdk`,
`dangerouslyAllowBrowser: true`), `max_tokens` 64000, adaptive thinking with summarized display,
`output_config.effort`, top-level `cache_control` (tools + system + history cached), tools with
`eager_input_streaming` (inputs are validated before running; `max_tokens`/`refusal` stops never run
tools), server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`)
for models that support it, append-only history (thinking blocks sent back unchanged), at most 30
tool rounds per turn.

### Scenario from Description

**Extras > Scenario from Description…** (also **From description…** in the Scenarios panel toolbar):
paste a free-text scenario in Polish or English, e.g. "Pociąg TR1 rusza ze stacji A w SR, mija BG1,
dostaje MA od RBC do S4, przejście L1→L2 na km 12.3." Options: **Language** of step names, texts and
DMI messages (same as the description / Polski / English), **ETCS level** hint (from the description,
Level 1/2/3, no ETCS = interlocking only), **Start from a matching template**, **Draw in a new tab**
(default; off = into the current drawing, keeping its objects). **Draw scenario** runs the same tool
loop as the chat with the provider and key of **Connect AI API**, with a dedicated system prompt (the
chat prompt + the skill `scenario-from-description`, which points the model to
`subset026-procedure-scenario`, `etcs-train-movement-scenario` or `build-scenario`) and the description
plus the options as the message; at most 80 tool rounds. The dialog shows the tool log and the model's
text while it runs; **Cancel** (or Esc) stops it. When a scenario was built the dialog closes, the
scenario view opens at step 1 and plays (autoplay), and the notification offers **Undo** for the whole
run (every edit of the run, as long as they are still the newest of their tab). Without a scenario
(error, cancelled, the model gave up) the dialog stays with the reason and **Undo changes**. Confirm
mode does not apply here (review the result in the scenario view, then Undo). With no provider ready the
dialog says what is missing and **Open the AI tab** leads to Connect AI API; nothing is sent. The key is
read from the AI settings only (never logged, never stored elsewhere). MCP clients get the same workflow
as the prompt `scenario-from-description {description, language}`.

### AI through ALM OS (embedded editor)

When Railway Drawer is embedded in ALM OS (0.12.0-beta.29 or later) and the administrator has set up the diagram AI
(ALM OS ▸ Tools ▸ Railway Drawer), the **AI** tab appears in the embedded editor. ALM OS holds the one provider key on
its server and decides who may use it; the editor sends each model request to ALM OS by postMessage and never sees a
key. The panel then has no Connect AI API and no MCP pairing; it says "AI through ALM OS: <provider> <model>; your
administrator's key; requests are recorded". Answers are not streamed (each step arrives whole). Errors come from ALM
OS: not allowed for your role, not set up, too many requests (try again in N s), the provider failed. Settings (Confirm
each change) last only while the editor is open. Details: [architecture/embed.md](architecture/embed.md).

### Security of the key

- Stored only in this browser: localStorage `rd.ai.settings` (`{ provider, providers: { <id>: { apiKey,
  model, baseUrl, deployment, apiVersion } }, effort, maxTokens, confirmChanges, confirmRemoteChanges }`;
  older Anthropic-only settings are read as the Anthropic entry). Never in the diagram cache, files,
  share links or any Railway Drawer server; never logged. Each key is sent only to its provider's API.
- The browser calls the API directly (for Anthropic the SDK marks this with the header
  `anthropic-dangerous-direct-browser-access: true`). Anyone who can run script in this page
  (an XSS, a malicious browser extension) or use this browser profile can read the key. Use a key
  with a spending limit (Console > Limits), don't use shared computers, press Remove when done.
- What the model receives: your prompts and the tool results (the active tab's script, cell
  summaries, exports you ask for). Tools never send data anywhere else; assistant Markdown is
  sanitized and images in it are not loaded (no exfiltration through image URLs).
- CSP (`public/_headers`): `connect-src 'self' https: wss: ws://127.0.0.1:* ws://localhost:*
  http://localhost:* http://127.0.0.1:* …` — every https provider, the local MCP bridge, and local
  OpenAI-compatible servers.

## MCP

### Remote (production site)

1. Open the app, right panel **AI** > **Connect via MCP to local app** > **Create pairing code**, then
   download and run the setup script (next section). The panel shows the status (Connected /
   Connecting, valid until …); the pairing code `rdp1.<session>.<secret>` exists only inside the
   script (the panel has no manual setup fields). Keep the tab open (calls run in it, on the active
   tab). The code is valid while you keep it, at most 12 hours; **New code** / **Disconnect** revoke it.
2. What the script configures (for reference, e.g. other clients). Prefer the **Bearer header**: `?pair=` puts the code into the URL, which
   clients, proxies and request logs (Cloudflare's own included) may keep. The URL form is only for
   clients that cannot send headers; the code expires after at most 12 h and **New code** revokes it.
   The app never logs URLs with the code (`redactUrl`), and the MCP handler gets the request without it.
   - **claude.ai** (Settings > Connectors > Add custom connector) or **Claude Desktop** (Settings >
     Connectors > Add custom connector): URL =
     `https://railwaydrawer.mksystemdesign.org/mcp?pair=rdp1.<session>.<secret>`, no OAuth.
   - **Claude Code**:
     `claude mcp add --transport http railway-drawer https://railwaydrawer.mksystemdesign.org/mcp --header "Authorization: Bearer rdp1.<session>.<secret>"`
   - Any client config JSON (e.g. `.mcp.json`):
     ```json
     { "mcpServers": { "railway-drawer": { "type": "http", "url": "https://railwaydrawer.mksystemdesign.org/mcp",
       "headers": { "Authorization": "Bearer rdp1.<session>.<secret>" } } } }
     ```
3. Ask: "Draw a station with two points and four signals in Railway Drawer". The calls appear in the
   AI panel log as `MCP · ✓ …`. Changes from REMOTE MCP clients wait for Keep / Discard by default
   (Connect via MCP to local app > **Confirm changes from remote MCP clients**, on unless turned off; the in-app chat
   and the local bridge follow **Confirm each change**). The MCP call waits up to 3 minutes; an
   undecided change is discarded 10 s before that, so the drawing never keeps a change the client was
   told failed.

Abuse limits (`src/ai/mcp/guard.ts`, applied by the Worker): `/mcp` is rate limited per client IP
(120/min) and globally (1200/min) with the Workers Rate Limiting binding (`ratelimits` in
`wrangler.jsonc`; counters are per Cloudflare location, a cheap first gate) BEFORE a Durable Object is
addressed; the per-pairing relay limit (60 calls/min) stays. Only well-formed session ids reach a
Durable Object; a DO cannot be looked up without creating it, so a random well-formed id still
instantiates an empty object that answers "unknown pairing" — the rate limits bound how many (a
registry of live sessions in KV would need a write per pairing and is not worth it). Browser sockets:
a socket must send a valid hello within 10 s or is closed; sockets waiting for their hello are capped
(4) separately from paired ones, so unauthenticated sockets cannot lock the real tab out. The
Worker's own answers carry `API_SECURITY_HEADERS` (CSP `default-src 'none'`, nosniff, no-referrer,
no-store).

How it works: `/mcp` is a stateless Streamable HTTP MCP endpoint (official SDK
`@modelcontextprotocol/server`, `createMcpHandler`, JSON responses). The pairing token comes from
`Authorization: Bearer` or `?pair=`; tool inputs are validated against the schemas, then relayed by
RPC to the Durable Object `AiBridge` named by the session. The browser connected to that DO with
`wss://<site>/api/ai-bridge/<session>/ws` and registered SHA-256(secret); the DO compares in constant
time, forwards the call over the WebSocket, waits for the result (180 s) and returns it (PNG exports as
MCP image content). The DO uses the WebSocket Hibernation API, keeps only `{hash, expiry}` in its
storage and deletes it with an alarm at the expiry.

Decision: the Worker uses `@modelcontextprotocol/server`'s `createMcpHandler` directly instead of
the Agents SDK `McpAgent` — the Agents docs mark `McpAgent` deprecated in favour of
`createMcpHandler`, the server needs no per-MCP-session state (all state is the pairing, held by our
own Durable Object), and the `agents` package would add a large dependency tree (esbuild, babel,
rolldown plugins) to the build for nothing.

### Setup script (Claude Desktop / Claude Code)

AI panel > **Connect via MCP to local app** generates a script for your computer (the only setup
path in the UI; nothing to copy by hand):

- **Operating system** (detected from the browser, can be changed): Windows → PowerShell
  `railway-drawer-mcp-setup.ps1`, macOS → `railway-drawer-mcp-setup.command`, Linux →
  `railway-drawer-mcp-setup.sh`. **Client**: Claude Desktop + Claude Code, Claude Desktop, or Claude Code.
  **Connection**: *Remote* (this site's `/mcp` with this tab's pairing code; create the code first) or
  *Local MCP server* (enter the absolute path of `tools/mcp-local/dist/railway-drawer-mcp.mjs`: the local
  server is not published as a package, it needs a clone of this repository, Node.js 24 and
  `npm ci && npm run build:mcp-local`).
- **Copy** / **Download**, then run it:
  `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\Downloads\railway-drawer-mcp-setup.ps1"`,
  `sh ~/Downloads/railway-drawer-mcp-setup.command` (or `chmod +x` and double-click), `sh ~/Downloads/railway-drawer-mcp-setup.sh`.
- **Claude Code**: removes an existing `railway-drawer` entry (`claude mcp remove railway-drawer -s user`, errors
  ignored), then `claude mcp add --transport http --scope user railway-drawer https://<site>/mcp --header
  "Authorization: Bearer <code>"`. If `claude` is not on PATH it says so (install Claude Code / open a new terminal).
- **Claude Desktop**: merges one entry into `claude_desktop_config.json` (macOS `~/Library/Application
  Support/Claude/`, Windows `%APPDATA%\Claude\`, Linux `~/.config/Claude/` — Claude Desktop has no official
  Linux build; that is where community builds read it). The file is created if missing; otherwise a
  timestamped backup `claude_desktop_config.json.bak-YYYYMMDD-HHMMSS` is made and all other servers and
  settings are kept; an unchanged entry is not rewritten. The JSON is edited with a JSON parser (PowerShell
  `ConvertFrom-Json` / `ConvertTo-Json -Depth 20`; `node` on macOS / Linux), never with sed. The config file
  only takes local (stdio) commands, so the remote server runs through
  `npx -y mcp-remote https://<site>/mcp --header Authorization:${RAILWAY_DRAWER_AUTH}` with
  `RAILWAY_DRAWER_AUTH=Bearer <code>` in the entry's `env` — this needs **Node.js** (the script checks
  `node` / `npx`). Restart Claude Desktop afterwards (quit it completely).
- **Claude Code skill** (checkbox, on by default when Claude Code is a client): the script also writes the
  skill `railway-drawer` to `${CLAUDE_CONFIG_DIR:-~/.claude}/skills/railway-drawer/` (`SKILL.md` +
  `workflows/<skill>.md` + `reference/<resource>.md`, the same texts as the MCP prompts / resources).
  Unchanged files are not written; a changed file is backed up first (`<file>.bak-YYYYMMDD-HHMMSS`). The
  texts go through quoted here-documents (sh) / literal here-strings (PowerShell), so nothing is expanded.
- Scripts are safe to run again (they replace only their own entry) and print every change; the exit code
  is non-zero when a part could not be done.
- **The script contains the pairing code (a secret).** Don't share or commit it; delete it after running. A
  remote script stops by itself after the code's expiry (at most 12 h; New code / Disconnect revoke it
  earlier): generate a new one then. Every value in the script (site origin, code, port, path) is validated
  and quoted, so nothing in it can run as a command.
- **Test connection** asks `https://<site>/mcp` like an MCP client (no cookies, redirects not followed): a
  redirect (or 403) means **"MCP endpoint blocked by Cloudflare Access — ask the admin to add a Bypass policy
  for /mcp"** (see "Cloudflare Access" below); the Worker's own 401 `pairing_required` answer means OK; any
  other answer means this server has no MCP endpoint (a dev or static copy).

### Local (offline / LAN, `tools/mcp-local`)

```bash
npm ci
npm run build:mcp-local          # -> tools/mcp-local/dist/railway-drawer-mcp.mjs
```

1. In the app: AI panel > Connect via MCP to local app > Connection **Local MCP server**: enter the
   path of `railway-drawer-mcp.mjs`, download and run the script. It carries a long-lived local token
   (this browser's localStorage `rd.ai.local`) and the default port 7391.
2. The script writes this entry into Claude Desktop (`claude_desktop_config.json`) / Claude Code:
   ```json
   { "mcpServers": { "railway-drawer-local": { "command": "node",
       "args": ["/path/to/railway-drawer/tools/mcp-local/dist/railway-drawer-mcp.mjs"],
       "env": { "RAILWAY_DRAWER_TOKEN": "rdp1.<session>.<secret>", "RAILWAY_DRAWER_PORT": "7391" } } } }
   ```
   Optional env: `RAILWAY_DRAWER_FILE=/path/plan.drawio` (headless mode below),
   `RAILWAY_DRAWER_ORIGINS` (comma-separated page origins allowed to connect; default the production
   site, `http://192.168.0.22`, `http://localhost:*`, `http://127.0.0.1:*`).
3. Start the MCP client (it starts the server), then press **Connect local server** in the panel.

Browser rules: an https page may open `ws://127.0.0.1` (localhost is a potentially trustworthy
origin, so it is not mixed content in Chrome, Edge and Firefox; Safari blocks it). Newer Chrome
versions may ask "Allow this site to access devices on your local network" (Local Network Access) —
allow it. The plain-http LAN copy can always connect. The server listens on 127.0.0.1 only, refuses
other page origins, and only the browser that knows the token's secret can attach.

**Headless mode**: when no browser is connected and `RAILWAY_DRAWER_FILE` is set, the server runs the
same tool core in Node (jsdom + maxGraph) on that `.drawio` file: it reads the first page (compressed
pages too) and its Railway Script, runs the tool, and writes the file back after every change (other
pages kept verbatim). Not available there: `export_drawing` png/svg (no rendering engine) — use
drawio / railml / Railway Script. Undo works within the server process.

### Cloudflare: what to do before it works on the domain

Nothing has been changed in the Cloudflare account. After the reviewed push, Workers Builds deploys
the new `wrangler.jsonc` (now a Worker script + the same static assets):

- `main: worker/index.ts`, `assets.binding: ASSETS`, `run_worker_first: ["/mcp", "/mcp/",
  "/api/ai-bridge/*"]` — every other request is served from `dist/` exactly as before (SPA
  not-found handling), without running the script.
- Durable Object binding `AI_BRIDGE` -> class `AiBridge`, migration `v1` with
  `new_sqlite_classes: ["AiBridge"]` (works on the Workers Free plan). The first deploy applies the
  migration automatically; nothing to create by hand.
- Build command stays `npm run build` (Workers Builds runs `npm ci`; `@modelcontextprotocol/server`
  is a regular dependency).

**Cloudflare Access** (the whole site is behind Access, email OTP): MCP clients cannot do the OTP
login, so add one more Access application for the MCP path **before** pairing:

1. Zero Trust > Access > Applications > Add an application > Self-hosted.
2. Name "Railway Drawer MCP"; destinations: `railwaydrawer.mksystemdesign.org` path `mcp`, and the
   workers.dev hostname of the Worker with path `mcp` (Access matches the path and everything below).
3. Policy: **Action Bypass**, Include **Everyone**. Save. (A more specific path wins over the
   site-wide application, so only `/mcp` is opened.)

Why Bypass and not Service Auth: claude.ai custom connectors and the Claude Desktop connector dialog
take only a URL (or OAuth), so they cannot send `CF-Access-Client-Id` / `CF-Access-Client-Secret`
headers; Service Auth would only work with Claude Code (`--header` twice). `/mcp` is protected by the
pairing secret (256 random bits, hashed, constant-time compared, rate limited to 60 calls/min, bodies
<= 512 KB, up to 12 h, revocable), returns nothing without it, and only reaches a drawing while its
owner's tab is open and paired. If you prefer Service Auth anyway (Claude Code only): create a service
token, set the policy action to Service Auth with that token, and add
`--header "CF-Access-Client-Id: <id>" --header "CF-Access-Client-Secret: <secret>"` to the
`claude mcp add` command.

Leave `/api/ai-bridge/*` under the normal Access policy: the browser opens that WebSocket from the
logged-in page (same origin), so the `CF_Authorization` cookie is sent with the upgrade request and
Access validates it like any page request (Access supports WebSockets). The Worker also refuses the
upgrade unless the `Origin` is the site itself. If the bridge shows "Connecting…" forever on the
domain, check the Access logs for the `/api/ai-bridge/` request (an expired Access session needs a
page reload).

## Safety summary

- The chat's key never leaves the browser except to api.anthropic.com; the MCP paths involve no
  Anthropic key at all.
- Tools only read/modify the active diagram and return results to the model that asked; no tool
  makes network requests.
- Pairing: random session + secret, only the hash is sent/stored, constant-time compare, expiry
  (<= 12 h, alarm cleanup), one paired browser window per pairing (a new window replaces the old),
  at most 4 sockets per pairing, same-origin WebSocket only, frames <= 2 MB, MCP bodies <= 512 KB,
  60 tool calls/min, 180 s per call, every input validated against its schema.
- Local server: 127.0.0.1 only, origin allow-list, token secret required, at most 300 tool calls/min per
  pairing (a drawing session makes 60+ a minute; a rejected call says `rate-limited` with the limit: wait
  a minute and retry), stdout reserved for MCP
  (logs on stderr).

## Files

- `src/ai/tool-defs.ts`, `schema-check.ts`, `tools.ts`, `target.ts`, `shape-search.ts`, `system-prompt.ts`
- `src/ai/skills/` (skills: `index.ts`, `skills-layout.ts`, `skills-etcs.ts`, `skills-scenario.ts`; `resources.ts`,
  `lessons.ts`, `claude-skill.ts`, `skill-tool.ts`), `src/ai/etcs-overlay-tool.ts`, `src/railway/layout-lint.ts`
- `src/ai/app-target.ts` (active tab), `src/ai/ai-panel.ts` + `.css`, `src/ai/install-ai.ts` (main chunk)
- `src/ai/setup-script/` (setup script: `generate.ts`, `detect.ts`, `setup-ui.ts` + `.css`, lazy)
- `src/ai/chat/chat-loop.ts` (neutral tool loop), `chat/settings.ts`, `chat/api-ui.ts` (Connect AI API, lazy),
  `chat/providers/` (`catalog.ts`, `types.ts`, `http.ts`, `load.ts`; lazy adapters `anthropic.ts`, `openai.ts`, `gemini.ts`,
  `host.ts`); `src/ai/host-ai.ts` (AI through the host page in embed mode)
- `src/ai/bridge/protocol.ts`, `relay.ts`, `client.ts`, `pairing.ts`; `src/ai/mcp/mcp-server.ts`, `mcp/http.ts`
- `worker/index.ts`, `worker/ai-bridge.ts`, `worker/env.ts`, `worker/tsconfig.json`; `wrangler.jsonc`
- `tools/mcp-local/` (Node stdio server: `src/main.ts`, `src/bridge-server.ts`, `src/headless.ts`, `vite.config.ts`)
- Tests: `src/ai/__tests__/` (tools on a jsdom tab, system prompt, chat loop with a mocked Messages
  API over SSE, bridge protocol/relay, MCP endpoint, local server, skills / prompts / resources),
  `tests/e2e/ai.spec.ts`, `tests/e2e/mcp-tools.spec.ts`, `tests/e2e/mcp-skills.spec.ts`.
