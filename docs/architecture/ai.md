# AI assistant

- One tool core for the in-app chat and MCP: `tool-defs.ts` (57 tools, JSON Schemas, `additionalProperties: false`),
  `schema-check.ts` (strict validator, also used by the Worker / local server), `tools.ts` `executeAiTool(target, name,
  input)` (never throws; at most ONE undoable edit per call, edits reported for "Undo AI turn"), `target.ts` `AiTarget`
  (graph, undo, Railway Script store/session, optional catalogue/templates/render/download), `app-target.ts` (the ACTIVE
  tab, resolved per call), `shape-search.ts`, `system-prompt.ts` (Railway Script reference generated from catalogue +
  language tables + `SCRIPT_TEMPLATES`, the "templates first" workflow, the scenario workflow and a PL -> EN railway
  vocabulary; deterministic for caching). Executors are split: `tools.ts` (drawing tools + dispatch), `tool-kit.ts`
  (outcome type, ToolError, id helpers), `step-actions.ts` (state/route resolution: everything checked before anything
  changes, unknown ids listed with the valid ones), `template-tools.ts` (list_templates: derived summary/ETCS level/
  counts/signal ids/size, PL/EN keyword ranking via `SYNONYMS` stems + stopwords; describe_template = generated Railway
  Script of the template; insert_template newTab|intoTab with `renamed` id map via `insertTemplate(..., onRenamed)`),
  `scenario-tools.ts` (list/create/update scenarios, add/update/delete/reorder steps, build_scenario, view_scenario,
  export_scenario on `AiTarget.scenarios()` = the tab's ScenarioSet; steps incremental, `resetStates` makes one absolute,
  build_scenario resets before step 1 by default, `restoreDrawing` optional). Scenario undo: ONE model edit per call =
  drawing changes + `ScenarioSetChange` (execute() swaps `ScenarioSet.captureState/restoreState` of the touched scenarios;
  others, e.g. made in the panel meanwhile, stay), so Ctrl+Z, Undo AI turn and confirm Discard revert both. App target:
  `scenariosChanged` flushes the tab cache, `showScenario`/`exportScenario` via `installedScenarios()` (install-scenarios
  `exportScenarioFile`: no dialog; resolves `{fileName, blob}`, and `returnContent` hands the document back to MCP clients
  via `scenarioContent`: text / base64, capped at `MAX_SCENARIO_CONTENT_CHARS` below the 2 MB bridge frame). `etcs-tools.ts` (`get_balise_data`, `set_balise_packets`, `recompute_balise_data`: [etcs-data.md](etcs-data.md)). `speed-profile-tool.ts` `get_speed_profile` ([speed-profiles.md](speed-profiles.md)). `suggestion-tools.ts` `suggest_next_objects` / `apply_suggestion` (the smart suggestions engine, [suggestions.md](suggestions.md)). `train-run-tool.ts` `simulate_train_run` (train run events, optional scenario in one
  undoable edit via `scenarioEdit`; [train-run.md](train-run.md)). Headless MCP: scenarios from/to the step pages. Pure modules (no DOM at import): tool-defs,
  schema-check, system-prompt, bridge/protocol, bridge/relay, mcp/* — keep them so (the Worker bundles them).
- Skills and visual checks (learned by drawing through MCP only; pitfalls in [ai-lessons.md](ai-lessons.md)):
  `skills/` is the one source of the guided workflows (`SKILL_NAMES` in `names.ts`; content in `skills-layout.ts`,
  `skills-etcs.ts`, `skills-scenario.ts`, `skills-description.ts`; Markdown in template strings with `~~~` fences so the same TS modules load in
  Vite, wrangler/esbuild, vitest and tools/mcp-local without `?raw`). `renderSkill(skill, args)` = request block +
  body + worked example JSON + the common verification (check_drawing + check_layout + export_drawing png). Served
  by `mcp-server.ts` as prompts (`registerPrompt`, string args via `jsonSchemaInput`, required args enforced) and
  resources (`registerResource`, `railway-drawer://docs/<id>`, `resources.ts`; the grammar is
  `railwayScriptReference()` of `system-prompt.ts`), by `get_skill` (`skill-tool.ts`) in the chat, and as the Claude
  Code skill (`claude-skill.ts`, written by the setup script). MCP `instructions` are the short `MCP_INSTRUCTIONS`
  (the long chat system prompt is no longer sent to MCP clients); the chat system prompt names the skills and
  points to `get_skill`. `layout-lint.ts` `lintLayout(model)` = `check_layout` (label boxes from text + label
  position, placeholders resolved; routes layer, invisible anchors, containment and symbol internals skipped; rule `label-crossed` = a connector or drawn line through a label, a radio link counts up to the train's top edge; `label-overlap` counts a label inside or touching a railway symbol (marker board over an axle counter ID, balise group frame on a section ID), only plain shapes may host text; `ma-label` = the `show_etcs_state` "MA →" text beyond the SvL marker of layer `rd-etcs-overlay`). `label-placement.ts` `placeLabels(model)` (run by the Railway Script build) moves railway labels to the free candidate place with the least overlap; after a train move (`set_states` `at`) the IDs under the train move clear, and the IDs where the train stood before (e.g. an axle counter ID it pushed onto the signal below) are placed again once it has left (`labelsCoveredBy(model, trains, oldBoxes)`). Preset `radio` in `connect_cells` = the RBC–train link routed around labels (`radioWaypoints`, re-routed when a train moves). Two RBCs (RBC–RBC handover): the Railway Script parks several RBCs each over its share of the line (`build.ts`, at least 120 apart); `add_shapes` `place` takes the asked side only when the box and the corridor from the reference are free and no other RBC lies further along that row (the NRBC link), else the opposite side, below, above, with a `note`; a second radio link to the same train takes another lane / drop point (`radioWaypoints`), and the drop point moves along the train body to clear the IDs above the track.
  `etcs-overlay-tool.ts` `show_etcs_state` (`drawEtcsOverlay(graph, input)`; layer `rd-etcs-overlay`, an `<object>` whose
  `rdEtcsState` keeps the input as JSON (`readOverlayInput`); cell ids by what they show, `rd-etcs-overlay-<role>`
  (`overlayCellId`: front, front-guide, position-text, confidence, ma-arrow, ma-text, eoa, svl, dmi, chart, chart-title,
  curve-mrsp / -permitted / -sbi / -ebi / -ebd, chart-tick-<km>, border-<id>, train-<id>, marker-<n>, …; a repeated
  role gets -2, -3), so the same thing keeps its id from step to step (step diffs say "moved / changed", the scenario
  view glides it); the chart and its curves start at the train front (`curveFrom`: first point interpolated at the
  front; `result.chart.fromKm`; no chart when the front is at or beyond the SvL); the overlay follows its trains in
  the editor: `etcs-overlay-hook.ts` (setup-graph installer `etcs-overlay-follow`, after auto-occupancy, eager and
  small) appends to the edit that moved a train of the overlay (its `train` or one of `trains`: drag, keys,
  set_states) a redraw from the kept input (`etcs-overlay-follow.ts`, lazy: `followInput` drops the moved train's
  frontKm / lastBalise, `refreshTrainKm` first for a drag), so one Ctrl+Z undoes both; edits of the overlay itself
  and RootChange never trigger it; confidence =
  Q_LOCACC + odometry % since the LRBG, MA from `buildSpeedProfile` / `analyseSpeedProfile`). Trains move via
  `applyMoves` (`step-actions.ts`) so route states survive; `follow: true` plans the infrastructure changes by km
  along the train's path in `src/railway/train-follow.ts` (`planTrainFollow`: sections under the new extent occupied,
  swept ones freed, passed facing signals to stop, routes in use / released, the points joining two tracks put in
  reverse; `track` = onto another track, a branch's rear junction keeps the tail on the main track). The overlay
  also draws Railway Script borders (`bordersOnTrack`), mode profiles, SR distance, markers, other trains and the
  radio session per RBC (radio edges restyled, `rdRadioStroke` keeps the drawn colour); SvL = EoA + `overlapM`
  (`overlapMetres`). `tabs` (`page-tools.ts` `tabsTool`, `AiTarget.tabs`): list / new / rename / select;
  `nameFreshTab` names a fresh tab after the applied script, unless the tab was named by `tabs` (new with name /
  rename) and still has that name. `export_drawing` png / svg adds the reverse-points fade as cells (`withPointsFade`),
  since the fade is a view overlay; text formats return the whole file up to `MAX_EXPORT_PART_CHARS` (600 000), longer
  ones in parts (`offset` / `maxChars` in, `truncated` + `nextOffset` + `contentHash` (FNV-1a) out; `exportPart` never
  splits a surrogate pair; download only with the first part). set_states / step states: `direction` turns a train
  round where it stands (`applyTurns`: rdDirection, rdKm = old rear end, label arrow via `trainLabelFor`, the turn mark
  `rdTurnKm` / `rdTurnTrack` for the LRBG; a move in the same item starts at the new front), `coupledTo` sets `rdCoupledTo` (`applyCouplings`); `applyMoves` then runs
  `placeLabels(model, movedTrains)` (the train ID off border / detection labels) and re-routes the radio links.
  A move of a coupled vehicle moves the whole consist (`consistOf` over rdCoupledTo, `addConsistMoves`: same delta,
  gap kept over junctions; `movedWithConsist`); `keepOccupiedUnderTrains` drops frees / route releases of sections
  under any moved train; `refreshConsistLabels` + `rerouteRadioLinks` after moves and couplings.
  `routes set` keeps occupied sections occupied (`runRouteCommand` `keptOccupied`); `routes release` keeps the
  sections under standing trains (`sectionsUnderStandingTrains`, by km) and clears the route's points state; set marks
  points reserved, occupy occupied. RV ceiling only in RV (`profileInfoOnly`); LS chart: MRSP + LS ceiling, no
  target curves; MA to the left "EoA ← MA". check_layout `MIN_LABEL_GAP` 2 (touching labels), train IDs counted
  by label-crossed; `radioWaypoints` drops beside the train ID. `add_shapes` `place {park: true}`
  (`parkPlacement`: the RBC row above the layout, right of the RBCs or centred over the tracks); a box placed relative to
  a track-bound railway object never falls back to below it (parked instead). show_etcs_state (round 2): mode ceilings
  (`modeCeiling`: SR / SH / OS / LS defaults or `nationalValues`, RV V_REVERSE of P139) cap the MRSP before the analysis
  (`capSteps`: own mode everywhere, a modeProfile over its length), V perm = permitted curve at the front under the
  ceilings, `overspeed` + warning; `levelTransition` (ack window from L_ACKLEVELTR of P41, else the announcement
  border); modeProfile `RV` (P138 / P139 defaults, D_REVERSE arrow); the LRBG by the one rule of
  `src/railway/lrbg.ts` (`pickLrbg`, shared with the `position-confidence` suggestion): the nearest balise group in
  rear of the front; after a change of orientation (turn mark `rdTurnKm` / `rdTurnTrack` on the train's track, front
  not behind it) the nearest group AHEAD of the new front until the front passes one (`lrbgAhead: true`, text "LRBG
  BG1 ahead"; none ahead: `lrbg: null`, "position unknown: no balise group ahead after the change of orientation";
  result `orientationChanged`); LRBG over the rear junction (`rearJunction`, normal running only, distance via
  `findJunction`, `lrbgTrack`); `declutterOverlay` moves colliding overlay texts (priority order;
  beside, then staggered rows; lint thresholds) and the strip moves down when a row would reach the layout. Route search: `passShuntingSignals` (routes
  tool, route checks, Railway Script routes, speed profiles) searches again past shunting signals when a train
  route finds no path, and the problem names the signal that ended the search. Tests: `skills.test.ts` (lint + every worked example
  headless with 0 errors / 0 layout issues + lessons doc in sync), `mcp-skills.test.ts` (prompts / resources over
  the Worker handler and the local server factory on an in-memory transport), `visual-etcs-tools.test.ts`, e2e
  `mcp-skills.spec.ts`.
- Scenario from Description (Extras menu + Scenarios panel, [scenarios.md](scenarios.md)): `scenario-from-description.ts`
  `runScenarioFromDescription` = `ChatSession` (option `maxToolRounds` 80) + `executeAiTool` on the active tab, system
  prompt `descriptionSystemPrompt()` = `buildSystemPrompt()` + `renderSkill(scenario-from-description)` (stable,
  cacheable; the description and the options are the user message), every edit recorded (`undo-edits.ts`
  `undoOwnEdits` / `undoTurnEdits`, shared with "Undo AI turn"), `done` never rejects (API errors via
  `describeApiError`). Dialog `src/ui/scenario-from-description.ts` (lazy, `openAppModal`); no confirm mode there.
  Skill content `skills/skills-description.ts` (worked example: the Polish L1→L2 description, run headless).
- Panel UX: the empty chat shows "Try:" example chips (`ai-example`, `AI_EXAMPLE_PROMPTS`) that fill the message box; the
  key privacy note is behind the "About your key" disclosure (`ai-about-key`); opening the panel focuses the message box,
  never the key field.
- Chat: right panel view `ai` (`index.html` `[data-right-panel="ai"]` -> `#ai-panel`; `install-ai.ts` in the main chunk
  lazy-loads `ai-panel.ts`; the Anthropic SDK is in the lazy `providers/anthropic.ts` chunk). Below the chat two
  `<details>` groups (`ai-connect` "Connect via MCP to local app", `ai-api` "Connect AI API"; open state in localStorage
  `rd.ai.groups`, `STORAGE_KEYS.aiPanelGroups`); each body is a lazy chunk loaded on first open
  (`setup-script/setup-ui.ts`, `chat/api-ui.ts`). No manual MCP setup fields: the setup script is the only way in; the
  panel passes its pairing controls (status/expiry, New code, Disconnect) and local controls (Connect / Disconnect)
  into the setup block, which shows them per mode.
  `chat/chat-loop.ts` `ChatSession`: provider-neutral manual loop over `chat/providers/*` adapters
  (`ProviderAdapter.step` / `testKey`, `types.ts`): neutral append-only history (user / assistant + tool calls + `native`
  per family / tool results), 30 tool rounds (`maxToolRounds` option), Stop closes open calls, `malformed` tool JSON re-issued twice, errors as
  `ProviderError` kinds -> `describeApiError` (CORS / local-server hints, never the key). Adapters are lazy chunks
  (`providers/load.ts`): `anthropic.ts` (official SDK `client.beta.messages.stream`, `dangerouslyAllowBrowser`, adaptive
  thinking, effort, top-level `cache_control`, `eager_input_streaming`, `fallbacks: "default"` where supported),
  `openai.ts` (Chat Completions + function calling, SSE or plain JSON; OpenAI, Azure (deployment URL, `api-key`),
  Mistral, OpenRouter, Groq, DeepSeek, xAI, custom/Ollama), `gemini.ts` (`streamGenerateContent?alt=sse`,
  `parametersJsonSchema` sanitized, functionCall / functionResponse, parts with thought signatures sent back unchanged);
  `http.ts` (SSE reader, status -> kind, key scrubbed from messages); `host.ts` (embed mode: the request goes to the host
  page by postMessage through `src/ai/host-ai.ts`, one answer per step, `HostProviderError` messages for the user; see
  [embed.md](embed.md) "AI through the host"). `providers/catalog.ts`: provider metadata (family,
  base URL, suggested models, CORS note, `isValidBaseUrl`: https or http only to localhost/127.0.0.1 = CSP).
  `chat/settings.ts`: localStorage `rd.ai.settings` (`provider`, per-provider `{apiKey, model, baseUrl, deployment,
  apiVersion}`, effort, maxTokens, confirmChanges, confirmRemoteChanges; legacy Anthropic-only settings migrate). Confirm mode applies, shows a diffSnapshots summary and waits Keep/Discard
  (Discard = `undoOwnEdits`). Assistant Markdown via scenarios/markdown.ts, images removed (no exfiltration via URLs).
- Bridge/MCP: `bridge/protocol.ts` (token `rdp1.<session>.<secret>`, SHA-256 hash via the pure-JS sha256 of gitlab/pkce.ts,
  frames, limits), `bridge/relay.ts` `BridgeRelay` (hello/claim, constant-time auth, expiry <= 12 h, one browser,
  60 calls/min per pairing via the Worker, 300/min via the local bridge (`LOCAL_MAX_CALLS_PER_MINUTE`; the error names the
  limit), 180 s timeout), `bridge/client.ts` (browser WebSocket, sequential calls, backoff), `bridge/pairing.ts`
  (sessionStorage `rd.ai.pairing`, localStorage `rd.ai.local`, client configs), `mcp/mcp-server.ts`
  (`@modelcontextprotocol/server` McpServer, JSON Schemas as Standard Schema), `mcp/http.ts` (stateless `createMcpHandler`,
  Bearer preferred, `?pair=` only for header-less clients — never logged, `redactUrl`, stripped before the handler; 512 KB
  cap), `mcp/guard.ts` (per-IP + global `/mcp` rate limits via Workers Rate Limiting bindings before any DO, 10 s hello
  timeout, unpaired sockets capped separately, API security headers). Remote MCP edits ask Keep / Discard by default
  (`confirmRemoteChanges`, source `mcp-remote`); the chat and the local bridge keep `confirmChanges`. Worker: `worker/index.ts` (`/mcp`, `/api/ai-bridge/<session>/ws` same-origin only,
  else ASSETS), `worker/ai-bridge.ts` Durable Object `AiBridge` (hibernation API, pairing in storage, alarm cleanup).
  Local: `tools/mcp-local/src` (`main.ts` stdio, `bridge-server.ts` ws on 127.0.0.1 with origin allow-list,
  `headless*.ts` jsdom + tool core on a `.drawio` file).
- MCP setup script: `setup-script/` (lazy chunk, imported when the "Connect via MCP to local app" group first opens;
  the panel calls `refresh()` after New code / Disconnect). `generate.ts` (pure)
  builds PowerShell (Windows `.ps1`) or POSIX sh (macOS `.command`, Linux `.sh`) for Claude Code (`claude mcp remove -s
  user` then `claude mcp add --transport http --scope user <name> <origin>/mcp --header "Authorization: Bearer …"`; local:
  stdio `node <mjs>` with `--env`) and / or Claude Desktop (claude_desktop_config.json at the OS path, merged by a JSON
  parser: `MERGE_JS` run as `node -` on macOS / Linux, `MERGE_PS` ConvertFrom-Json / ConvertTo-Json -Depth 20 on Windows;
  timestamped backup, other keys kept, canonical compare = no write when unchanged, temp file + rename, mode 600; remote
  entry `npx -y mcp-remote <url> --header Authorization:${RAILWAY_DRAWER_AUTH}` with the code in `env`, absolute npx +
  PATH with node's dir on macOS / Linux). No python fallback: both Desktop entries run on node, so node is required
  anyway. Injection: origin / token / port / path validated (`SetupInputError`), then `shQuote` / `psQuote`; the merge
  programs are constants reading the environment; scripts are ASCII. Remote scripts refuse to run after the pairing
  expiry. `detect.ts`: `detectOs` (userAgentData > platform > userAgent) and `probeMcpEndpoint` (GET `<origin>/mcp`,
  `redirect: 'manual'`, `credentials: 'omit'` so the page's Access cookie cannot hide the problem: opaque redirect /
  3xx / 403 = blocked by Cloudflare Access, 401 `pairing_required` = OK, anything else = no Worker here). `setup-ui.ts`
  renders it (Copy, Download via Blob URL). Tests: `setup-script.test.ts` (18 OS x client x mode key-line snapshots,
  hostile origins / tokens / paths, quoting, OS detection, probe, block), `setup-script-run.test.ts` (node env: the merge
  program on every path and the generated macOS / Linux scripts in a temporary HOME with a fake `claude`),
  `tests/e2e/mcp-setup-script.spec.ts`.
- Toolbox-first / semantic modules (audit: [ai-tools-audit.md](ai-tools-audit.md)): `script-tools.ts` (apply with
  script / data / patch / dryRun, get / validate / describe_railway_script; patches edit the YAML document in place),
  `track-tools.ts` (`place_on_track`, rdAnchor* attributes read back by get_drawing), `library-tools.ts` (libraries of the
  Shapes tab incl. the railway libraries, lazy draw.io More shapes via `shape-catalogue.ts`, entry facts: kind, standard
  size, ports; palette-drop preparation), `cell-tools.ts` (add_shapes, connect_cells, update_cells, arrange_cells; the
  palette cell factory is injected by tools.ts to keep the layer rule), `uml-tools.ts` (PlantUML groups like the
  PlantUML panel, renderers with `fit: false`, undoable source change), `page-tools.ts` (`pages`, via
  `AiTarget.pages` = DiagramDocument pages). Every call validates before its first change and makes one undo edit.
- Tests: `src/ai/__tests__/` (tools on a jsdom tab, `scenario-tools.test.ts` (scenario tools, undo, errors, template
  analysis/ranking PL/EN, id mapping), system prompt, chat loop against a fake SSE Messages API incl. the template-first
  flow, protocol/relay, MCP endpoint over HTTP (tool list), local bridge + headless file incl. scenarios),
  `providers.test.ts` (adapters with fetch mocked: request shape incl. tools, streamed tool calls, multi-turn results,
  Azure / custom URLs, Gemini schema + thought signatures, error mapping), `host-ai.test.ts` (AI through the host page),
  `ai-panel-ui.test.ts` (groups, API block, host mode),
  `tests/e2e/ai.spec.ts`, `tests/e2e/ai-scenarios.spec.ts`, `tests/e2e/ai-providers.spec.ts` (OpenAI-compatible on
  localhost and Gemini, mocked, one tool call end to end); the AI panel is in theme-contrast.
- Print sheets: `set_title_block` / `export_sheets` run on `AiTarget.setTitleBlock` / `exportSheets` (app-target.ts -> lazy `src/print/ui/ai-sheets.ts`); see [print-sheets.md](print-sheets.md).
- Review: `list_comments` / `add_comment` / `set_review_status` run on `AiTarget.review` (app-target.ts -> lazy `src/ui/review/ai-review.ts`; author = the review author + " (AI)"; one undo step each; [review.md](review.md)). The headless MCP server has no review target.
- Test specification / design report: `generate_test_spec` (`test-spec-tool.ts`, [test-spec.md](test-spec.md)); `export_design_report` runs on `AiTarget.exportDesignReport` (app-target.ts -> lazy `src/ui/design-report/ai-report.ts`): sections in the given order (default all but speed), lang; returns file name, page count and contents ([design-report.md](design-report.md)).
