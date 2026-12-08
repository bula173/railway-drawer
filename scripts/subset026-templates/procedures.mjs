/**
 * @file procedures.mjs
 * @brief The SUBSET-026 chapter 5 procedures of the built-in "ETCS – SUBSET-026 rozdz. 5" templates
 *        (docs/architecture/templates.md): per procedure a Railway Script layout and the AI / MCP tool calls
 *        that draw its scenario (steps with states, ETCS overlay, UML and text). Written in the S026 MCP
 *        round 3 from the served skill subset026-procedure-scenario, the etcs-glossary / lessons resources
 *        and the tool descriptions; replayed by build.s026.ts through the headless tool core.
 *        Calls that only make sense in a browser tab (tabs, PNG / HTML exports) are skipped by the builder.
 */

// ---------- layouts (Railway Script data) ----------
const AC = (id, at, track = 'T1') => ({ id, track, at });
const BG = (id, at, nidBg, track = 'T1', direction = 'nominal') => ({ id, track, at, direction, nidC: 353, nidBg, balises: 2 });
const SIG = (id, at, type, direction = 'nominal', track = 'T1') => ({ id, track, at, direction, type });

// Level 2 line: MB1 21, MB3 23, MB5 25 (worked example)
function l2Line(o = {}) {
  const d = {
    name: o.name || 'ETCS L2 line', page: { scale: 0.25 },
    tracks: [{ id: 'T1', startKm: 20, endKm: 26, speedLimit: 160, gradient: '20.000:+3; 23.000:-5' }],
    signals: [SIG('MB1', 21, 'markerBoard'), SIG('MB3', 23, 'markerBoard'), SIG('MB5', 25, 'markerBoard'), ...(o.signals || [])],
    axleCounters: [AC('AC0', 20.2), AC('AC1', 21), AC('AC2', 23), AC('AC3', 25)],
    sections: [
      { id: 'TSA', track: 'T1', from: 20, to: 'AC0' }, { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' },
      { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2', speedLimit: 120 }, { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' },
      { id: 'TS3', track: 'T1', from: 'AC3', to: 26 },
    ],
    baliseGroups: [BG('BG1', 20.7, 101), BG('BG2', 22.85, 102), BG('BG3', 24.85, 103)],
    rbcs: [{ id: 'RBC1', nidC: 353, nidRbc: 1 }, ...(o.rbcs || [])],
    trains: o.trains || [{ id: 'TR1', track: 'T1', at: 20.6, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }],
    routes: [{ id: 'R1', from: 'MB1', to: 'MB3' }, { id: 'R2', from: 'MB3', to: 'MB5' }, ...(o.routes || [])],
  };
  if (o.borders) d.borders = o.borders;
  return d;
}

// Level 1 (or L0) line with main signals S1 21, S3 23, S5 25, S7 26
function l1Line(o = {}) {
  const level = o.level || '1';
  const bgs = o.baliseGroups || [BG('BG1', 20.97, 201), BG('BG2', 22.97, 202), BG('BG3', 24.97, 203), BG('BG4', 25.97, 204)];
  const d = {
    name: o.name || 'ETCS L1 line', page: { scale: 0.25 },
    tracks: [{ id: 'T1', startKm: 20, endKm: 26.5, speedLimit: 160, gradient: '20.000:+2; 23.500:-4' }],
    signals: [SIG('S1', 21, 'main'), SIG('S3', 23, 'main'), SIG('S5', 25, 'main'), SIG('S7', 26, 'main'), ...(o.signals || [])],
    axleCounters: [AC('AC0', 20.2), AC('AC1', 21), AC('AC2', 23), AC('AC3', 25), AC('AC4', 26)],
    sections: [
      { id: 'TSA', track: 'T1', from: 20, to: 'AC0' }, { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' },
      { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2', speedLimit: 120 }, { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' },
      { id: 'TS3', track: 'T1', from: 'AC3', to: 'AC4' }, { id: 'TS4', track: 'T1', from: 'AC4', to: 26.5 },
    ],
    baliseGroups: bgs,
    trains: o.trains || [{ id: 'TR1', track: 'T1', at: 20.6, direction: 'nominal', etcsLevel: level, length: 200, maxSpeed: 160 }],
    routes: [{ id: 'R1', from: 'S1', to: 'S3' }, { id: 'R2', from: 'S3', to: 'S5' }, { id: 'R3', from: 'S5', to: 'S7' }],
  };
  if (o.rbcs) d.rbcs = o.rbcs;
  if (o.borders) d.borders = o.borders;
  return d;
}

// Station with a siding for shunting (scale 0.5)
function sidingLayout(o = {}) {
  return {
    name: o.name || 'L2 station with siding', page: { scale: 0.5 },
    tracks: [
      { id: 'T1', startKm: 20, endKm: 23.4, speedLimit: 100, points: [{ id: 'W1', at: 21.1, to: 'T2', hand: 'right' }] },
      { id: 'T2', kind: 'siding', startKm: 21.1, endKm: 22.4, speedLimit: 30, bufferStops: ['end'] },
    ],
    signals: [SIG('MB1', 20.6, 'markerBoard'), SIG('SH1', 20.9, 'shunting'), SIG('MB3', 22.6, 'markerBoard'), SIG('SH2', 22.2, 'shunting', 'nominal', 'T2')],
    axleCounters: [AC('AC0', 20.2), AC('AC1', 20.6), AC('AC2', 20.9), AC('AC3', 21.3), AC('AC4', 22.6), AC('AC5', 21.3, 'T2')],
    sections: [
      { id: 'TSA', track: 'T1', from: 20, to: 'AC0' }, { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' },
      { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2' }, { id: 'TSW', track: 'T1', from: 'AC2', to: 'AC3' },
      { id: 'TS2', track: 'T1', from: 'AC3', to: 'AC4' }, { id: 'TS3', track: 'T1', from: 'AC4', to: 23.4 },
      { id: 'TSWb', track: 'T2', from: 21.1, to: 'AC5' }, { id: 'TS4', track: 'T2', from: 'AC5', to: 22.4 },
    ],
    baliseGroups: [BG('BG1', 20.5, 301), BG('BG2', 22.45, 302), BG('BG4', 21.6, 304, 'T2')],
    rbcs: [{ id: 'RBC1', nidC: 353, nidRbc: 1 }],
    trains: [{ id: 'TR1', track: 'T1', at: 20.45, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 120, maxSpeed: 120 }],
    routes: [
      { id: 'R1', from: 'MB1', to: 'MB3' }, { id: 'R0', from: 'MB1', to: 'SH1' },
      { id: 'RS1', from: 'SH1', to: 'SH2', via: { W1: 'reverse' } },
    ],
  };
}

// ---------- step builder ----------
const UML_L2 = ['participant "TR1 (OBU)" as T', 'participant RBC1 as R', 'participant Interlocking as I'];
const UML_L1 = ['actor Driver as D', 'participant "TR1 (OBU)" as T', 'participant "Balise group" as B', 'participant Interlocking as I'];

function proc(nn, slug, title, script, setup, parts, umlHead, steps) {
  const scen = title;
  const calls = [];
  calls.push({ tool: 'tabs', input: { action: 'new', name: `${nn} ${title}` } });
  calls.push({ tool: 'apply_railway_script', input: { data: script } });
  calls.push({ tool: 'recompute_balise_data', input: { create: parts.create || [5, 21, 27], apply: true } });
  for (const s of setup) calls.push(s);
  calls.push({ tool: 'check_drawing', input: {} });
  calls.push({ tool: 'create_scenario', input: { name: scen, description: `SUBSET-026 ${title}` } });
  steps.forEach((st, k) => {
    const n = k + 1;
    if (st.pre) for (const c of st.pre) calls.push(c);
    if (st.routes) for (const r of st.routes) calls.push({ tool: 'routes', input: { action: 'set', id: r } });
    if (st.states) calls.push({ tool: 'set_states', input: { items: st.states } });
    calls.push({ tool: 'show_etcs_state', input: { train: 'TR1', ...st.etcs } });
    const uml = ['@startuml', ...umlHead, ...st.uml, '@enduml'].join('\n');
    calls.push({ tool: 'add_scenario_step', input: { scenario: scen, name: `${n} ${st.name}`, uml, text: st.text } });
    calls.push({ tool: 'check_layout', input: {} });
    calls.push({ tool: 'export_drawing', input: { format: 'png' }, png: `step-${String(n).padStart(2, '0')}.png` });
  });
  calls.push({ tool: 'check_drawing', input: {} });
  calls.push({ tool: 'check_layout', input: {}, final: true });
  calls.push({ tool: 'get_drawing', input: { includeScript: false, maxCells: 5 } });
  calls.push({ tool: 'export_scenario', input: { scenario: scen, format: 'html', returnContent: true }, saveContent: 'scenario.html' });
  calls.push({ tool: 'export_drawing', input: { format: 'drawio' }, drawio: 'scenario.drawio' });
  return { key: nn, dir: `${nn}-${slug}`, title, calls };
}

const ixlRbc = (extraEdges = []) => ({ tool: 'add_shapes', input: { shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { rightOf: 'RBC1', gap: 200 } }], edges: [{ from: 'RBC1', to: 'ixl', preset: 'bidirectional', label: 'RBC–IXL' }, { from: 'RBC1', to: 'TR1', preset: 'radio' }, ...extraEdges] } });
const ixlPark = { tool: 'add_shapes', input: { shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { park: true } }] } };
const pk = (group, packets) => ({ tool: 'set_balise_packets', input: { group, mode: 'append', packets } });
const mv = (at, extra = {}) => ({ id: 'TR1', at, follow: true, ...extra });
const R = (s) => [{ rbc: 'RBC1', session: s }];
const T = (s, e) => `${s}\n\n**Expected:** ${e}`;

export const procs = [];

