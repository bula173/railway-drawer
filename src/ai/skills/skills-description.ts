/**
 * @file skills-description.ts
 * @brief The skill scenario-from-description: a free-text scenario description (Polish or English)
 *        -> layout, train and an animated Scenarios-tool scenario. It routes to the detailed skills
 *        (subset026-procedure-scenario, etcs-train-movement-scenario, build-scenario) instead of
 *        repeating them. Used by the MCP prompt and by the in-app "Scenario from Description…"
 *        dialog (scenario-from-description.ts). Markdown without backticks; the example is run
 *        headless by skills.test.ts.
 */
import type { Skill, SkillCall } from './types';

/** The worked example's description (the user's own words in the feature request). */
export const DESCRIPTION_EXAMPLE = 'Pociąg TR1 rusza ze stacji A w SR, mija BG1, dostaje MA od RBC do S4, przejście L1→L2 na km 12.3.';

/** Station A (km 10.0) to the Level 2 area: S2 / S4 main signals in Level 1, border L1/L2 at km 12.3, MB6 in Level 2. */
export const TRANSITION_SCRIPT = {
  name: 'Station A - level transition L1/L2',
  page: { scale: 0.25 },
  tracks: [{ id: 'T1', startKm: 10.0, endKm: 16.0, speedLimit: 160 }],
  signals: [
    { id: 'S2', track: 'T1', at: 11.0, direction: 'nominal', type: 'main' },
    { id: 'S4', track: 'T1', at: 13.0, direction: 'nominal', type: 'main' },
    { id: 'MB6', track: 'T1', at: 15.0, direction: 'nominal', type: 'markerBoard' },
  ],
  axleCounters: [
    { id: 'AC0', track: 'T1', at: 10.2 },
    { id: 'AC1', track: 'T1', at: 11.0 },
    { id: 'AC2', track: 'T1', at: 13.0 },
    { id: 'AC3', track: 'T1', at: 15.0 },
  ],
  sections: [
    { id: 'TSA', track: 'T1', from: 10.0, to: 'AC0' },
    { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' },
    { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2' },
    { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' },
    { id: 'TS3', track: 'T1', from: 'AC3', to: 16.0 },
  ],
  baliseGroups: [
    { id: 'BG1', track: 'T1', at: 10.7, direction: 'nominal', nidC: 353, nidBg: 201, balises: 2 },
    { id: 'BG2', track: 'T1', at: 11.9, direction: 'nominal', nidC: 353, nidBg: 202, balises: 2 },
    { id: 'BG3', track: 'T1', at: 14.85, direction: 'nominal', nidC: 353, nidBg: 203, balises: 2 },
  ],
  rbcs: [{ id: 'RBC1', nidC: 353, nidRbc: 1 }],
  trains: [{ id: 'TR1', track: 'T1', at: 10.4, direction: 'nominal', etcsLevel: '1', rbc: 'RBC1', length: 200, maxSpeed: 160 }],
  routes: [
    { id: 'R1', from: 'S2', to: 'S4' },
    { id: 'R2', from: 'S4', to: 'MB6' },
  ],
};

const SCN = 'TR1 Station A - L1/L2';
const U = (body: string): string => `@startuml\nparticipant "TR1 (OBU)" as T\nparticipant RBC1 as R\nparticipant Interlocking as I\n${body}\n@enduml`;

const example: SkillCall[] = [
  { tool: 'list_templates', input: { query: 'przejście poziomu L1 L2', limit: 5 } },
  { tool: 'apply_railway_script', input: { data: TRANSITION_SCRIPT } },
  { tool: 'recompute_balise_data', input: { create: [5, 21, 27], apply: true } },
  { tool: 'set_balise_packets', input: { group: 'BG2', mode: 'append', packets: [{ nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 400, M_LEVELTR: 3, L_ACKLEVELTR: 500 } }] } },
  { tool: 'create_scenario', input: { name: SCN, description: DESCRIPTION_EXAMPLE } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 10.4 }, { id: 'TSA', state: 'occupied' }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SR', level: '1', confidence: false, speedKmh: 0, permittedKmh: 40, message: 'Start w SR: jazda na widoczność' } },
  { tool: 'add_scenario_step', input: { scenario: SCN, name: '1 Start w SR (stacja A)', uml: U('T -> T: Start, tryb SR, poziom 1'), text: 'TR1 stoi na stacji A w trybie **SR**, pozycja nieznana.\n\n**Expected:** TSA zajęty, brak MA, brak przedziału ufności.' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 10.8 }, { id: 'TS0', state: 'occupied' }, { id: 'TSA', state: '' }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', mode: 'SR', level: '1', speedKmh: 30, permittedKmh: 40, message: 'LRBG BG1: pozycja znana; sesja z RBC1' } },
  {
    tool: 'add_scenario_step',
    input: { scenario: SCN, name: '2 Mija BG1', uml: U('T -> R: M155 Initiation of communication session\nR -> T: M32 Configuration determination\nT -> R: M159 Session established\nT -> R: M136 Position report (LRBG BG1)'), text: 'TR1 mija **BG1**: pozycja znana, sesja z RBC1 (pakiet 42).\n\n**Expected:** LRBG = BG1, przedział ufności od BG1, TS0 zajęty.' },
  },
  { tool: 'routes', input: { action: 'set', id: 'R1' } },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 11.95 }, { id: 'TS1', state: 'occupied' }, { id: 'TS0', state: '' }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R1'], mode: 'FS', level: '1', speedKmh: 80, message: 'MA od RBC1 do S4 (M3); przejście na L2 na km 12.3 (P41)' } },
  {
    tool: 'add_scenario_step',
    input: { scenario: SCN, name: '3 MA od RBC do S4', uml: U('I -> R: przebieg R1 ustawiony\nR -> T: M3 MA (EoA S4)\nT -> T: BG2: P41 przejście na L2 na km 12.3'), text: 'BG2 zapowiada przejście na **L2** na km 12.3; RBC1 daje MA do **S4**.\n\n**Expected:** EoA S4, tryb FS, TS1 zajęty.' },
  },
  { tool: 'set_states', input: { items: [{ id: 'TR1', at: 12.4 }] } },
  { tool: 'show_etcs_state', input: { train: 'TR1', routes: ['R1'], mode: 'FS', level: '2', speedKmh: 100, message: 'Poziom 2 od km 12.3' } },
  { tool: 'add_scenario_step', input: { scenario: SCN, name: '4 Przejście L1→L2 (km 12.3)', uml: U('T -> R: M136 Position report (level 2)\nR -> T: M3 MA (EoA S4)'), text: 'Czoło TR1 mija granicę km 12.3: poziom **2**.\n\n**Expected:** DMI: L2, FS, EoA S4.' } },
  { tool: 'check_drawing', input: {} },
  { tool: 'check_layout', input: {} },
  { tool: 'list_scenarios', input: { includeContent: true } },
  { tool: 'view_scenario', input: { scenario: SCN, step: 1 } },
  { tool: 'export_drawing', input: { format: 'png' } },
];

const BODY = `
## What you get
The layout of the description (tracks, signals, balise groups, axle counters, sections, RBC /
interlocking when named), the train, routes and ONE scenario in the Scenarios tool whose steps play
as an animation in the scenario view (occupancy, aspects, routes, train position, ETCS overlay with
MA / EoA / SvL, confidence and the DMI box with mode and level).

## 1. Read the description (no tools yet)
- Write down every named object and keep its id exactly as written: trains (TR1), stations
  ("stacja A"), signals (S4), marker boards (MB6), balise groups (BG1), RBC, km values (km 12.3,
  "12+300"), modes (SR, FS, OS, SH, SB, TR, PT), levels (L0 / L1 / L2 / L3, "przejście L1→L2" =
  level transition L1 to L2), messages (MA, M3, M136).
- Put the events in order: each event = one step (4 to 8 steps). A missing object that the story
  needs (a signal for the EoA, a balise group to announce the transition, a section for occupancy)
  is added with a railway id and named in your final reply.
- Pick the detailed skill and call get_skill {name} once: a SUBSET-026 procedure (Start of
  Mission, level transition, handover, trip, shunting, override ...) = subset026-procedure-scenario;
  an ETCS run with MA / balises / confidence = etcs-train-movement-scenario; an interlocking
  movement without ETCS (routes, signals, points) = build-scenario. Follow its conventions.

## 2. Layout
1. list_templates with the description's own words; when a template fits, insert_template (mode
   newTab unless asked to draw into the current tab) and adapt ids with apply_railway_script.
2. Otherwise apply_railway_script with the whole layout: one track per line / station track, km
   range covering every km of the description with 0.5 km margin, page.scale 0.25 for 4 to 8 km;
   signals on the right side of travel; axle counters at the signals and sections covering every
   track; the balise group of a main signal 0–50 m in rear of it (rule bg-signal-distance; the app
   draws the signal clear of the group's frame), other groups clear of signals; rbcs and the train (trains: track, at,
   direction, etcsLevel, rbc, length, maxSpeed); routes signal to signal for every MA.
3. ETCS: recompute_balise_data {create: [5, 21, 27], apply: true}; set_balise_packets (mode
   append) for packet 41 (level transition: D_LEVELTR = distance from the group to the border, M_LEVELTR
   3 = Level 2) or 131 (RBC handover).

## 3. Scenario (one step per event)
1. create_scenario {name, description: the user's description}.
2. Per step, in this order: routes {action: "set", id} when an MA is given or extended;
   set_states {items: [train at km, sections occupied / free / reserved, aspects]} (incremental, ""
   resets one object); show_etcs_state {train, routes (omit for no MA), mode, level, confidence
   (false while the position is unknown), speedKmh, permittedKmh, message for the DMI};
   add_scenario_step {scenario, name "N short event", uml (OBU / RBC / Interlocking messages with
   numbers), text ending with "**Expected:** ..."}.
3. Text, step names and DMI messages in the language of the description (or the one asked for).

## 4. Check and show
1. check_drawing (0 errors) and check_layout (0 issues; fix and run again).
2. list_scenarios {includeContent: true}: every step has a drawing, UML and text.
3. view_scenario {scenario, step: 1}: the user sees the animation (Play in the view).
4. export_drawing png (and export_scenario html when asked) and look at it.
5. Reply in the description's language: what was drawn, the steps, every assumption.
`;

export const DESCRIPTION_SKILLS: Skill[] = [
  {
    name: 'scenario-from-description',
    title: 'Scenario from a description',
    description:
      'Turn a pasted free-text scenario description (Polish or English, e.g. "TR1 starts in SR at station A, passes BG1, gets an MA to S4, level transition L1 to L2 at km 12.3") into the layout, the train and an animated scenario with occupancy, aspects, routes, train position and the ETCS overlay per step.',
    args: [
      { name: 'description', description: 'The scenario as free text (Polish or English).', required: true },
      { name: 'language', description: 'Language of step names, texts and DMI messages (default: that of the description).' },
    ],
    body: BODY,
    exampleNote: `Description: "${DESCRIPTION_EXAMPLE}"`,
    example,
    verify: '5. view_scenario shows step 1; each step changes the train position or the DMI (mode / level / MA) of the description.',
  },
];
