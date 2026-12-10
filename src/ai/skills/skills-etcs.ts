/**
 * @file skills-etcs.ts
 * @brief ETCS skills: etcs-l2-section, etcs-train-movement-scenario, subset026-procedure-scenario.
 *        Markdown in template strings (no backticks inside); examples are run by skills.test.ts.
 */
import { NATIONAL_VALUES_MD, RADIO_NOTATION_MD, procedurePhasesMarkdown } from './subset026';
import type { Skill, SkillCall } from './types';

/** ETCS Level 2 line, 6 km, three marker boards, RBC, train (the phase-1 drawings c-etcs / som). */
export const L2_LINE_SCRIPT = {
  name: 'ETCS L2 line',
  page: { scale: 0.25 },
  tracks: [{ id: 'T1', startKm: 20.0, endKm: 26.0, speedLimit: 160, gradient: '20.000:+3; 23.000:-5' }],
  signals: [
    { id: 'MB1', track: 'T1', at: 21.0, direction: 'nominal', type: 'markerBoard' },
    { id: 'MB3', track: 'T1', at: 23.0, direction: 'nominal', type: 'markerBoard' },
    { id: 'MB5', track: 'T1', at: 25.0, direction: 'nominal', type: 'markerBoard' },
  ],
  axleCounters: [
    { id: 'AC0', track: 'T1', at: 20.2 },
    { id: 'AC1', track: 'T1', at: 21.0 },
    { id: 'AC2', track: 'T1', at: 23.0 },
    { id: 'AC3', track: 'T1', at: 25.0 },
  ],
  sections: [
    { id: 'TSA', track: 'T1', from: 20.0, to: 'AC0' },
    { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' },
    { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2', speedLimit: 120 },
    { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' },
    { id: 'TS3', track: 'T1', from: 'AC3', to: 26.0 },
  ],
  baliseGroups: [
    { id: 'BG1', track: 'T1', at: 20.7, direction: 'nominal', nidC: 353, nidBg: 101, balises: 2 },
    { id: 'BG2', track: 'T1', at: 22.85, direction: 'nominal', nidC: 353, nidBg: 102, balises: 2 },
    { id: 'BG3', track: 'T1', at: 24.85, direction: 'nominal', nidC: 353, nidBg: 103, balises: 2 },
  ],
  rbcs: [{ id: 'RBC1', nidC: 353, nidRbc: 1 }],
  trains: [{ id: 'TR1', track: 'T1', at: 20.6, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }],
  routes: [
    { id: 'R1', from: 'MB1', to: 'MB3' },
    { id: 'R2', from: 'MB3', to: 'MB5' },
  ],
};

const IXL_BLOCK: SkillCall = {
  tool: 'add_shapes',
  input: {
    shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { rightOf: 'RBC1', gap: 200 } }],
    edges: [
      { from: 'RBC1', to: 'ixl', preset: 'bidirectional', label: 'RBC–IXL' },
      { from: 'RBC1', to: 'TR1', preset: 'radio' },
    ],
  },
};

const L2_BODY = `
## Data checklist
- Km range, line speed (track speedLimit) and section speeds, gradients (track gradient
  "km:+x; km:-y" in per mille), block length (marker boards every 1.5 to 3 km).
- Marker boards (signals type markerBoard, MB1...) with axle counters at the same km; track
  sections covering the whole track; routes MB to MB.
- Balise groups: one per block, about 100 to 300 m in rear of the marker board (nidC = country,
  e.g. 353 PL test value, nidBg unique, balises 2 for direction detection), linked in travel order.
- RBC (rbcs: nidC, nidRbc), interlocking box, train (trains: track, at, direction, etcsLevel 2,
  rbc, length, maxSpeed).

## Steps (tool sequence)
1. list_templates {query: "level 2 ..."} (full supervision MA, MA length, level transition).
2. apply_railway_script {data: {...}} with page.scale 0.25 for 5 to 10 km.
3. recompute_balise_data {create: [5, 21, 27], apply: true}: linking, gradients and static speed
   profile from the drawing (create is needed on fresh groups; packet 5 of the last group is dropped,
   so check_drawing then warns etcs-linking-missing there).
4. set_balise_packets for extra packets (41 level transition order: flat vars Q_DIR, Q_SCALE,
   D_LEVELTR, M_LEVELTR, L_ACKLEVELTR; mode append).
5. place_on_track: km posts at round km, speed boards (speedBoard, label "160" / "120") where the
   speed changes, side "below" for the nominal direction (like nominal signals; keeps them clear of
   the radio edge from the RBC above).
6. add_shapes: interlocking box right of the RBC (rightOf RBC1, gap 200) with a bidirectional
   RBC–IXL edge, and the radio link RBC to the train (preset radio: down from the RBC, across
   above the layout, down onto the train; it follows the train when set_states moves it). L0 / L1
   lines without an RBC: place {park: true} (the row above the layout, centred over the line; never
   above a signal near the page top, never below the track where the ETCS strip goes).
7. get_balise_data {group: "BG1"} and get_speed_profile {routes: ["R1", "R2"]}: packets valid, EoA,
   SvL, braking indication.
8. Verify.

## Conventions
- Tracks are neutral grey, routes are a thin translucent line beside their tracks (under a left-to-right track,
  above a right-to-left one; hidden in png by default). An older drawing with routes over the tracks: Railway >
  Migrate Open Diagrams to Latest Version.
- The balise group of a main signal (L1: it gives the MA) stands 0–50 m in rear of the signal (rule
  bg-signal-distance, e.g. BG at 20.97 for a signal at 21.0); the app draws the signal clear of the
  group's frame. Other groups (infill, announcement, linking) clear of signals and marker boards.
  Signals in a level 0 / NTC area need no group: draw the level borders (Railway Script borders)
  and the rule skips them. RBC is parked above the layout automatically.
- Level 2 marker boards are the EoA of routes; the overlap (SvL) is the next section.
`;

const MOVEMENT_BODY = `
## What every step shows
- Train position (set_states {id: "TR1", at: km}) and occupancy (sections occupied / free).
- Signal aspects / routes set (routes set, sections reserved), points positions.
- Balise group passed: the LRBG changes, the confidence interval resets; between groups it grows
  (Q_LOCACC + odometry % of the distance since the LRBG).
- show_etcs_state: MA arrow to the EoA, EoA / SvL markers, min / max safe front, DMI box (mode,
  level, V / V perm, message), speed-distance chart (MRSP, permitted, SBI, EBI, EBD) from the train
  front to the SvL. It follows the train: after set_states moves it, the overlay is already drawn at
  the new front with the same MA; call show_etcs_state again only when the MA, mode, speed or
  message changes (a longer / shorter MA: other routes or eoa).
- Step text: what happened, then "**Expected:** ..." with the checkable result.
- UML: Train (OBU) / RBC / Interlocking messages of the step (M3 MA, M136 position report, M132 MA
  request ...). Name the participants like the drawing ("TR1 (OBU)", RBC1, Interlocking): the
  scenario view plays the messages one by one and runs each on the drawing between those systems.

- Route set into an occupied section (OS / permissive): the section stays occupied (keptOccupied).

## Steps (tool sequence)
1. Draw the line (skill etcs-l2-section) or insert a template; a train in trains.
2. create_scenario {name, description}.
3. Per step: routes {action: "set", id} when the MA grows; set_states {items: [{id: "TR1", at},
   section states]}; show_etcs_state {train, routes, mode, level, speedKmh, message};
   add_scenario_step {scenario, name, text, uml}; check_layout; export_drawing png (look at it).
4. export_scenario {scenario, format: "html" | "pdf" | "slides"}.
5. Verify.

## Conventions
- 4 to 6 steps: approach, pass BG (confidence reset), enter next section (release behind), MA
  extension (new route set), braking to EoA.
- States are incremental: list only what changes; "" resets one object.
- simulate_train_run {routes, speedKmh, createScenario: true} makes a timed occupancy scenario
  quickly; add show_etcs_state steps by hand for the on-board view.
`;

const U = (body: string): string => `@startuml\nparticipant "TR1 (OBU)" as T\nparticipant RBC1 as R\nparticipant Interlocking as I\n${body}\n@enduml`;

const movementExample: SkillCall[] = [
  { tool: 'apply_railway_script', input: { data: L2_LINE_SCRIPT } },
  { tool: 'recompute_balise_data', input: { create: [5, 21, 27], apply: true } },
  IXL_BLOCK,
  { tool: 'create_scenario', input: { name: 'Train run L2', description: 'TR1 runs MB1 to MB5 under RBC1' } },
  { tool: 'routes', input: { action: 'set', id: 'R1' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 20.95, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R1'], mode: 'FS', level: '2', speedKmh: 120, message: 'MA to MB3 (M3)' } },
  {
    tool: 'add_scenario_step',
    input: { scenario: 'Train run L2', name: '1 Approach MB1', uml: U('I -> R: route R1 set\nR -> T: M3 MA (EoA MB3)\nT -> R: M136 position report (LRBG BG1)'), text: 'TR1 passed **BG1** (LRBG), runs in FS.\n\n**Expected:** MA to MB3, TS0 occupied, TS1 reserved.' },
  },
  { tool: 'check_layout', input: {} },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 21.6, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R1'], mode: 'FS', level: '2', speedKmh: 120 } },
  { tool: 'add_scenario_step', input: { scenario: 'Train run L2', name: '2 In TS1', uml: U('T -> R: M136 position report\nI -> R: TS1 occupied'), text: '**Expected:** TS1 occupied, TS0 free; confidence grows with the distance from BG1.' } },
  { tool: 'routes', input: { action: 'set', id: 'R2' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 23.4, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R2'], mode: 'FS', level: '2', speedKmh: 110, message: 'MA extended to MB5' } },
  { tool: 'add_scenario_step', input: { scenario: 'Train run L2', name: '3 Passes BG2', uml: U('I -> R: route R2 set\nR -> T: M3 MA (EoA MB5)\nT -> R: M136 position report (LRBG BG2)'), text: '**Expected:** LRBG = BG2: confidence reset, TS1 released, EoA MB5.' } },
  { tool: 'check_layout', input: {} },
  { tool: 'check_drawing', input: {} },
  { tool: 'export_drawing', input: { format: 'png' } },
  { tool: 'export_scenario', input: { scenario: 'Train run L2', format: 'html' } },
];

const PROCEDURE_BODY = `
## Data checklist
- Procedure (Start of Mission, End of Mission, shunting, override, SR / OS / UN entry, level
  transition, RBC-RBC handover, trip / post trip, reversing, joining / splitting, sleeping, Limited
  Supervision, emergency stop), initial level and mode, the train, the RBC(s), position known or not.
- Read the resource railway-drawer://docs/etcs-glossary: modes and transitions, message numbers
  (Train to RBC 155, 159, 157, 129, 132, 136, 150, 156; RBC to Train 32, 8, 41, 3, 2, 24, 15, 16, 39,
  43, 28, 27, 6), packets 41 / 42 / 131, confidence interval, MA and braking curves, DMI.

## Steps (tool sequence)
1. Layout: a short ETCS line (skill etcs-l2-section, or a template: list_templates
   {query: "level transition L2"}). Add what the procedure needs: a second RBC for handover (rbcs,
   and a border marker), a main signal and packet 41 for a level transition, a reversing area or
   stop marker for trip.
2. recompute_balise_data {create: [5, 21, 27], apply: true}; set_balise_packets for 41 / 131 (mode
   append) when the procedure uses them.
3. create_scenario {name: "<procedure>", description: "SUBSET-026 <procedure>, <initial state>"}.
4. One step per phase of the procedure. In each step:
   - set_states {items: [{id: TR1, at, follow: true}]} moves the train (the ONLY way: sections
     under it occupied, left ones freed, passed signals to stop; track: onto a branch / siding) and
     routes set when the MA is given or extended (an occupied section stays occupied); {id: TR1,
     direction: "reverse"} turns it round where it stands (change of cab, RV); {id: TR2, coupledTo:
     "TR1"} couples two trains (joining; "" splits);
   - show_etcs_state {train, routes (omit for no MA), mode, level, confidence (false while the
     position is unknown or invalid), speedKmh, permittedKmh, message (DMI text)}; as the
     procedure needs: eoa "next" (EoA at the next signal, no route), overlapM (SvL = EoA + overlap),
     modeProfile {mode: OS|SH|LS|RV, from, lengthM, ackM, speedKmh} (RV: the reversing area of
     P138 / P139), levelTransition (true or {border, ackM}: the acknowledgement window of a level
     border), srDistanceM (SR), markers [{kind: trip | override | stop, at|km, label}], trains
     [{train, mode: SL|NL|PS}] (other trains), radio [{rbc, session: open|establishing|closed}]
     (session per RBC); level / RBC borders of the Railway Script (borders) are drawn on the strip
     and give the level. The chart and V perm follow the mode ceilings (SR / SH / OS / LS / RV,
     nationalValues); result.overspeed warns when speedKmh is above the permitted speed. Overlay
     texts that would collide are staggered automatically;
   - add_scenario_step {scenario, name, uml (OBU / RBC / IXL messages with numbers, e.g.
     "T -> R: M155 Initiation of communication session"), text ending with "**Expected:** ..."};
   - check_layout (0 issues) and export_drawing png: look at the step.
5. check_drawing, export_scenario {format: "html"}.

## Phase lists (start here, adapt; section numbers only where certain)
${procedurePhasesMarkdown()}

${NATIONAL_VALUES_MD}

${RADIO_NOTATION_MD}

## Conventions
- Name steps "N short phase" ("1 Desk open (SB)"); keep the UML participants the same in every step
  ("TR1 (OBU)", RBC1, Interlocking).
- Show confidence false until the first balise group gives the position; afterwards it grows with
  distance and resets at each balise group.
- Packets 42 / 80 / 131 / 138 / 139 can be stored on balise groups (set_balise_packets); when the RBC
  sends them, write them in the UML as packets of the radio message (notation above).
- Trains carry their length (drawn to scale: a 30 m loco is shorter than a 200 m train).
- No RBC (L0 / L1): the Interlocking box goes on the row above the layout: add_shapes place {park: true}.
- export_drawing drawio: while result.truncated, fetch the next part with offset = nextOffset and join.
`;

const SOM = 'Start of Mission L2';
const somExample: SkillCall[] = [
  { tool: 'apply_railway_script', input: { data: L2_LINE_SCRIPT } },
  { tool: 'recompute_balise_data', input: { create: [5, 21, 27], apply: true } },
  IXL_BLOCK,
  { tool: 'create_scenario', input: { name: SOM, description: 'SUBSET-026 Start of Mission, position unknown' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 21.3, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SB', level: '2', confidence: false, message: 'Driver ID and Level 2 entered; position invalid' } },
  { tool: 'add_scenario_step', input: { scenario: SOM, name: '1 Desk open (SB)', uml: U('T -> T: desk opened, driver ID, level 2'), text: 'Train in **SB**, no LRBG stored.\n\n**Expected:** TS1 occupied (axle counter), no MA, no session.' } },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SB', level: '2', confidence: false, message: 'SoM position report: position unknown' } },
  {
    tool: 'add_scenario_step',
    input: { scenario: SOM, name: '2 Session, SoM position report', uml: U('T -> R: M155 Initiation of communication session\nR -> T: M32 Configuration determination\nT -> R: M159 Session established\nT -> R: M157 SoM position report (unknown)'), text: '**Expected:** session established with RBC1; RBC learns the position is unknown.' },
  },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SB', level: '2', confidence: false, message: 'Train accepted by RBC1 (M41)' } },
  { tool: 'add_scenario_step', input: { scenario: SOM, name: '3 Train data, train accepted', uml: U('T -> R: M129 Validated train data\nR -> T: M8 Acknowledgement of train data\nR -> T: M41 Train accepted'), text: '**Expected:** train accepted; still no MA.' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 21.6, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SR', level: '2', confidence: false, speedKmh: 30, permittedKmh: 40, message: 'SR authorised (M2): drive on sight to the next balise group' } },
  { tool: 'add_scenario_step', input: { scenario: SOM, name: '4 Start: SR', uml: U('T -> R: M132 MA request\nR -> T: M2 SR authorisation'), text: '**Expected:** mode **SR**, ceiling 40 km/h, no EoA shown.' } },
  { tool: 'routes', input: { action: 'set', id: 'R2' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 22.95, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R2'], mode: 'FS', level: '2', speedKmh: 40, message: 'Position known (LRBG BG2), MA to MB5 (M3)' } },
  { tool: 'add_scenario_step', input: { scenario: SOM, name: '5 BG2 passed: FS', uml: U('T -> R: M136 Position report (LRBG BG2)\nI -> R: route R2 set\nR -> T: M3 MA (EoA MB5)'), text: '**Expected:** confidence interval from BG2, FS with MA to MB5, TS2 reserved.' } },
  { tool: 'check_layout', input: {} },
  { tool: 'check_drawing', input: {} },
  { tool: 'export_drawing', input: { format: 'png' } },
  { tool: 'export_scenario', input: { scenario: SOM, format: 'html' } },
];

/** Joining and splitting: a 30 m loco (TR2) joins the standing train TR1 in OS, one consist, then splits. */
const JOIN = 'Joining and splitting';
const JOIN_SCRIPT = { ...L2_LINE_SCRIPT, name: 'Joining', trains: [{ ...L2_LINE_SCRIPT.trains[0], at: 23.8 }, { id: 'TR2', track: 'T1', at: 22.4, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 30, maxSpeed: 100 }] };
const joinExample: SkillCall[] = [
  { tool: 'apply_railway_script', input: { data: JOIN_SCRIPT } },
  { tool: 'recompute_balise_data', input: { create: [5, 21, 27], apply: true } },
  IXL_BLOCK,
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 23.8, follow: true }, { id: 'TR2', at: 22.4, follow: true }] } },
  { tool: 'create_scenario', input: { name: JOIN, description: 'SUBSET-026 joining (OS) and splitting: TR2 joins TR1' } },
  { tool: 'routes', input: { action: 'set', id: 'R2' } },
  { tool: 'show_etcs_state', input: { train: 'TR2', routes: ['R2'], mode: 'OS', level: '2', speedKmh: 20, modeProfile: { mode: 'OS', from: 'MB3', lengthM: 1000, speedKmh: 30 }, trains: [{ train: 'TR1', mode: 'SB', label: 'standing in TS2' }], message: 'OS MA to MB5 (M3 + P80): join TR1' } },
  { tool: 'add_scenario_step', input: { scenario: JOIN, name: '1 TR2 approaches in OS', uml: U('I -> R: route R2 set (TS2 occupied by TR1)\nR -> T: M3 MA + P15 + P80 (mode profile OS)'), text: 'TR2 runs on sight into the occupied TS2.\n\n**Expected:** TS2 stays occupied (keptOccupied), TR2 in **OS**, 30 km/h.' } },
  { tool: 'set_states', input: { items: [{ id: 'TR2', at: 23.6, follow: true, coupledTo: 'TR1' }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R2'], mode: 'FS', level: '2', speedKmh: 0, trains: [{ train: 'TR2', mode: 'SL', label: 'joined, rear cab sleeping' }], message: 'Joined: new train data 230 m (M129)' } },
  { tool: 'add_scenario_step', input: { scenario: JOIN, name: '2 Coupled: one consist', uml: U('T -> T: TR2 coupled, its cab to SL\nT -> R: M129 Validated train data (230 m)\nR -> T: M8 Acknowledgement of train data'), text: 'TR2 drove up to TR1 and coupled (one consist, label TR1+TR2).\n\n**Expected:** one train of 230 m, TR2 in **SL**.' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 24.6, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R2'], mode: 'FS', level: '2', speedKmh: 60, trains: [{ train: 'TR2', mode: 'SL' }], message: 'Joined train runs: one MA (M3)' } },
  { tool: 'add_scenario_step', input: { scenario: JOIN, name: '3 Joined train runs', uml: U('T -> R: M136 Position report\nR -> T: M3 MA (EoA MB5)'), text: 'Moving TR1 moves the coupled TR2 with it (follow occupies under both).\n\n**Expected:** TS2 occupied under the consist, one MA.' } },
  { tool: 'set_states', input: { items: [{ id: 'TR2', coupledTo: '' }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SB', level: '2', trains: [{ train: 'TR2', mode: 'SB', label: 'own Start of Mission' }], message: 'Split: new train data per part, then Start of Mission' } },
  { tool: 'add_scenario_step', input: { scenario: JOIN, name: '4 Splitting', uml: U('T -> T: uncoupled; each part SB\nT -> R: M129 Validated train data (200 m)\nT -> R: M150 End of Mission (TR2 part)'), text: 'coupledTo "" splits the consist: each part has its own label again.\n\n**Expected:** two trains, each in **SB**, own Start of Mission.' } },
  { tool: 'check_layout', input: {} },
  { tool: 'check_drawing', input: {} },
];

/** Change of cab: arrival in FS, cab A closed, the train turned round (front = old rear), MA in the reverse direction. */
const CAB = 'Change of cab';
const CAB_SCRIPT = {
  ...L2_LINE_SCRIPT,
  name: 'Change of cab',
  signals: [...L2_LINE_SCRIPT.signals, { id: 'MB2', track: 'T1', at: 21.1, direction: 'reverse', type: 'markerBoard' }, { id: 'MB4', track: 'T1', at: 22.95, direction: 'reverse', type: 'markerBoard' }],
  routes: [...L2_LINE_SCRIPT.routes, { id: 'R4', from: 'MB4', to: 'MB2' }],
};
const cabExample: SkillCall[] = [
  { tool: 'apply_railway_script', input: { data: CAB_SCRIPT } },
  { tool: 'recompute_balise_data', input: { create: [5, 21, 27], apply: true } },
  IXL_BLOCK,
  { tool: 'create_scenario', input: { name: CAB, description: 'SUBSET-026 change of cab in Level 2' } },
  { tool: 'routes', input: { action: 'set', id: 'R1' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 22.9, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R1'], mode: 'FS', level: '2', speedKmh: 0, message: 'Standstill at MB3 (FS)' } },
  { tool: 'add_scenario_step', input: { scenario: CAB, name: '1 Arrival (FS)', uml: U('R -> T: M3 MA (EoA MB3)\nT -> R: M136 Position report (standstill)'), text: '**Expected:** TR1 at standstill in front of MB3, TS1 occupied.' } },
  { tool: 'routes', input: { action: 'release', id: 'R1' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', direction: 'reverse' }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SB', level: '2', message: 'Cab A closed, cab B opened: driver ID; position valid (orientation reversed)' } },
  { tool: 'add_scenario_step', input: { scenario: CAB, name: '2 Cab B opened (SB)', uml: U('T -> R: M150 End of Mission (cab A)\nT -> T: cab B opened, driver ID\nT -> R: M157 SoM position report (valid, reversed)'), text: 'set_states direction reverse turns TR1 where it stands: the front is the old rear end.\n\n**Expected:** TS1 stays occupied (keptOccupied on release), arrow ◀.' } },
  { tool: 'routes', input: { action: 'set', id: 'R4' } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R4'], mode: 'FS', level: '2', speedKmh: 0, message: 'MA in the reverse direction to MB2 (M3)' } },
  { tool: 'add_scenario_step', input: { scenario: CAB, name: '3 MA in the reverse direction', uml: U('I -> R: route R4 set (MB4 to MB2)\nR -> T: M3 MA (EoA MB2)'), text: '**Expected:** FS, MA arrow to the left (EoA MB2 ← MA).' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 21.8, follow: true }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R4'], mode: 'FS', level: '2', speedKmh: 60, message: 'Running back in FS' } },
  { tool: 'add_scenario_step', input: { scenario: CAB, name: '4 Running back', uml: U('T -> R: M136 Position report'), text: '**Expected:** sections behind the train freed, TR1 in **FS** towards MB2.' } },
  { tool: 'check_layout', input: {} },
  { tool: 'check_drawing', input: {} },
];

export const ETCS_SKILLS: Skill[] = [
  {
    name: 'etcs-l2-section',
    title: 'Draw an ETCS Level 2 section',
    description: 'Draw an ETCS Level 2 line section: marker boards, axle counters, balise groups with packets (linking, gradients, speed profile), RBC and interlocking, speed boards, km posts; check the speed profile.',
    args: [
      { name: 'km', description: 'Km range, e.g. 20.0-26.0.' },
      { name: 'block', description: 'Block length / number of marker boards.' },
      { name: 'speeds', description: 'Line speed, speed restrictions, gradients.' },
      { name: 'rbc', description: 'RBC id / NID_C / NID_RBC.' },
    ],
    body: L2_BODY,
    example: [
      { tool: 'apply_railway_script', input: { data: L2_LINE_SCRIPT } },
      { tool: 'recompute_balise_data', input: { create: [5, 21, 27], apply: true } },
      {
        tool: 'place_on_track',
        input: {
          items: [
            { id: 'KM22', type: 'kmPost', track: 'T1', at: 22.5 },
            { id: 'KM24', type: 'kmPost', track: 'T1', at: 24.5 },
            { id: 'V160', type: 'speedBoard', track: 'T1', at: 20.3, label: '160', side: 'below' },
            { id: 'V120', type: 'speedBoard', track: 'T1', at: 21.05, label: '120', side: 'below' },
          ],
        },
      },
      IXL_BLOCK,
      { tool: 'get_balise_data', input: { group: 'BG1' } },
      { tool: 'get_speed_profile', input: { routes: ['R1', 'R2'] } },
      { tool: 'check_drawing', input: {} },
      { tool: 'check_layout', input: {} },
      { tool: 'export_drawing', input: { format: 'png' } },
    ],
    verify: '5. get_speed_profile: EoA at the last marker board, SvL at the end of the overlap; get_balise_data shows no validation problems.',
  },
  {
    name: 'etcs-train-movement-scenario',
    title: 'ETCS train movement scenario',
    description: 'Scenario of a train running under ETCS: per step occupancy, aspects / routes, balise groups passed, position confidence, MA with EoA / SvL and braking curves, DMI; one PNG per step.',
    args: [
      { name: 'route', description: 'Routes / km range the train runs over.' },
      { name: 'train', description: 'Train id, length, max speed, ETCS level.' },
      { name: 'steps', description: 'Number of steps or the moments to show.' },
    ],
    body: MOVEMENT_BODY,
    example: movementExample,
    verify: '5. list_scenarios: every step has a drawing, text and UML; the overlay (confidence, MA, DMI) changes from step to step.',
  },
  {
    name: 'subset026-procedure-scenario',
    title: 'SUBSET-026 procedure scenario',
    description: 'Draw a SUBSET-026 chapter 5 procedure (Start of Mission, End of Mission, shunting, override, SR / OS / UN, level transition, RBC handover, trip / post trip, reversing, joining / splitting, sleeping, LS, emergency stop) as a scenario with modes, levels, messages, MA, position confidence and DMI per step.',
    args: [
      { name: 'procedure', description: 'Procedure name, e.g. "Start of Mission" or "Level transition L1 to L2".', required: true },
      { name: 'level', description: 'ETCS level(s) involved.' },
      { name: 'variant', description: 'Variant, e.g. position unknown / valid, transition with or without announcement.' },
    ],
    body: PROCEDURE_BODY,
    exampleNote: 'Worked example: Start of Mission in Level 2 with unknown position. For Level transition L1 to L2 use the same line with S1 (main) instead of MB1, train etcsLevel "1" and on BG2: set_balise_packets {"group": "BG2", "mode": "append", "packets": [{"nid": 41, "vars": {"Q_DIR": 1, "Q_SCALE": 1, "D_LEVELTR": 150, "M_LEVELTR": 3, "L_ACKLEVELTR": 500}}]}.',
    example: somExample,
    moreExamples: [
      { title: 'Joining and splitting', note: 'Two trains; the joining loco drives up and couples in one item ({id, at, follow, coupledTo}); afterwards moving one vehicle moves the whole consist; coupledTo "" splits.', calls: joinExample },
      { title: 'Change of cab', note: 'Turn the train with set_states direction "reverse" (front = old rear end); the MA in the reverse direction needs reverse marker boards and a route between them.', calls: cabExample },
    ],
    verify: '5. Each step: the DMI mode / level and the UML messages match the phase; confidence false until the first balise group.',
  },
];

export const LEVEL_TRANSITION_PACKET: SkillCall = {
  tool: 'set_balise_packets',
  input: { group: 'BG2', mode: 'append', packets: [{ nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 150, M_LEVELTR: 3, L_ACKLEVELTR: 500 } }] },
};