// 01 SoM L2 valid
procs.push(proc('01', 'som-l2-valid', 'Start of Mission L2 valid position', l2Line({ trains: [{ id: 'TR1', track: 'T1', at: 20.95, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }] }), [ixlRbc()], {}, UML_L2, [
  { name: 'Desk open (SB)', states: [mv(20.95)], etcs: { mode: 'SB', level: '2', lastBalise: 'BG1', message: 'Desk open, driver ID, Level 2; stored LRBG BG1 valid', radio: R('none') },
    uml: ['T -> T: desk opened, driver ID, level 2 confirmed', 'T -> T: stored position valid (LRBG BG1)'], text: T('Train at standstill in rear of MB1 in **SB**, Level 2. The position stored at the last End of Mission is valid (LRBG BG1).', 'TS0 occupied, no MA, no radio session; confidence from BG1.') },
  { name: 'Session, SoM position report valid', etcs: { mode: 'SB', level: '2', lastBalise: 'BG1', message: 'Session established with RBC1; SoM position valid (M43)', radio: R('open') },
    uml: ['T -> R: M155 Initiation of communication session', 'R -> T: M32 Configuration determination', 'T -> R: M159 Session established', 'T -> R: M157 SoM position report + P0 (Q_STATUS = valid, LRBG BG1)', 'R -> T: M43 SoM position report confirmed by RBC'], text: T('The OBU opens the session with RBC1 and reports the stored position as valid.', 'session open, RBC1 confirms the position (M43); still SB.') },
  { name: 'Train data, train accepted', etcs: { mode: 'SB', level: '2', lastBalise: 'BG1', message: 'Train data accepted (M8), train accepted (M41)', radio: R('open') },
    uml: ['T -> R: M129 Validated train data + P11', 'R -> T: M8 Acknowledgement of train data', 'R -> T: M41 Train accepted'], text: T('Train data (length 200 m, V max 160 km/h) are validated and sent.', 'train accepted, no MA yet.') },
  { name: 'Start: MA, FS', routes: ['R1'], etcs: { routes: ['R1'], mode: 'FS', level: '2', lastBalise: 'BG1', speedKmh: 0, overlapM: 50, message: 'MA to MB3 (M3); FS', radio: R('open') },
    uml: ['T -> R: M132 MA request', 'R -> I: route request MB1-MB3', 'I -> R: route R1 set and locked', 'R -> T: M3 MA + P15 (EoA MB3) + P21 + P27'], text: T('Driver presses Start. RBC1 requests route R1 from the interlocking and sends the MA.', 'TS1 reserved for R1, EoA MB3, SvL = EoA + 50 m; mode **FS**, braking curves to the EoA.') },
  { name: 'BG2 passed, MA extended', routes: ['R2'], states: [mv(22.95)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, message: 'LRBG BG2; MA extended to MB5 (M3)', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG2)', 'R -> I: route request MB3-MB5', 'I -> R: route R2 set', 'R -> T: M3 MA + P15 (EoA MB5) + P21 + P27'], text: T('The train runs in FS and passes BG2; confidence resets at BG2.', 'TS0 freed, TS1 occupied, TS2 reserved; EoA moves to MB5.') },
]));

// 02 SoM L2 invalid
procs.push(proc('02', 'som-l2-invalid', 'Start of Mission L2 invalid position', l2Line(), [ixlRbc()], {}, UML_L2, [
  { name: 'Desk open (SB), position unknown', states: [mv(20.6)], etcs: { mode: 'SB', level: '2', confidence: false, message: 'Driver ID and Level 2 entered; position invalid', radio: R('none') },
    uml: ['T -> T: desk opened, driver ID, level 2', 'T -> T: no valid stored LRBG'], text: T('Train in **SB**, no valid LRBG stored (moved while switched off).', 'TS0 occupied, no confidence interval, no MA, no session.') },
  { name: 'Session, SoM position report unknown', etcs: { mode: 'SB', level: '2', confidence: false, message: 'Session open; SoM position report: position unknown', radio: R('open') },
    uml: ['T -> R: M155 Initiation of communication session', 'R -> T: M32 Configuration determination', 'T -> R: M159 Session established', 'T -> R: M157 SoM position report + P0 (Q_STATUS = unknown)'], text: T('Session with RBC1; the position is reported unknown.', 'RBC1 knows the train but not its position.') },
  { name: 'Train data, train accepted', etcs: { mode: 'SB', level: '2', confidence: false, message: 'Train accepted by RBC1 (M41)', radio: R('open') },
    uml: ['T -> R: M129 Validated train data + P11', 'R -> T: M8 Acknowledgement of train data', 'R -> T: M41 Train accepted'], text: T('Train data validated.', 'train accepted; no MA because the position is unknown.') },
  { name: 'Start: SR authorised', states: [mv(20.66)], etcs: { mode: 'SR', level: '2', confidence: false, speedKmh: 20, srDistanceM: 1500, message: 'SR authorised (M2, D_SR 1500 m); V_NVSTFF 40 km/h', radio: R('open') },
    uml: ['T -> R: M132 MA request', 'R -> T: M2 SR authorisation (D_SR 1500 m) + P63 (list of balises: BG1, BG2)'], text: T('Driver presses Start; RBC1 answers with SR authorisation.', 'mode **SR**, ceiling V_NVSTFF 40 km/h, SR distance 1500 m, no EoA.') },
  { name: 'BG1 passed: position known, FS', routes: ['R1'], states: [mv(20.9)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 40, overlapM: 50, message: 'Position known (LRBG BG1); MA to MB3 (M3)', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG1, position valid)', 'R -> I: route request MB1-MB3', 'I -> R: route R1 set', 'R -> T: M3 MA + P15 (EoA MB3) + P21 + P27'], text: T('First balise group read: the position becomes known and RBC1 gives a full MA.', 'confidence interval from BG1, mode **FS**, EoA MB3.') },
  { name: 'Running in FS, BG2 passed', routes: ['R2'], states: [mv(23.1)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, message: 'LRBG BG2; MA to MB5', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG2)', 'I -> R: route R2 set', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('Normal running in FS.', 'TS1 released behind, TS2 occupied, EoA MB5.') },
]));

// 03 SoM L1
procs.push(proc('03', 'som-l1', 'Start of Mission L1', l1Line(), [ixlPark], { create: [5, 12, 21, 27] }, UML_L1, [
  { name: 'Desk open (SB), Level 1', states: [mv(20.75)], etcs: { mode: 'SB', level: '1', confidence: false, message: 'Driver ID, Level 1 entered (no radio)' },
    uml: ['D -> T: open desk, driver ID, select Level 1', 'T -> T: position unknown'], text: T('Train in **SB** in rear of S1, Level 1: no RBC session.', 'TS0 occupied, S1 at stop, no MA.') },
  { name: 'Train data entered', etcs: { mode: 'SB', level: '1', confidence: false, message: 'Train data entered and validated (no RBC)' },
    uml: ['D -> T: enter train data (L 200 m, V max 160)', 'T -> T: train data valid'], text: T('Train data are entered on the DMI only (no RBC in Level 1).', 'still SB, no MA.') },
  { name: 'Start: SR', routes: ['R1'], states: [mv(20.8)], etcs: { mode: 'SR', level: '1', confidence: false, speedKmh: 20, message: 'Start: SR acknowledged; V_NVSTFF 40 km/h' },
    uml: ['D -> T: Start', 'T -> D: acknowledge SR', 'I -> I: route R1 set, S1 proceed'], text: T('Driver presses Start and acknowledges SR. The interlocking has set R1; S1 shows proceed.', 'mode **SR**, ceiling 40 km/h; S1 proceed (signal ahead already clear).') },
  { name: 'BG1 at S1: P12, FS', states: [mv(21.15)], etcs: { routes: ['R1'], mode: 'FS', level: '1', speedKmh: 40, overlapM: 50, message: 'Level 1 MA (P12) from BG1; FS' },
    uml: ['B -> T: BG1 P12 (L1 MA to S3) + P21 + P27 + P5', 'T -> D: FS'], text: T('BG1 at S1 is read: Level 1 MA to S3 with gradient and speed profile; S1 passed and back to stop.', 'mode **FS**, EoA S3, confidence from BG1.') },
  { name: 'BG2 at S3: MA extended', routes: ['R2'], states: [mv(23.15)], etcs: { routes: ['R2'], mode: 'FS', level: '1', speedKmh: 110, overlapM: 50, message: 'P12 from BG2: MA extended to S5' },
    uml: ['I -> I: route R2 set, S3 proceed', 'B -> T: BG2 P12 (L1 MA to S5) + P21 + P27 + P5'], text: T('S3 showed proceed; BG2 gives the MA to S5. S3 is back to stop behind the train.', 'TS1 freed, TS2 occupied, EoA S5.') },
]));

// 04 SoM L0
procs.push(proc('04', 'som-l0', 'Start of Mission L0', l1Line({ level: '0', name: 'Unfitted line (L0) to L1',
  baliseGroups: [BG('BG3', 24.4, 203), BG('BG4', 24.97, 204), BG('BG5', 25.97, 205)],
  borders: [{ id: 'LB1', type: 'level', track: 'T1', at: 24.8, direction: 'nominal', fromLevel: '0', toLevel: '1' }] }),
  [ixlPark, pk('BG3', [{ nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 400, M_LEVELTR: 2, L_ACKLEVELTR: 300 } }])], { create: [5, 12, 21, 27] }, UML_L1, [
  { name: 'Desk open (SB), Level 0', states: [mv(20.75)], etcs: { mode: 'SB', level: '0', confidence: false, message: 'Driver ID, Level 0 entered' },
    uml: ['D -> T: open desk, driver ID, select Level 0'], text: T('Train in **SB** on an unfitted line, Level 0.', 'no MA, no radio, lineside signals only.') },
  { name: 'Start: UN', etcs: { mode: 'UN', level: '0', confidence: false, speedKmh: 0, permittedKmh: 100, message: 'Start: acknowledge UN; V_NVUNFIT 100 km/h' },
    uml: ['D -> T: train data, Start', 'T -> D: acknowledge UN', 'D -> T: ack'], text: T('Train data entered, Start pressed, UN acknowledged.', 'mode **UN**, ceiling V_NVUNFIT 100 km/h, no MA.') },
  { name: 'Running in UN, lineside signals', routes: ['R1'], states: [mv(22.2)], etcs: { mode: 'UN', level: '0', confidence: false, speedKmh: 80, permittedKmh: 100, message: 'UN: lineside signals; national values supervised' },
    uml: ['I -> I: route R1 set, S1 proceed', 'D -> D: obeys lineside signal S1'], text: T('The driver runs on lineside signals; ETCS supervises only the ceiling speed.', 'S1 back to stop behind the train, TS1 occupied.') },
  { name: 'BG3 with P41: L1 announced', routes: ['R2', 'R3'], states: [mv(24.5)], etcs: { mode: 'UN', level: '0', confidence: true, speedKmh: 80, permittedKmh: 100, levelTransition: true, message: 'Level transition to L1 announced (P41); acknowledge L1' },
    uml: ['B -> T: BG3 P41 (level transition order L1 at 24+800, L_ACKLEVELTR 300 m)', 'T -> D: acknowledge L1', 'D -> T: ack'], text: T('Optional: a balise group with packet 41 announces the Level 1 border.', 'acknowledgement window shown in rear of LB1; the train still in UN.') },
]));

// 05 End of Mission
procs.push(proc('05', 'end-of-mission', 'End of Mission', l2Line(), [ixlRbc()], {}, UML_L2, [
  { name: 'Standstill in FS at EoA', routes: ['R1'], states: [mv(22.95)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, message: 'Standstill in rear of MB3 (EoA)', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG2, standstill)'], text: T('Train stopped in rear of MB3 in **FS**.', 'TS1 occupied, EoA MB3.') },
  { name: 'Desk closed: End of Mission (SB)', etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Desk closed: End of Mission (M150)', radio: R('open') },
    uml: ['T -> T: driver closes the desk', 'T -> R: M150 End of mission', 'R -> I: release route R1'], text: T('Driver closes the desk; the OBU reports End of Mission and stores the position.', 'mode **SB**, MA withdrawn, position stored (valid LRBG BG2).') },
  { name: 'Session terminated', pre: [{ tool: 'routes', input: { action: 'release', id: 'R1' } }], states: [{ id: 'TS1', state: 'occupied' }], etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Session terminated (M156 / M39)', radio: R('closed') },
    uml: ['T -> R: M156 Termination of communication session', 'R -> T: M39 Acknowledgement of termination of a communication session'], text: T('The radio session is closed.', 'radio link closed (grey), route released, TS1 stays occupied by the parked train.') },
]));

// 06 Shunting by driver
procs.push(proc('06', 'shunting-driver', 'Shunting initiated by driver', sidingLayout(), [ixlRbc()], {}, UML_L2, [
  { name: 'Standstill (FS), driver selects SH', states: [mv(20.85)], etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Standstill (SB); driver selects Shunting', radio: R('open') },
    uml: ['T -> T: standstill, driver selects SH'], text: T('Train at standstill in rear of SH1 / W1.', 'TS1 occupied, SH1 at stop.') },
  { name: 'Request for shunting', etcs: { mode: 'FS', level: '2', speedKmh: 0, message: 'Shunting requested (M130)', radio: R('open') },
    uml: ['T -> R: M130 Request for shunting + P0', 'R -> I: request shunting area (route SH1-SH2)'], text: T('Level 2: the OBU asks RBC1 for shunting; RBC1 asks the interlocking for the shunting area.', 'request pending, no movement.') },
  { name: 'SH authorised: mode SH', routes: ['RS1'], states: [{ id: 'SH1', aspect: 'shunt' }], etcs: { mode: 'SH', level: '2', speedKmh: 0, message: 'SH authorised (M28 + P49); V_NVSHUNT 30 km/h', radio: R('open') },
    uml: ['I -> R: shunting route RS1 set, W1 reverse, SH1 shunt', 'R -> T: M28 SH authorised + P49 (list of balises for the SH area: BG4)'], text: T('RBC1 authorises shunting; the shunting route RS1 starts at SH1 (not at MB1); W1 reverse.', 'mode **SH**, ceiling V_NVSHUNT 30 km/h, no MA; SH1 shows shunt.') },
  { name: 'Session terminated, shunting movement', states: [mv(21.75, { track: 'T2' })], etcs: { mode: 'SH', level: '2', speedKmh: 20, message: 'Shunting into the siding (V_NVSHUNT 30 km/h)', radio: R('closed') },
    uml: ['T -> R: M156 Termination of communication session', 'R -> T: M39 Acknowledgement of termination'], text: T('The session is terminated; the train shunts over W1 into the siding T2.', 'TSW / TSWb / TS4 occupied as the train moves, radio closed.') },
  { name: 'Leave SH at standstill: SB', states: [mv(22.05, { track: 'T2' })], etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'SH left at standstill: SB; new Start of Mission needed', radio: R('closed') },
    uml: ['T -> T: driver deselects SH at standstill', 'T -> T: mode SB'], text: T('The driver ends shunting at standstill in the siding.', 'mode **SB**; a new Start of Mission is needed to leave.') },
]));

// 07 Shunting ordered by trackside
procs.push(proc('07', 'shunting-trackside', 'Shunting ordered by trackside', sidingLayout({ name: 'L2 station, SH mode profile' }), [ixlRbc()], {}, UML_L2, [
  { name: 'FS, MA with SH mode profile', routes: ['R0'], states: [mv(20.55)], etcs: { routes: ['R0'], mode: 'FS', level: '2', speedKmh: 40, overlapM: 0, modeProfile: { mode: 'SH', from: 'SH1', lengthM: 1200, ackM: 200, speedKmh: 30 }, message: 'MA to SH1 with mode profile SH (M3 + P80)', radio: R('open') },
    uml: ['I -> R: route R0 set (MB1-SH1)', 'R -> T: M3 MA + P15 (EoA SH1) + P80 (mode profile: M_MAMODE = SH, D_MAMODE, L_ACKMAMODE 200 m)'], text: T('RBC1 gives an MA ending at SH1 with a shunting mode profile beyond it.', 'FS, SH profile shown from SH1 with its acknowledgement window.') },
  { name: 'Acknowledgement window: acknowledge SH', states: [mv(20.75)], etcs: { routes: ['R0'], mode: 'FS', level: '2', speedKmh: 25, overlapM: 0, modeProfile: { mode: 'SH', from: 'SH1', lengthM: 1200, ackM: 200, speedKmh: 30 }, message: 'Acknowledge Shunting', radio: R('open') },
    uml: ['T -> T: DMI asks to acknowledge SH', 'T -> T: driver acknowledges'], text: T('The front enters the acknowledgement window (L_ACKMAMODE).', 'the DMI asks for SH acknowledgement; still FS.') },
  { name: 'Profile start passed: SH, session terminated', routes: ['RS1'], states: [mv(21.0), { id: 'SH1', aspect: 'shunt' }], etcs: { mode: 'SH', level: '2', speedKmh: 20, message: 'Mode SH (V_NVSHUNT 30 km/h); session terminated', radio: R('closed') },
    uml: ['T -> R: M136 Position report + P0 (mode SH)', 'T -> R: M156 Termination of communication session', 'R -> T: M39 Acknowledgement of termination'], text: T('The front passes the start of the SH profile: mode SH; the session is closed. The shunting route RS1 is set (W1 reverse).', 'mode **SH**, radio closed, SH1 shows shunt.') },
  { name: 'Shunting in the area', states: [mv(21.9, { track: 'T2' })], etcs: { mode: 'SH', level: '2', speedKmh: 20, message: 'Shunting under lineside control', radio: R('closed') },
    uml: ['T -> T: shunting under lineside signals'], text: T('Shunting movement into the siding under lineside control.', 'TS4 occupied, ceiling 30 km/h.') },
]));

// 08 Override
procs.push(proc('08', 'override', 'Override passing EoA', l2Line(), [ixlRbc()], {}, UML_L2, [
  { name: 'Standstill at EoA MB3', routes: ['R1'], states: [mv(22.95)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, message: 'Standstill at EoA MB3; no MA beyond', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (standstill at MB3)', 'R -> T: (no MA beyond MB3: route R2 cannot be set)'], text: T('Train stopped at the EoA MB3; route R2 cannot be set (failure).', 'FS, EoA MB3, TS1 occupied.') },
  { name: 'Driver selects override', etcs: { mode: 'SR', level: '2', speedKmh: 0, permittedKmh: 30, srDistanceM: 200, markers: [{ kind: 'override', at: 'MB3', label: 'override: D_NVOVTRP 200 m' }], message: 'Override active: V_NVSUPOVTRP 30 km/h, D_NVOVTRP 200 m, T_NVOVTRP 60 s', radio: R('open') },
    uml: ['T -> T: driver selects override (written order)', 'T -> R: M136 Position report + P0 (mode SR, override)'], text: T('Override selected at standstill: trip suppressed.', 'mode **SR**, V_NVSUPOVTRP 30 km/h, D_NVOVTRP 200 m / T_NVOVTRP 60 s.') },
  { name: 'EoA passed without trip', states: [mv(23.12)], etcs: { mode: 'SR', level: '2', speedKmh: 25, permittedKmh: 30, markers: [{ kind: 'override', at: 'MB3', label: 'MB3 passed with override' }], message: 'MB3 passed under override, no trip', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (front beyond MB3)'], text: T('The train passes MB3 without being tripped.', 'TS2 occupied, still SR, override active.') },
  { name: 'New MA: FS', routes: ['R2'], states: [mv(23.2)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 30, overlapM: 50, message: 'MA to MB5 (M3); override ended', radio: R('open') },
    uml: ['I -> R: route R2 set', 'R -> T: M3 MA + P15 (EoA MB5) + P21 + P27'], text: T('The failure is cleared; RBC1 sends a new MA.', 'mode **FS**, EoA MB5, override ended.') },
]));

// 09 Stop if in SR (P137)
procs.push(proc('09', 'stop-if-sr', 'Stop if in Staff Responsible', l2Line(), [ixlRbc(), pk('BG2', [{ nid: 137, vars: { Q_DIR: 1, Q_SRSTOP: 0 } }])], {}, UML_L2, [
  { name: 'SR after Start of Mission', states: [mv(21.6)], etcs: { mode: 'SR', level: '2', speedKmh: 30, srDistanceM: 2000, message: 'SR (M2, D_SR 2000 m); V_NVSTFF 40 km/h', radio: R('open') },
    uml: ['R -> T: M2 SR authorisation (D_SR 2000 m), no P63 list'], text: T('Train running in **SR** after Start of Mission.', 'SR ceiling 40 km/h, SR distance 2000 m.') },
  { name: 'BG2 with P137 ahead', states: [mv(22.6)], etcs: { mode: 'SR', level: '2', speedKmh: 30, srDistanceM: 1000, markers: [{ kind: 'stop', at: 'BG2', label: 'BG2 P137 stop if in SR' }], message: 'Approaching BG2 (P137 Q_SRSTOP = stop)', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0'], text: T('BG2 carries packet 137 (stop if in SR) for the nominal direction.', 'SR; BG2 marked as a stop point.') },
  { name: 'BG2 read in SR: trip', states: [mv(22.92)], etcs: { mode: 'TR', level: '2', speedKmh: 15, markers: [{ kind: 'trip', at: 'BG2', label: 'trip: P137 read in SR' }], message: 'Trip: stop if in SR (P137); emergency brake', radio: R('open') },
    uml: ['T -> T: BG2 P137 read in SR: trip', 'T -> R: M136 Position report + P0 (mode TR)'], text: T('Packet 137 is read in SR: the train trips.', 'mode **TR**, emergency brake until standstill.') },
  { name: 'Acknowledgement: PT', states: [mv(22.95)], etcs: { mode: 'PT', level: '2', speedKmh: 0, markers: [{ kind: 'trip', at: 'BG2', label: 'tripped at BG2' }], message: 'Trip acknowledged: Post Trip', radio: R('open') },
    uml: ['T -> T: driver acknowledges trip', 'T -> R: M136 Position report + P0 (mode PT)'], text: T('Standstill and acknowledgement.', 'mode **PT**.') },
  { name: 'Exit from trip, MA: FS', routes: ['R2'], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, message: 'Exit from trip (M6), MA to MB5 (M3)', radio: R('open') },
    uml: ['T -> R: M132 MA request', 'R -> T: M6 Recognition of exit from TRIP mode', 'I -> R: route R2 set', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('RBC1 recognises the exit from trip and gives a full MA.', 'mode **FS**, EoA MB5.') },
]));

// 10 Entry into FS
procs.push(proc('10', 'entry-fs', 'Entry into Full Supervision', l2Line(), [ixlRbc()], {}, UML_L2, [
  { name: 'SR with valid data and position', states: [mv(21.4)], etcs: { mode: 'SR', level: '2', speedKmh: 30, srDistanceM: 1500, message: 'SR, position valid (LRBG BG1), train data valid', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG1, mode SR)'], text: T('The train runs in **SR** with valid train data and a valid position.', 'SR ceiling 40 km/h.') },
  { name: 'MA with SSP and gradient', routes: ['R1', 'R2'], etcs: { routes: ['R1', 'R2'], mode: 'SR', level: '2', speedKmh: 30, overlapM: 50, message: 'MA received (M3) covering the train', radio: R('open') },
    uml: ['I -> R: routes R1, R2 set', 'R -> T: M3 MA + P15 (EoA MB5) + P21 + P27 (from the min safe rear end)'], text: T('RBC1 sends an MA with SSP and gradient covering the whole train length.', 'the MA starts in rear of the train; switch to FS is due.') },
  { name: 'Mode FS', etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 30, overlapM: 50, message: 'FS: target MB5, permitted speed shown', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (mode FS)'], text: T('All FS conditions met: the OBU switches to Full Supervision.', 'mode **FS**, DMI shows target distance and permitted speed.') },
  { name: 'Running in FS', states: [mv(23.4)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, message: 'Running in FS (LRBG BG2)', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG2)'], text: T('Normal running in FS.', 'TS1 released, TS2 occupied, braking curve to MB5.') },
]));

// 11 Entry into OS
procs.push(proc('11', 'entry-os', 'Entry into On Sight', l2Line({ trains: [
  { id: 'TR1', track: 'T1', at: 22.4, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 },
  { id: 'TR2', track: 'T1', at: 24.3, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 150, maxSpeed: 120 }] }), [ixlRbc()], {}, UML_L2, [
  { name: 'FS, section ahead occupied', routes: ['R1'], states: [mv(22.4), { id: 'TR2', at: 24.3, follow: true }], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 80, overlapM: 50, trains: [{ train: 'TR2', label: 'TR2 stands in TS2' }], message: 'FS, MA to MB3; TS2 occupied by TR2', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0', 'R -> T: (MA ends at MB3: TS2 occupied)'], text: T('TR1 in FS; TS2 beyond MB3 is occupied by TR2.', 'EoA MB3.') },
  { name: 'MA with OS mode profile', routes: ['R2'], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 60, overlapM: 0, modeProfile: { mode: 'OS', from: 'MB3', lengthM: 2000, ackM: 300, speedKmh: 30 }, trains: [{ train: 'TR2', label: 'TR2 stands in TS2' }], message: 'MA to MB5 with OS profile from MB3 (M3 + P80)', radio: R('open') },
    uml: ['I -> R: OS route R2 set into occupied TS2', 'R -> T: M3 MA + P15 (EoA MB5) + P80 (M_MAMODE = OS, V_MAMODE 30 km/h, L_ACKMAMODE 300 m)'], text: T('The interlocking sets a permissive route into the occupied section; RBC1 sends the MA with an OS profile.', 'TS2 stays occupied; OS profile from MB3 with 300 m acknowledgement window.') },
  { name: 'Acknowledgement window: acknowledge OS', states: [mv(22.8)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 30, overlapM: 0, modeProfile: { mode: 'OS', from: 'MB3', lengthM: 2000, ackM: 300, speedKmh: 30 }, trains: [{ train: 'TR2', label: 'TR2 stands in TS2' }], message: 'Acknowledge On Sight', radio: R('open') },
    uml: ['T -> T: DMI asks to acknowledge OS', 'T -> T: driver acknowledges'], text: T('The front enters the acknowledgement window.', 'still FS, braking to 30 km/h at MB3.') },
  { name: 'OS profile entered: mode OS', states: [mv(23.3)], etcs: { routes: ['R2'], mode: 'OS', level: '2', speedKmh: 25, overlapM: 0, modeProfile: { mode: 'OS', from: 'MB3', lengthM: 2000, ackM: 300, speedKmh: 30 }, trains: [{ train: 'TR2', label: 'TR2 ahead' }], message: 'On Sight, V_MAMODE 30 km/h', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (mode OS)'], text: T('The front passes MB3: mode OS, the driver runs on sight towards TR2.', 'mode **OS**, ceiling 30 km/h.') },
]));

// 12 Staff Responsible
procs.push(proc('12', 'staff-responsible', 'Staff Responsible', l2Line({ trains: [{ id: 'TR1', track: 'T1', at: 20.95, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }] }), [ixlRbc()], {}, UML_L2, [
  { name: 'Standstill at MB1, TS1 disturbed', states: [mv(20.95), { id: 'TS1', state: 'disturbed' }], etcs: { mode: 'FS', level: '2', eoa: 'MB1', speedKmh: 0, overlapM: 0, message: 'Standstill at MB1: no MA (TS1 disturbed)', radio: R('open') },
    uml: ['I -> R: TS1 disturbed, route R1 not possible'], text: T('Axle counter section TS1 is disturbed: no MA beyond MB1.', 'train at standstill at MB1.') },
  { name: 'SR authorisation (M2 + P63)', etcs: { mode: 'SR', level: '2', speedKmh: 0, srDistanceM: 2100, message: 'SR authorised (M2, D_SR 2100 m, P63: BG2)', radio: R('open') },
    uml: ['T -> R: M132 MA request', 'R -> T: M2 SR authorisation (D_SR 2100 m) + P63 (list of balises in SR authority: BG2)'], text: T('After a written order RBC1 authorises SR, listing BG2 as a balise that may be passed.', 'mode **SR**, V_NVSTFF 40 km/h, SR distance to beyond MB3.') },
  { name: 'BG2 in the P63 list passed', states: [mv(22.95)], etcs: { mode: 'SR', level: '2', speedKmh: 35, srDistanceM: 150, markers: [{ kind: 'info', at: 'BG2', label: 'BG2 in P63 list: no trip' }], message: 'SR: BG2 listed, no trip', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG2)'], text: T('BG2 is in the P63 list: no trip (a balise not in the list would trip the train).', 'SR, confidence reset at BG2.') },
  { name: 'MA received: FS', routes: ['R2'], states: [{ id: 'TS1', state: 'occupied' }], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 35, overlapM: 50, message: 'MA to MB5 (M3): FS', radio: R('open') },
    uml: ['I -> R: route R2 set', 'R -> T: M3 MA + P15 (EoA MB5) + P21 + P27'], text: T('RBC1 gives a full MA beyond MB3.', 'mode **FS**, EoA MB5.') },
]));

// 13 Trip and Post Trip
procs.push(proc('13', 'trip-post-trip', 'Train Trip and Post Trip', l2Line(), [ixlRbc()], {}, UML_L2, [
  { name: 'FS, EoA MB3 ahead', routes: ['R1'], states: [mv(22.3)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 70, overlapM: 50, message: 'FS, EoA MB3', radio: R('open') },
    uml: ['R -> T: M3 MA + P15 (EoA MB3)'], text: T('Train in FS approaching the EoA at MB3 (route R2 not set).', 'braking curve to MB3.') },
  { name: 'EoA passed: Trip', states: [mv(23.05)], etcs: { mode: 'TR', level: '2', speedKmh: 20, markers: [{ kind: 'trip', at: 'MB3', label: 'EoA MB3 passed: trip' }], message: 'Trip: EoA passed; emergency brake', radio: R('open') },
    uml: ['T -> T: min safe front beyond EoA: trip', 'T -> R: M136 Position report + P0 (mode TR)'], text: T('The front passes the EoA (driver did not brake enough).', 'mode **TR**, emergency brake until standstill.') },
  { name: 'Standstill, acknowledgement: PT', states: [mv(23.1)], etcs: { mode: 'PT', level: '2', speedKmh: 0, markers: [{ kind: 'trip', at: 'MB3', label: 'tripped at MB3' }], message: 'Post Trip; reverse up to D_NVPOTRP 200 m allowed', radio: R('open') },
    uml: ['T -> T: driver acknowledges trip', 'T -> R: M136 Position report + P0 (mode PT)'], text: T('At standstill the driver acknowledges the trip.', 'mode **PT**, reverse movement up to D_NVPOTRP 200 m allowed.') },
  { name: 'Exit from trip, new MA: FS', routes: ['R2'], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, message: 'Exit from trip recognised (M6), MA to MB5 (M3)', radio: R('open') },
    uml: ['T -> R: M132 MA request', 'R -> T: M6 Recognition of exit from TRIP mode', 'I -> R: route R2 set', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('RBC1 recognises the exit from trip and sends a new MA.', 'mode **FS**, EoA MB5.') },
]));

// 14 Trip after passing EoA in L1
procs.push(proc('14', 'trip-eoa-l1', 'Train trip after passing EoA L1', l1Line(), [ixlPark], { create: [5, 12, 21, 27] }, UML_L1, [
  { name: 'L1 FS, S3 at stop ahead', routes: ['R1'], states: [mv(22.4)], etcs: { routes: ['R1'], mode: 'FS', level: '1', speedKmh: 60, overlapM: 50, message: 'FS, EoA at S3 (stop)' },
    uml: ['B -> T: BG1 P12 (L1 MA to S3)'], text: T('Level 1 FS with an MA to S3; S3 shows stop.', 'EoA at S3, red lamp.') },
  { name: 'S3 passed at stop: Trip', states: [mv(23.05)], etcs: { mode: 'TR', level: '1', speedKmh: 20, markers: [{ kind: 'trip', at: 'S3', label: 'S3 passed at stop: trip' }], message: 'Trip: EoA (S3) passed; emergency brake' },
    uml: ['B -> T: BG2 at S3 (stop: no MA)', 'T -> T: EoA passed: trip, emergency brake'], text: T('The train passes S3 at stop.', 'mode **TR**, S3 still at stop.') },
  { name: 'Standstill, acknowledgement: PT', states: [mv(23.1)], etcs: { mode: 'PT', level: '1', speedKmh: 0, markers: [{ kind: 'trip', at: 'S3', label: 'tripped at S3' }], message: 'Trip acknowledged: Post Trip' },
    uml: ['D -> T: acknowledge trip', 'T -> T: mode PT'], text: T('At standstill the driver acknowledges.', 'mode **PT**.') },
  { name: 'SR on written order', states: [mv(23.6)], etcs: { mode: 'SR', level: '1', speedKmh: 30, srDistanceM: 1500, message: 'SR selected (written order); V_NVSTFF 40 km/h' },
    uml: ['D -> T: select SR (written order from the signaller)', 'T -> T: mode SR'], text: T('With a written order the driver selects SR and proceeds on sight.', 'mode **SR**, ceiling 40 km/h.') },
  { name: 'BG3 with P12: FS', routes: ['R3'], states: [mv(25.1)], etcs: { routes: ['R3'], mode: 'FS', level: '1', speedKmh: 40, overlapM: 50, message: 'P12 from BG3: MA to S7; FS' },
    uml: ['I -> I: route R3 set, S5 proceed', 'B -> T: BG3 P12 (L1 MA to S7) + P21 + P27'], text: T('At S5 (proceed) BG3 gives a new Level 1 MA.', 'mode **FS**, EoA S7.') },
]));

// 15 Change of cab
procs.push(proc('15', 'change-of-cab', 'Change of cab', l2Line({
  signals: [SIG('MB2', 20.2, 'markerBoard', 'reverse'), SIG('MB4', 21, 'markerBoard', 'reverse'), SIG('MB6', 23, 'markerBoard', 'reverse')],
  routes: [{ id: 'RR1', from: 'MB6', to: 'MB4' }, { id: 'RR2', from: 'MB4', to: 'MB2' }],
  trains: [{ id: 'TR1', track: 'T1', at: 22.6, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }] }), [ixlRbc()], {}, UML_L2, [
  { name: 'Standstill, cab A active (FS)', states: [mv(22.6)], etcs: { mode: 'FS', level: '2', speedKmh: 0, eoa: 'MB3', overlapM: 0, message: 'Standstill in TS1, cab A', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (standstill)'], text: T('Train at standstill in TS1, driven from cab A (nominal direction).', 'TS1 occupied.') },
  { name: 'Cab A closed: SB', etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Cab A desk closed: End of Mission, SB', radio: R('closed') },
    uml: ['T -> R: M150 End of mission', 'T -> R: M156 Termination of communication session', 'R -> T: M39 Acknowledgement of termination'], text: T('The driver closes cab A: End of Mission, session closed.', 'mode **SB**, position stored.') },
  { name: 'Cab B opened: orientation reversed', states: [{ id: 'TR1', direction: 'reverse' }], etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Cab B: driver ID, position valid (orientation reversed)', radio: R('open') },
    uml: ['T -> T: cab B opened, driver ID, level 2', 'T -> R: M155 Initiation of communication session', 'R -> T: M32 Configuration determination', 'T -> R: M159 Session established', 'T -> R: M157 SoM position report + P0 (valid, orientation reversed)', 'R -> T: M43 Position confirmed'], text: T('Cab B at the other end is opened; the stored position is valid with the orientation reversed.', 'front = old rear end (22+400), arrow points to decreasing km.') },
  { name: 'Train data, accepted', etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Train data (M129) accepted (M8, M41)', radio: R('open') },
    uml: ['T -> R: M129 Validated train data + P11', 'R -> T: M8 Acknowledgement of train data', 'R -> T: M41 Train accepted'], text: T('Train data are confirmed.', 'train accepted.') },
  { name: 'Start: MA reverse direction, FS', routes: ['RR1', 'RR2'], states: [mv(21.6)], etcs: { routes: ['RR1', 'RR2'], mode: 'FS', level: '2', speedKmh: 60, overlapM: 50, message: 'MA to MB2 in the reverse direction (M3)', radio: R('open') },
    uml: ['T -> R: M132 MA request', 'I -> R: routes RR1, RR2 set', 'R -> T: M3 MA + P15 (EoA MB2) + P21 + P27'], text: T('RBC1 gives an MA in the reverse direction over RR1 / RR2.', 'mode **FS** towards MB2, front at decreasing km.') },
]));

// 16 Reversing
procs.push(proc('16', 'reversing', 'Reversing', l2Line(), [ixlRbc(), pk('BG2', [{ nid: 138, vars: { Q_DIR: 1, Q_SCALE: 1, D_STARTREVERSE: 200, L_REVERSEAREA: 1000 } }, { nid: 139, vars: { Q_DIR: 1, Q_SCALE: 1, D_REVERSE: 400, V_REVERSE: 30 } }])], {}, UML_L2, [
  { name: 'FS in the reversing area', routes: ['R1', 'R2'], states: [mv(23.6)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 25, overlapM: 50, modeProfile: { mode: 'RV' }, message: 'Reversing area (P138 / P139 from BG2)', radio: R('open') },
    uml: ['T -> T: BG2 P138 (D_STARTREVERSE 200 m, L_REVERSEAREA 1000 m) + P139 (D_REVERSE 400 m, V_REVERSE 30 km/h)'], text: T('The train runs in FS inside the reversing area announced by BG2.', 'reversing area 23+050 .. 24+050 shown.') },
  { name: 'Standstill: driver selects RV', states: [mv(23.7)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, modeProfile: { mode: 'RV' }, message: 'Standstill: reversing selected (direction controller reverse)', radio: R('open') },
    uml: ['T -> T: standstill, direction controller to reverse', 'T -> T: acknowledge RV'], text: T('At standstill the driver selects reverse; the DMI asks to acknowledge RV.', 'still in the area.') },
  { name: 'Mode RV: running back', states: [mv(23.4)], etcs: { mode: 'RV', level: '2', speedKmh: 20, modeProfile: { mode: 'RV' }, message: 'RV: V_REVERSE 30 km/h, D_REVERSE 400 m', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (mode RV)'], text: T('Mode RV: the train runs back against its orientation (front unchanged).', 'mode **RV**, ceiling 30 km/h, at most 400 m.') },
  { name: 'RV ends: new MA, FS', routes: ['R2'], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, message: 'New MA (M3): FS', radio: R('open') },
    uml: ['T -> R: M132 MA request', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('At standstill RV ends; RBC1 sends a new MA.', 'mode **FS**, EoA MB5.') },
]));

// 17 L0 -> L1
procs.push(proc('17', 'l0-l1', 'Level transition L0 to L1', l1Line({ level: '0', name: 'L0 to L1 transition',
  baliseGroups: [BG('BG1', 21.8, 201), BG('BG2', 22.97, 202), BG('BG3', 24.97, 203), BG('BG4', 25.97, 204)],
  borders: [{ id: 'LB1', type: 'level', track: 'T1', at: 22.8, direction: 'nominal', fromLevel: '0', toLevel: '1' }] }),
  [ixlPark, pk('BG1', [{ nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 1000, M_LEVELTR: 2, L_ACKLEVELTR: 500 } }])], { create: [5, 12, 21, 27] }, UML_L1, [
  { name: 'L0 UN', routes: ['R1'], states: [mv(21.4)], etcs: { mode: 'UN', level: '0', confidence: false, speedKmh: 90, permittedKmh: 100, message: 'Level 0, UN (V_NVUNFIT 100 km/h)' },
    uml: ['D -> D: lineside signals'], text: T('Train in Level 0, mode UN.', 'TS1 occupied, S1 back to stop.') },
  { name: 'BG1 P41: L1 announced', states: [mv(21.9)], etcs: { mode: 'UN', level: '0', speedKmh: 90, permittedKmh: 100, message: 'Level transition order L1 at 22+800 (P41)' },
    uml: ['B -> T: BG1 P41 (level transition order: L1, D_LEVELTR 1000 m, L_ACKLEVELTR 500 m)'], text: T('BG1 announces the Level 1 border.', 'transition stored; still UN.') },
  { name: 'Acknowledgement window: acknowledge L1', routes: ['R2'], states: [mv(22.45)], etcs: { mode: 'UN', level: '0', speedKmh: 80, permittedKmh: 100, levelTransition: true, message: 'Acknowledge Level 1' },
    uml: ['T -> D: acknowledge L1', 'D -> T: ack', 'I -> I: route R2 set, S3 proceed'], text: T('The front is inside L_ACKLEVELTR in rear of the border.', 'acknowledgement window shown; S3 proceed.') },
  { name: 'Border passed: L1, P12, FS', states: [mv(23.1)], etcs: { routes: ['R2'], mode: 'FS', level: '1', speedKmh: 80, overlapM: 50, message: 'Level 1: P12 from BG2, FS' },
    uml: ['T -> T: border LB1 passed: level 1', 'B -> T: BG2 P12 (L1 MA to S5) + P21 + P27'], text: T('The front passes LB1; BG2 at S3 gives the Level 1 MA.', 'level 1, mode **FS**, EoA S5.') },
]));

// 18 L1 -> L2
procs.push(proc('18', 'l1-l2', 'Level transition L1 to L2', {
  name: 'L1 to L2 transition', page: { scale: 0.25 },
  tracks: [{ id: 'T1', startKm: 20, endKm: 26, speedLimit: 160 }],
  signals: [SIG('S1', 21, 'main'), SIG('MB3', 24, 'markerBoard'), SIG('MB5', 25.5, 'markerBoard')],
  axleCounters: [AC('AC0', 20.2), AC('AC1', 21), AC('AC2', 24), AC('AC3', 25.5)],
  sections: [{ id: 'TSA', track: 'T1', from: 20, to: 'AC0' }, { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' }, { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2' }, { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' }, { id: 'TS3', track: 'T1', from: 'AC3', to: 26 }],
  baliseGroups: [BG('BG1', 20.97, 401), BG('BG2', 22.0, 402), BG('BG3', 23.85, 403), BG('BG4', 25.35, 404)],
  borders: [{ id: 'LB1', type: 'level', track: 'T1', at: 23.0, direction: 'nominal', fromLevel: '1', toLevel: '2' }],
  rbcs: [{ id: 'RBC1', nidC: 353, nidRbc: 1 }],
  trains: [{ id: 'TR1', track: 'T1', at: 20.8, direction: 'nominal', etcsLevel: '1', rbc: 'RBC1', length: 200, maxSpeed: 160 }],
  routes: [{ id: 'R1', from: 'S1', to: 'MB3' }, { id: 'R2', from: 'MB3', to: 'MB5' }],
}, [ixlRbc(), pk('BG2', [{ nid: 42, vars: { Q_DIR: 1, Q_RBC: 1, NID_C: 353, NID_RBC: 1, NID_RADIO: '4812345678', Q_SLEEPSESSION: 0 } }, { nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 1000, M_LEVELTR: 3, L_ACKLEVELTR: 400 } }])], { create: [5, 12, 21, 27] }, UML_L2, [
  { name: 'L1 FS with P12', routes: ['R1'], states: [mv(21.3)], etcs: { routes: ['R1'], mode: 'FS', level: '1', speedKmh: 120, overlapM: 50, message: 'Level 1 FS, P12 from BG1', radio: R('none') },
    uml: ['T -> T: BG1 P12 (L1 MA to MB3) + P21 + P27'], text: T('Train in Level 1 FS on an MA from BG1.', 'no radio session yet.') },
  { name: 'BG2 P42 + P41: session with RBC1', states: [mv(22.15)], etcs: { routes: ['R1'], mode: 'FS', level: '1', speedKmh: 120, overlapM: 50, levelTransition: true, message: 'L2 announced at 23+000 (P41); session RBC1 (P42)', radio: R('open') },
    uml: ['T -> T: BG2 P42 (session management: call RBC1) + P41 (L2 at D_LEVELTR 1000 m)', 'T -> R: M155 Initiation of communication session', 'R -> T: M32 Configuration determination', 'T -> R: M159 Session established', 'T -> R: M129 Validated train data + P11', 'R -> T: M8 Acknowledgement of train data'], text: T('BG2 orders the session with RBC1 and announces the L2 border.', 'radio session open, acknowledgement window shown.') },
  { name: 'MA into L2 (M3)', routes: ['R2'], states: [mv(22.75)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '1', speedKmh: 120, overlapM: 50, levelTransition: true, message: 'MA into L2 to MB5 (M3)', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG2)', 'I -> R: route R2 set', 'R -> T: M3 MA + P15 (EoA MB5) + P21 + P27'], text: T('RBC1 sends the Level 2 MA beyond the border.', 'EoA MB5.') },
  { name: 'Border passed: Level 2', states: [mv(23.2)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, message: 'Level 2', radio: R('open') },
    uml: ['T -> T: border LB1 passed: level 2', 'T -> R: M136 Position report + P0 (level 2)'], text: T('The front passes the L1/L2 border.', 'level **2**, FS.') },
  { name: 'Running in L2', states: [mv(24.4)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 100, overlapM: 50, message: 'L2 running; TS1 released', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG3)', 'R -> I: TS1 released'], text: T('Running in Level 2; sections released behind.', 'TS1 free, TS2 occupied.') },
]));

// 19 L2 -> L1
procs.push(proc('19', 'l2-l1', 'Level transition L2 to L1', {
  name: 'L2 to L1 transition', page: { scale: 0.25 },
  tracks: [{ id: 'T1', startKm: 20, endKm: 26, speedLimit: 160 }],
  signals: [SIG('MB1', 21, 'markerBoard'), SIG('S3', 24, 'main'), SIG('S5', 25.5, 'main')],
  axleCounters: [AC('AC0', 20.2), AC('AC1', 21), AC('AC2', 24), AC('AC3', 25.5)],
  sections: [{ id: 'TSA', track: 'T1', from: 20, to: 'AC0' }, { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' }, { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2' }, { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' }, { id: 'TS3', track: 'T1', from: 'AC3', to: 26 }],
  baliseGroups: [BG('BG1', 20.85, 501), BG('BG2', 22.0, 502), BG('BG3', 23.97, 503), BG('BG4', 25.47, 504)],
  borders: [{ id: 'LB1', type: 'level', track: 'T1', at: 23.0, direction: 'nominal', fromLevel: '2', toLevel: '1' }],
  rbcs: [{ id: 'RBC1', nidC: 353, nidRbc: 1 }],
  trains: [{ id: 'TR1', track: 'T1', at: 20.8, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }],
  routes: [{ id: 'R1', from: 'MB1', to: 'S3' }, { id: 'R2', from: 'S3', to: 'S5' }],
}, [ixlRbc()], { create: [5, 12, 21, 27] }, UML_L2, [
  { name: 'L2 FS', routes: ['R1'], states: [mv(21.4)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, message: 'Level 2 FS, MA to S3', radio: R('open') },
    uml: ['R -> T: M3 MA + P15 (EoA S3)'], text: T('Train in Level 2 FS.', 'session open with RBC1.') },
  { name: 'M24 + P41: L1 at the border', states: [mv(21.9)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, levelTransition: { border: 'LB1', ackM: 400, to: '1' }, message: 'Level transition order L1 at 23+000 (M24 + P41)', radio: R('open') },
    uml: ['R -> T: M24 General message + P41 (level transition order L1 at 23+000, L_ACKLEVELTR 400 m)'], text: T('RBC1 orders the transition to Level 1 at the border.', 'transition stored, window shown.') },
  { name: 'Acknowledgement window: acknowledge L1', routes: ['R2'], states: [mv(22.75)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, levelTransition: { border: 'LB1', ackM: 400, to: '1' }, message: 'Acknowledge Level 1', radio: R('open') },
    uml: ['T -> T: DMI: acknowledge L1', 'I -> R: route R2 set, S3 proceed'], text: T('Inside the acknowledgement window the driver acknowledges L1.', 'acknowledged; S3 proceed.') },
  { name: 'Border passed: L1, session terminated', states: [mv(24.15)], etcs: { routes: ['R2'], mode: 'FS', level: '1', speedKmh: 110, overlapM: 50, message: 'Level 1: P12 from BG3; session terminated', radio: R('closed') },
    uml: ['T -> T: border LB1 passed: level 1', 'T -> T: BG3 P12 (L1 MA to S5)', 'T -> R: M156 Termination of communication session', 'R -> T: M39 Acknowledgement of termination'], text: T('Level 1 from the border; BG3 at S3 gives P12; the session with RBC1 ends.', 'level **1**, FS, radio closed.') },
]));

// 20 L2 -> NTC
procs.push(proc('20', 'l2-ntc', 'Level transition L2 to NTC', {
  name: 'L2 to NTC transition', page: { scale: 0.25 },
  tracks: [{ id: 'T1', startKm: 20, endKm: 26, speedLimit: 160 }],
  signals: [SIG('MB1', 21, 'markerBoard'), SIG('S3', 24, 'main'), SIG('S5', 25.5, 'main')],
  axleCounters: [AC('AC0', 20.2), AC('AC1', 21), AC('AC2', 24), AC('AC3', 25.5)],
  sections: [{ id: 'TSA', track: 'T1', from: 20, to: 'AC0' }, { id: 'TS0', track: 'T1', from: 'AC0', to: 'AC1' }, { id: 'TS1', track: 'T1', from: 'AC1', to: 'AC2' }, { id: 'TS2', track: 'T1', from: 'AC2', to: 'AC3' }, { id: 'TS3', track: 'T1', from: 'AC3', to: 26 }],
  baliseGroups: [BG('BG1', 20.85, 601), BG('BG2', 22.0, 602)],
  borders: [{ id: 'NB1', type: 'ntc', track: 'T1', at: 23.0, direction: 'nominal', fromLevel: '2', toLevel: 'NTC', ntc: 'SHP' }],
  rbcs: [{ id: 'RBC1', nidC: 353, nidRbc: 1 }],
  trains: [{ id: 'TR1', track: 'T1', at: 20.8, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }],
  routes: [{ id: 'R1', from: 'MB1', to: 'S3' }, { id: 'R2', from: 'S3', to: 'S5' }],
}, [ixlRbc()], {}, UML_L2, [
  { name: 'L2 FS', routes: ['R1'], states: [mv(21.4)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, message: 'Level 2 FS', radio: R('open') },
    uml: ['R -> T: M3 MA + P15 (EoA S3)'], text: T('Train in Level 2 FS towards the national system area (SHP).', 'session open.') },
  { name: 'M24 + P41 (NTC) + P44: STM ready', states: [mv(21.9)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, levelTransition: { border: 'NB1', ackM: 400, to: 'NTC' }, message: 'Transition to NTC SHP at 23+000 (M24 + P41 + P44); STM ready', radio: R('open') },
    uml: ['R -> T: M24 General message + P41 (M_LEVELTR = NTC, NID_NTC SHP, at 23+000) + P44 (national data)', 'T -> T: STM SHP to Hot Standby / Data Available'], text: T('RBC1 orders the transition to the national system; the STM prepares.', 'transition stored.') },
  { name: 'Acknowledgement window', routes: ['R2'], states: [mv(22.75)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, levelTransition: { border: 'NB1', ackM: 400, to: 'NTC' }, message: 'Acknowledge NTC', radio: R('open') },
    uml: ['T -> T: DMI: acknowledge NTC SHP', 'I -> R: route R2 set'], text: T('The driver acknowledges the transition.', 'acknowledged.') },
  { name: 'Border passed: NTC, SN, session terminated', states: [mv(23.5)], etcs: { mode: 'SN', level: 'NTC', speedKmh: 110, message: 'Level NTC (SHP), mode SN; session terminated', radio: R('closed') },
    uml: ['T -> T: border NB1 passed: level NTC, mode SN (STM SHP supervises)', 'T -> R: M156 Termination of communication session', 'R -> T: M39 Acknowledgement of termination'], text: T('At the border the national system takes over.', 'level **NTC**, mode **SN**, radio closed.') },
]));

// 21 RBC handover
procs.push(proc('21', 'rbc-handover', 'RBC RBC handover', l2Line({
  rbcs: [{ id: 'RBC2', nidC: 353, nidRbc: 2 }],
  borders: [{ id: 'RB1', type: 'rbc', track: 'T1', at: 23.4, direction: 'nominal', fromRbc: 'RBC1', toRbc: 'RBC2' }] }),
  [{ tool: 'add_shapes', input: { shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'Interlocking', width: 90, height: 26, place: { leftOf: 'RBC1', gap: 200 } }], edges: [{ from: 'ixl', to: 'RBC1', preset: 'bidirectional', label: 'IXL–RBC1' }, { from: 'RBC1', to: 'TR1', preset: 'radio' }, { from: 'RBC2', to: 'TR1', preset: 'radio' }, { from: 'RBC1', to: 'RBC2', preset: 'bidirectional', label: 'RBC–RBC' }] } }],
  {}, ['participant "TR1 (OBU)" as T', 'participant RBC1 as R', 'participant RBC2 as R2', 'participant Interlocking as I'], [
  { name: 'FS under RBC1', routes: ['R1'], states: [mv(21.6)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, message: 'FS supervised by RBC1', radio: [{ rbc: 'RBC1', session: 'open' }, { rbc: 'RBC2', session: 'none' }] },
    uml: ['R -> T: M3 MA + P15 (EoA MB3)'], text: T('Train in Level 2 FS supervised by RBC1.', 'one radio session (RBC1).') },
  { name: 'MA + P131 (transition order)', states: [mv(22.2)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 90, overlapM: 50, message: 'RBC transition order: RBC2 at 23+400 (M3 + P131)', radio: [{ rbc: 'RBC1', session: 'open' }, { rbc: 'RBC2', session: 'none' }] },
    uml: ['R -> R2: pre-announcement, route information', 'R -> T: M3 MA + P15 (EoA MB3) + P131 (RBC transition order: RBC2, D_RBCTR to 23+400, NID_RADIO)'], text: T('RBC1 announces the handover border RB1 to RBC2.', 'MA still to MB3; border RB1 shown.') },
  { name: 'Second session with RBC2', routes: ['R2'], states: [mv(22.9)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, message: 'Session with RBC2 open; MA to MB5', radio: [{ rbc: 'RBC1', session: 'open' }, { rbc: 'RBC2', session: 'open' }] },
    uml: ['T -> R2: M155 Initiation of communication session', 'R2 -> T: M32 Configuration determination', 'T -> R2: M159 Session established', 'R2 -> R: MA beyond the border (route R2 set)', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('The train opens a second session with RBC2; two radio links are open.', 'both sessions open; MA extended to MB5.') },
  { name: 'Border passed: reports to both', states: [mv(23.6)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 110, overlapM: 50, message: 'RB1 passed; RBC2 supervises (M3 from RBC2)', radio: [{ rbc: 'RBC1', session: 'open' }, { rbc: 'RBC2', session: 'open' }] },
    uml: ['T -> R: M136 Position report + P0 (border passed)', 'T -> R2: M136 Position report + P0 (border passed)', 'R2 -> T: M3 MA + P15 (EoA MB5)'], text: T('The front passes RB1; the train reports to both RBCs; RBC2 is now responsible.', 'RBC2 supervises.') },
  { name: 'RBC1 terminates session', states: [mv(24.2)], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 80, overlapM: 50, message: 'Session with RBC1 terminated', radio: [{ rbc: 'RBC1', session: 'closed' }, { rbc: 'RBC2', session: 'open' }] },
    uml: ['R -> T: (min safe rear end beyond the border) terminate', 'T -> R: M156 Termination of communication session', 'R -> T: M39 Acknowledgement of termination'], text: T('Once the whole train is beyond the border RBC1 ends its session.', 'only the RBC2 link stays.') },
]));

// 22 Conditional emergency stop
procs.push(proc('22', 'conditional-es', 'Conditional emergency stop', l2Line(), [ixlRbc()], {}, UML_L2, [
  { name: 'FS, MA to MB5', routes: ['R1', 'R2'], states: [mv(21.7)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, message: 'FS, EoA MB5', radio: R('open') },
    uml: ['R -> T: M3 MA + P15 (EoA MB5)'], text: T('Train in FS with an MA to MB5.', 'TS1 occupied, TS2 reserved.') },
  { name: 'M15: EoA shortened to MB3', etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, markers: [{ kind: 'stop', at: 'MB3', label: 'M15 stop location MB3' }], message: 'Conditional emergency stop (M15): EoA MB3', radio: R('open') },
    uml: ['I -> R: emergency (e.g. obstacle in TS2)', 'R -> T: M15 Conditional emergency stop (stop location MB3)'], text: T('RBC1 sends a conditional emergency stop at MB3; the train has not passed it, so the EoA is shortened.', 'EoA MB3, braking curve to MB3.') },
  { name: 'Acknowledgement M147, braking', states: [mv(22.9)], etcs: { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, markers: [{ kind: 'stop', at: 'MB3', label: 'M15 stop location MB3' }], message: 'Emergency stop accepted (M147); stopped at MB3', radio: R('open') },
    uml: ['T -> R: M147 Acknowledgement of emergency stop (accepted)'], text: T('The OBU acknowledges (EoA shortened) and the train stops in rear of MB3.', 'standstill, FS.') },
  { name: 'M18 revocation, MA restored', etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, message: 'Emergency stop revoked (M18); MA to MB5 (M3)', radio: R('open') },
    uml: ['R -> T: M18 Revocation of emergency stop', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('The danger is gone: RBC1 revokes the stop and restores the MA.', 'EoA MB5.') },
]));

// 23 Unconditional emergency stop
procs.push(proc('23', 'unconditional-es', 'Unconditional emergency stop', l2Line(), [ixlRbc()], {}, UML_L2, [
  { name: 'FS, MA to MB5', routes: ['R1', 'R2'], states: [mv(21.7)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, message: 'FS, EoA MB5', radio: R('open') },
    uml: ['R -> T: M3 MA + P15 (EoA MB5)'], text: T('Train in FS with an MA to MB5.', 'TS1 occupied.') },
  { name: 'M16: Trip', states: [mv(21.9)], etcs: { mode: 'TR', level: '2', speedKmh: 100, markers: [{ kind: 'trip', km: 21.9, label: 'M16 received: trip' }], message: 'Unconditional emergency stop (M16): Trip', radio: R('open') },
    uml: ['R -> T: M16 Unconditional emergency stop', 'T -> T: mode TR, emergency brake'], text: T('RBC1 sends an unconditional emergency stop.', 'mode **TR** immediately, emergency brake.') },
  { name: 'M147, standstill, PT', states: [mv(22.5)], etcs: { mode: 'PT', level: '2', speedKmh: 0, markers: [{ kind: 'trip', km: 21.9, label: 'tripped (M16)' }], message: 'Standstill; trip acknowledged: PT', radio: R('open') },
    uml: ['T -> R: M147 Acknowledgement of emergency stop', 'T -> T: standstill, driver acknowledges: PT'], text: T('The train stops; the driver acknowledges.', 'mode **PT**.') },
  { name: 'M18 revocation, M6, M3: FS', etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 0, overlapM: 50, message: 'Revoked (M18); exit from trip (M6); MA (M3)', radio: R('open') },
    uml: ['R -> T: M18 Revocation of emergency stop', 'T -> R: M132 MA request', 'R -> T: M6 Recognition of exit from TRIP mode', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('Revocation and a new MA.', 'mode **FS**, EoA MB5.') },
]));

// 24 Joining / splitting
procs.push(proc('24', 'joining-splitting', 'Joining and splitting', l2Line({ trains: [
  { id: 'TR1', track: 'T1', at: 23.8, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 150, maxSpeed: 160 },
  { id: 'TR2', track: 'T1', at: 22.6, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 100, maxSpeed: 160 }] }),
  [ixlRbc([{ from: 'RBC1', to: 'TR2', preset: 'radio' }])], {}, ['participant "TR1 (OBU)" as T', 'participant "TR2 (OBU)" as T2', 'participant RBC1 as R', 'participant Interlocking as I'], [
  { name: 'TR2 in OS towards TR1', routes: ['R1', 'R2'], states: [{ id: 'TR1', at: 23.8, follow: true }, { id: 'TR2', at: 22.7, follow: true }], etcs: { train: 'TR2', routes: ['R2'], mode: 'OS', level: '2', speedKmh: 20, overlapM: 0, modeProfile: { mode: 'OS', from: 'MB3', lengthM: 1500, ackM: 0, speedKmh: 30 }, trains: [{ train: 'TR1', mode: 'SB', label: 'TR1 waits for joining' }], message: 'TR2: OS towards TR1 (joining)', radio: [{ rbc: 'RBC1', session: 'open' }] },
    uml: ['I -> R: OS route R2 set into occupied TS2', 'R -> T2: M3 MA + P15 + P80 (OS)'], text: T('TR2 (100 m) approaches the standing TR1 (150 m) in On Sight.', 'TS2 occupied by TR1 and stays occupied.') },
  { name: 'Coupled: TR2 cab sleeping', states: [{ id: 'TR2', at: 23.65, follow: true }, { id: 'TR2', coupledTo: 'TR1' }], etcs: { train: 'TR1', mode: 'SB', level: '2', speedKmh: 0, trains: [{ train: 'TR2', mode: 'SL', label: 'TR2 coupled, cab sleeping' }], message: 'Coupled; new train data L 250 m (M129)', radio: [{ rbc: 'RBC1', session: 'open' }] },
    uml: ['T2 -> T2: coupled to TR1, desk closed: SL', 'T2 -> R: M156 Termination of communication session', 'T -> R: M129 Validated train data + P11 (L 250 m)', 'R -> T: M8 Acknowledgement of train data'], text: T('TR2 couples to TR1; TR2 cab goes to sleeping; TR1 enters new train data (250 m).', 'one consist of 250 m (not an overlap).') },
  { name: 'Joined train runs: one MA', routes: ['R2'], states: [{ id: 'TR1', at: 24.6, follow: true }, { id: 'TR2', at: 24.45, follow: true }], etcs: { train: 'TR1', routes: ['R2'], mode: 'FS', level: '2', speedKmh: 40, overlapM: 50, trains: [{ train: 'TR2', mode: 'SL' }], message: 'Joined train (250 m): MA to MB5', radio: [{ rbc: 'RBC1', session: 'open' }] },
    uml: ['T -> R: M132 MA request', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('The joined train runs on one MA for the whole length.', 'FS, both units move together.') },
  { name: 'Splitting: two trains', states: [{ id: 'TR2', coupledTo: '' }, { id: 'TR1', at: 24.8, follow: true }], etcs: { train: 'TR1', routes: ['R2'], mode: 'FS', level: '2', speedKmh: 10, overlapM: 50, trains: [{ train: 'TR2', mode: 'SB', label: 'TR2: new Start of Mission' }], message: 'Split: new train data L 150 m; TR2 SoM', radio: [{ rbc: 'RBC1', session: 'open' }] },
    uml: ['T -> R: M129 Validated train data + P11 (L 150 m)', 'T2 -> T2: desk opened: SB, Start of Mission', 'T2 -> R: M155 Initiation of communication session'], text: T('The units are split; each part enters its train data; TR2 starts its own mission.', 'two trains, TR2 in SB.') },
]));

// 25 Sleeping / passive shunting
procs.push(proc('25', 'sleeping-passive-shunting', 'Sleeping and Passive shunting', l2Line({ trains: [
  { id: 'TR1', track: 'T1', at: 21.6, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 100, maxSpeed: 160 },
  { id: 'TR2', track: 'T1', at: 21.5, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 80, maxSpeed: 160 }] }),
  [ixlRbc(), { tool: 'set_states', input: { items: [{ id: 'TR2', coupledTo: 'TR1' }] } }], {}, ['participant "TR1 (OBU leading)" as T', 'participant "TR2 (OBU)" as T2', 'participant RBC1 as R', 'participant Interlocking as I'], [
  { name: 'Multiple traction: TR2 sleeping', routes: ['R1', 'R2'], states: [{ id: 'TR1', at: 21.6, follow: true }, { id: 'TR2', at: 21.5, follow: true }], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 80, overlapM: 50, trains: [{ train: 'TR2', mode: 'SL', label: 'TR2 sleeping (no own supervision)' }], message: 'FS (leading); TR2 in SL', radio: R('open') },
    uml: ['T2 -> T2: sleeping input active: SL', 'R -> T: M3 MA + P15 (EoA MB5)'], text: T('Two engines in multiple traction: TR1 leads and supervises, TR2 is sleeping.', 'TR2 in **SL**, one MA for the consist.') },
  { name: 'Running, sleeping unit follows', states: [{ id: 'TR1', at: 23.3, follow: true }, { id: 'TR2', at: 23.2, follow: true }], etcs: { routes: ['R2'], mode: 'FS', level: '2', speedKmh: 120, overlapM: 50, trains: [{ train: 'TR2', mode: 'SL' }], message: 'FS; TR2 SL', radio: R('open') },
    uml: ['T -> R: M136 Position report + P0 (LRBG BG2)'], text: T('The consist runs; the sleeping unit reports nothing.', 'TS2 occupied by the consist.') },
  { name: 'Shunting: TR2 passive shunting', states: [{ id: 'TR1', at: 23.6, follow: true }, { id: 'TR2', at: 23.5, follow: true }], etcs: { mode: 'SH', level: '2', speedKmh: 20, trains: [{ train: 'TR2', mode: 'PS', label: 'TR2 passive shunting' }], message: 'SH (V_NVSHUNT 30 km/h); TR2 PS', radio: R('closed') },
    uml: ['T -> R: M130 Request for shunting', 'R -> T: M28 SH authorised', 'T2 -> T2: PS (passive shunting)', 'T -> R: M156 Termination of communication session'], text: T('For shunting TR1 goes to SH; the non-leading TR2 goes to passive shunting.', 'TR1 **SH**, TR2 **PS**.') },
  { name: 'End: cab opened, SB', etcs: { mode: 'SH', level: '2', speedKmh: 0, trains: [{ train: 'TR2', mode: 'SB', label: 'TR2 cab opened: SB' }], message: 'TR2 desk opened: SL/PS to SB', radio: R('closed') },
    uml: ['T2 -> T2: desk opened: SB'], text: T('Opening the desk in TR2 ends SL / PS.', 'TR2 in **SB**.') },
]));

// 26 Non leading
procs.push(proc('26', 'non-leading', 'Non Leading', l2Line({ trains: [
  { id: 'TR1', track: 'T1', at: 21.6, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 },
  { id: 'TR2', track: 'T1', at: 21.4, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 30, maxSpeed: 120 }] }),
  [ixlRbc(), { tool: 'set_states', input: { items: [{ id: 'TR2', coupledTo: 'TR1' }] } }], {}, ['participant "TR1 (OBU leading)" as T', 'participant "TR2 (OBU banking)" as T2', 'participant RBC1 as R', 'participant Interlocking as I'], [
  { name: 'TR2 driver selects NL', states: [{ id: 'TR1', at: 21.6, follow: true }, { id: 'TR2', at: 21.4, follow: true }], etcs: { train: 'TR2', mode: 'SB', level: '2', speedKmh: 0, trains: [{ train: 'TR1', mode: 'FS', label: 'TR1 leading' }], message: 'TR2: NL selected (banking engine)' },
    uml: ['T2 -> T2: desk open, driver selects Non Leading'], text: T('A banking engine TR2 (30 m) is coupled at the rear of TR1; its driver selects NL.', 'TR2 still SB until NL is accepted.') },
  { name: 'Mode NL', etcs: { train: 'TR2', mode: 'NL', level: '2', speedKmh: 0, trains: [{ train: 'TR1', mode: 'FS', label: 'TR1 leading' }], message: 'TR2 Non Leading: no supervision of its own' },
    uml: ['T2 -> T2: NL input active: mode NL', 'T2 -> R: M136 Position report + P0 (mode NL)'], text: T('TR2 in NL: it does not supervise; TR1 leads.', 'TR2 **NL**.') },
  { name: 'Running: TR1 FS, TR2 NL', routes: ['R1', 'R2'], states: [{ id: 'TR1', at: 22.95, follow: true }, { id: 'TR2', at: 22.75, follow: true }], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '2', speedKmh: 100, overlapM: 50, trains: [{ train: 'TR2', mode: 'NL' }], message: 'TR1 FS (MA to MB5); TR2 NL', radio: R('open') },
    uml: ['R -> T: M3 MA + P15 (EoA MB5)'], text: T('The leading train runs in FS; TR2 banks in NL.', 'TS1 occupied by the consist.') },
  { name: 'NL ends: SB', etcs: { train: 'TR2', mode: 'SB', level: '2', speedKmh: 0, trains: [{ train: 'TR1', mode: 'FS' }], message: 'TR2: NL ended at standstill: SB' },
    uml: ['T2 -> T2: NL input removed at standstill: SB'], text: T('At standstill NL ends in TR2.', 'TR2 **SB**.') },
]));

// 27 Isolation
procs.push(proc('27', 'isolation', 'Isolation', l1Line(), [ixlPark], { create: [5, 12, 21, 27] }, UML_L1, [
  { name: 'On-board isolated (IS)', states: [mv(20.8)], etcs: { mode: 'IS', level: '1', confidence: false, message: 'ETCS isolated: no supervision, national procedures' },
    uml: ['D -> T: isolation switch: IS'], text: T('The on-board is isolated (fault).', 'mode **IS**, no supervision; national operating rules.') },
  { name: 'Running isolated on lineside signals', routes: ['R1'], states: [mv(22.3)], etcs: { mode: 'IS', level: '1', confidence: false, speedKmh: 60, message: 'IS: lineside signals only' },
    uml: ['I -> I: route R1 set, S1 proceed', 'D -> D: obeys S1, no ETCS reaction to BG1'], text: T('The train runs on lineside signals; balise groups are ignored.', 'S1 back to stop, TS1 occupied.') },
  { name: 'Isolation removed: SB', states: [mv(22.6)], etcs: { mode: 'SB', level: '1', confidence: false, speedKmh: 0, message: 'Isolation removed: SB; new Start of Mission' },
    uml: ['D -> T: isolation switch off (standstill)', 'T -> T: power-up tests: SB'], text: T('At standstill the isolation is removed.', 'mode **SB**, a new Start of Mission follows.') },
  { name: 'Start of Mission: SR', routes: ['R2'], states: [mv(22.7)], etcs: { mode: 'SR', level: '1', confidence: false, speedKmh: 20, message: 'SoM: SR acknowledged (V_NVSTFF 40 km/h)' },
    uml: ['D -> T: driver ID, level 1, train data, Start', 'T -> D: acknowledge SR'], text: T('New Start of Mission in Level 1.', 'mode **SR** until BG2 gives P12.') },
]));

// 28 Limited supervision
procs.push(proc('28', 'limited-supervision', 'Limited Supervision', l1Line(), [ixlPark, pk('BG1', [{ nid: 80, vars: { Q_DIR: 1, Q_SCALE: 1, D_MAMODE: 2030, M_MAMODE: 2, V_MAMODE: 100, L_MAMODE: 1500, L_ACKMAMODE: 300, Q_MAMODE: 0 } }])], { create: [5, 12, 21, 27] }, UML_L1, [
  { name: 'L1 FS: P12 + P80 (LS)', routes: ['R1', 'R2'], states: [mv(21.3)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '1', speedKmh: 110, overlapM: 50, modeProfile: { mode: 'LS', from: 'S3', lengthM: 1500, ackM: 300, speedKmh: 100 }, message: 'P12 + P80: LS profile from S3', },
    uml: ['B -> T: BG1 P12 (L1 MA to S5) + P80 (M_MAMODE = LS, V_MAMODE 100 km/h, L_ACKMAMODE 300 m)'], text: T('BG1 gives a Level 1 MA with a Limited Supervision profile from S3.', 'FS, LS profile 1500 m from S3.') },
  { name: 'Acknowledgement window: acknowledge LS', states: [mv(22.8)], etcs: { routes: ['R1', 'R2'], mode: 'FS', level: '1', speedKmh: 100, overlapM: 50, modeProfile: { mode: 'LS', from: 'S3', lengthM: 1500, ackM: 300, speedKmh: 100 }, message: 'Acknowledge Limited Supervision' },
    uml: ['T -> D: acknowledge LS', 'D -> T: ack'], text: T('Inside the acknowledgement window.', 'the driver acknowledges LS.') },
  { name: 'Mode LS', states: [mv(23.4)], etcs: { routes: ['R2'], mode: 'LS', level: '1', speedKmh: 90, overlapM: 50, modeProfile: { mode: 'LS', from: 'S3', lengthM: 1500, ackM: 300, speedKmh: 100 }, message: 'LS: no target information; obey lineside signals' },
    uml: ['T -> T: start of LS profile passed: mode LS'], text: T('Mode LS: the DMI shows no target speed / distance; the driver obeys lineside signals.', 'mode **LS**, ceiling 100 km/h.') },
  { name: 'End of LS profile: FS', routes: ['R3'], states: [mv(25.1)], etcs: { routes: ['R3'], mode: 'FS', level: '1', speedKmh: 90, overlapM: 50, message: 'End of LS profile; P12 from BG3: FS' },
    uml: ['B -> T: BG3 P12 (L1 MA to S7)', 'T -> T: end of LS profile: FS'], text: T('Beyond the LS profile the train returns to FS.', 'mode **FS**, EoA S7.') },
]));

// 29 Track ahead free
procs.push(proc('29', 'track-ahead-free', 'Track ahead free', l2Line({ trains: [{ id: 'TR1', track: 'T1', at: 20.95, direction: 'nominal', etcsLevel: '2', rbc: 'RBC1', length: 200, maxSpeed: 160 }] }), [ixlRbc()], {}, UML_L2, [
  { name: 'SoM done, TS1 not proven free', states: [mv(20.95), { id: 'TS1', state: 'disturbed' }], etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Train accepted; TS1 ahead not proven free', radio: R('open') },
    uml: ['T -> R: M157 SoM position report + P0 (valid)', 'R -> T: M41 Train accepted', 'I -> R: TS1 not proven free (axle counter reset)'], text: T('After Start of Mission the section ahead TS1 is not proven free.', 'no FS MA possible.') },
  { name: 'Track ahead free request (M34)', etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Track ahead free? (M34)', radio: R('open') },
    uml: ['R -> T: M34 Track ahead free request', 'T -> T: DMI: Track Ahead Free?'], text: T('RBC1 asks the driver to confirm that the track ahead is free.', 'DMI shows the TAF question.') },
  { name: 'Driver confirms (M149)', etcs: { mode: 'SB', level: '2', speedKmh: 0, message: 'Track ahead free granted (M149)', radio: R('open') },
    uml: ['T -> T: driver confirms track ahead free', 'T -> R: M149 Track ahead free granted'], text: T('The driver sees the track is clear and confirms.', 'RBC1 can give an MA.') },
  { name: 'MA with OS profile: OS', routes: ['R1'], states: [mv(21.2), { id: 'TS1', state: 'occupied' }], etcs: { routes: ['R1'], mode: 'OS', level: '2', speedKmh: 20, overlapM: 0, modeProfile: { mode: 'OS', from: 'MB1', lengthM: 2000, ackM: 0, speedKmh: 30 }, message: 'MA to MB3 with OS (M3 + P80)', radio: R('open') },
    uml: ['I -> R: route R1 set', 'R -> T: M3 MA + P15 (EoA MB3) + P80 (OS over TS1)'], text: T('RBC1 sends an MA with an OS profile over TS1.', 'mode **OS**, 30 km/h, EoA MB3.') },
]));

// 30 Entry into UN (L1 -> L0)
procs.push(proc('30', 'entry-un', 'Entry into Unfitted L1 to L0', l1Line({ name: 'L1 to L0 transition',
  baliseGroups: [BG('BG1', 20.97, 701), BG('BG2', 22.97, 702)],
  borders: [{ id: 'LB1', type: 'level', track: 'T1', at: 23.6, direction: 'nominal', fromLevel: '1', toLevel: '0' }] }),
  [ixlPark, pk('BG2', [{ nid: 41, vars: { Q_DIR: 1, Q_SCALE: 1, D_LEVELTR: 630, M_LEVELTR: 0, L_ACKLEVELTR: 400 } }])], { create: [5, 12, 21, 27] }, UML_L1, [
  { name: 'L1 FS', routes: ['R1'], states: [mv(22.3)], etcs: { routes: ['R1'], mode: 'FS', level: '1', speedKmh: 80, overlapM: 50, message: 'Level 1 FS, MA to S3' },
    uml: ['B -> T: BG1 P12 (L1 MA to S3)'], text: T('Train in Level 1 FS.', 'EoA S3.') },
  { name: 'BG2 P41: L0 at the border', routes: ['R2'], states: [mv(23.1)], etcs: { mode: 'FS', level: '1', speedKmh: 100, eoa: 'S5', from: 'S3', overlapM: 50, levelTransition: true, message: 'Level 0 at 23+600 announced (P41)' },
    uml: ['I -> I: route R2 set, S3 proceed', 'B -> T: BG2 P41 (L0 at D_LEVELTR 630 m, L_ACKLEVELTR 400 m) + P12 (MA to the border)'], text: T('BG2 at S3 announces the transition to Level 0 at LB1.', 'acknowledgement window in rear of LB1.') },
  { name: 'Acknowledgement window: acknowledge UN', states: [mv(23.4)], etcs: { mode: 'FS', level: '1', speedKmh: 100, eoa: 'S5', from: 'S3', overlapM: 50, levelTransition: true, message: 'Acknowledge UN' },
    uml: ['T -> D: acknowledge UN', 'D -> T: ack'], text: T('The driver acknowledges the transition to Unfitted.', 'acknowledged.') },
  { name: 'Border passed: L0, UN', states: [mv(23.9)], etcs: { mode: 'UN', level: '0', speedKmh: 90, permittedKmh: 100, message: 'Level 0, UN: V_NVUNFIT 100 km/h' },
    uml: ['T -> T: border LB1 passed: level 0, mode UN'], text: T('The front passes LB1.', 'level **0**, mode **UN**, ceiling V_NVUNFIT 100 km/h.') },
]));
