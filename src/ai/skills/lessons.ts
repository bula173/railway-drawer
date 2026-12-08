/**
 * @file lessons.ts
 * @brief Pitfalls met while drawing schematics and scenarios through the MCP tools (the source of
 *        docs/architecture/ai-lessons.md, which a unit test keeps identical, and of the MCP resource
 *        railway-drawer://docs/lessons). Markdown in a template string: no backticks inside.
 */
export const LESSONS_MD = `# AI drawing lessons (Railway Drawer MCP)

Pitfalls met while drawing line sections, stations, ETCS Level 2 sections, operational scenarios and
UML message flows with the MCP tools only (as an MCP client would), and what was done about them.
"Fixed" = the app was changed; "Rule" = what a client must do. Served to MCP clients as the resource
railway-drawer://docs/lessons; the guided workflows are the MCP prompts (get_skill in the in-app chat).

## Always verify three ways

- check_drawing finds data problems (routes, detection, ETCS data). It says nothing about how the
  drawing looks.
- check_layout finds visual problems: symbol-overlap, label-overlap, label-on-track, off-page,
  not-on-track, non-standard-size, edge-through-symbol, too-close, label-crossed. apply_railway_script also returns a
  short layout summary. It works on the model, so it does not see the route an orthogonal connector
  takes around boxes (only the straight line between its ends) nor labels over the thin foot / mast
  lines of signals: the png is still needed.
- export_drawing format png, then look at the image: labels readable, nothing piled up, no large empty
  page, tracks neutral (routes are hidden in png/svg unless showRoutes is true).
  Headless (local server on a .drawio file) has no png: rely on check_layout there.

## Layout data (Railway Script)

- Cover every track completely with track sections. An uncovered piece shows the track id (T1, T2)
  as a section in route paths and overlaps. Rule: sections from the track start to the first detection
  point and from the last one to the track end (from: 20.0, to: AC0 ...).
- Section keys are from/to (km or the id of an axle counter / joint on the same track) or
  startKm/endKm; they are not in the per-list key reference, they are in the grammar text.
- Route direction follows the entry signal. A route from a reverse signal to a nominal one is
  refused ("no path"). Rule: pick the exit signal of the same direction (S1 nominal to S5 nominal via
  W1 reverse).
- Crossovers: two points facing each other (W1 on T1 to T2, W2 on T2 to T1, a short distance apart)
  are drawn as one diagonal. Fixed: partner points share the diagonal (each draws half); a warning
  appears if they are too close. Do not add a short connector track for a crossover.
- Points IDs are drawn next to the junction (Fixed). Hand: read from the toe; on screen toe left and
  leg down = right.
- Signals show their ID (Fixed: nominal below the track, reverse above). A nominal main signal
  extends in rear of its km (the post stands at the km, the lamps lie behind it): keep other boards
  and groups clear of it, but its own balise group stands 0-50 m in rear of it (rule
  bg-signal-distance, e.g. BG at 20.97 for a signal at 21.0); the app draws the signal clear of the
  group's frame. Signals in a level 0 / NTC area need no group when the level borders are drawn
  (Railway Script borders). A main signal without an aspect shows stop (red head lamp).
- Axle counter IDs sit above the track, right of the dot; with only a reverse signal at the same
  km (its foot reaches right above the track) the ID goes below the track (Fixed).
- A detection point (axle counter, joint) at exactly the signal km counts as "at the signal" (Fixed:
  the detection-at-signal rule no longer warns for 0 m).
- Long lines: page scale 0.25 (drawing units per metre) for 5 to 10 km; the default 0.5 suits
  stations of 1 to 3 km. Keep symbols at least about 40 units apart (160 m at 0.25, 80 m at 0.5).
  Very short sections (under about 150 m at 0.5) give overlapping section labels.
- Gradient of a track: a text "km:+x; km:-y" in per mille (20.000:+3; 23.000:-5).
- RBCs without x/y are parked above the layout, centred (Fixed). Interlocking / GSM-R boxes are
  library shapes: use a small box (90 x 26) placed relative to the RBC (place rightOf RBC1, gap 200);
  a large box near the top goes off the page. The radio link RBC to train: preset radio (Fixed: a
  straight edge to a train far along the line ran along the track through its symbols, and the
  train was only a small "TR1 ▶" text the edge ended at; trains are now a train symbol on the track
  line, nose at the km, and the radio link comes down onto it and follows it between steps).
- Two RBCs (handover): RBC2 is parked beside RBC1 over its own share of the line, never on the
  RBC-IXL link; place the interlocking on the side away from the other RBC; one radio link per RBC
  (preset radio), each on its own lane. Show the session state per step: radio {session: "open" |
  "closed"} in show_etcs_state draws the link solid / dashed-grey.
- Edges between block-diagram boxes: avoid a label on a short edge between two boxes (it collides
  with them); prefer fromPort / toPort and enough gap.
- Tracks of ERTMS kinds were red and route overlays covered tracks and section labels. Fixed: tracks
  are neutral grey (light and dark theme), routes are a thin translucent overlay on their own layer,
  route labels are offset and staggered when several routes leave the same entry signal, and png/svg
  exports hide the routes layer by default.

## Trackside items (place_on_track)

- Km posts, speed boards and platforms are placed beside the track. Fixed: without side/offset the
  item takes the freer side (another track, a signal or its label on one side makes it flip) and a
  km post above the track gets its label above. Give side only when it matters (platform "above").
- Km post labels used to collide with signal labels: keep km posts at round km away from signals
  or let the automatic side choice handle it, then run check_layout.

## ETCS data

- recompute_balise_data computes packets 5 (linking), 12, 21 (gradients) and 27 (static speed
  profile) only for packets that exist. On fresh groups pass create: [5, 21, 27] (Fixed: create).
  The last group of a line has nothing to link to: packet 5 is dropped there and check_drawing
  reports etcs-linking-missing; accept it or set Q_LINK 0.
- set_balise_packets for packet 41 (level transition order): the first level is flat in vars
  (Q_DIR, Q_SCALE, D_LEVELTR, M_LEVELTR, L_ACKLEVELTR); the levels list is only for further levels.
  M_LEVELTR: 0 L0, 1 NTC, 2 L1, 3 L2, 4 L3. Packets 42 / 80 / 131 / 138 / 139 are in the packet
  schema (set_balise_packets); when the RBC sends them, write them as packets of the radio message
  (M3 MA + P131, M24 + P41). National values: see the etcs-glossary resource.
- get_speed_profile: the overlap of a route is the whole next section, so the SvL can lie far beyond
  the EoA. show_etcs_state puts the SvL at EoA + overlapM (default the rule settings' overlap, else
  50 m), with a km axis; the MA label never goes beyond the SvL. It is a simplified model, not
  certified SUBSET-026 braking.
- MCP clients: export_scenario {returnContent: true} returns the file (text / base64). The local
  bridge allows 300 calls per minute (the remote one 60).

## Scenarios

- Move a train ONLY with set_states items {id: "TR1", at: 21.6, follow: true} (or a step's
  states): follow occupies the sections under it, frees the ones it left, puts passed signals back
  to stop, marks a set route in use and releases it once its sections are free; track: "T2" runs it
  over the joining points (put in reverse) into a siding / branch. Never patch the Railway Script
  to move a train (it resets route and overlap states). check_drawing warns "train on a free
  section" when the states disagree with the train.
- show_etcs_state draws the on-board view below the layout (confidence interval from the last
  relevant balise group, front, MA arrow, EoA / SvL, DMI box, speed-distance chart). Call it after
  set_states in every step, then add_scenario_step captures it. Overlay cells have stable ids, so
  the step diff stays small. confidence false for an unknown position (SoM before the first BG).
- Confidence grows with the distance from the LRBG (Q_LOCACC + odometry % of the distance) and
  resets at each balise group; show it by moving the train past a BG between steps.
- Scenario diff texts used to show "%rdId%". Fixed: placeholders are resolved.

## UML

- PlantUML sequence diagrams: invisible anchors are ignored by check_layout (Fixed).
- State diagrams: two transitions between the same pair of states (A to B and B to A) used to lie on
  top of each other. Fixed: repeated and opposite transitions bend apart.

## Tooling (for people driving the tools from scripts)

- Every tool call result is JSON with ok, summary and result; read result.error before going on.
- Ids are unique per kind; an unknown id lists the valid ones.

## Before / after (phase 1 polish)

| Problem | Before | After |
|---|---|---|
| Station: km labels on signal labels, crossover without points IDs, R3 refused, overlays hiding tracks | b-station-before.png | b-station-after.png |
| ETCS L2: BG / AC / MB pile-up, RBC unconnected, red tracks with orange overlay, TS labels hidden, no km posts / speed boards | c-etcs-before.png | c-etcs-after.png |
| Passing loop: signal IDs missing; axle counter IDs on reverse signal feet | a-loop-before.png | a-loop-after.png, final/draw-line-section.png |
`;
