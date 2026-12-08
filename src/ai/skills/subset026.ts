/**
 * @file subset026.ts
 * @brief SUBSET-026 chapter 5 reference for the AI skills: one phase list per procedure (what each
 *        scenario step shows: mode, level, messages with their packets, states), the national values
 *        the procedures use, and the notation for radio messages with packets. Rendered into the
 *        subset026-procedure-scenario prompt and the etcs-glossary resource. Paraphrased from UNISIG
 *        SUBSET-026 (Baseline 3); section numbers only where we are sure, otherwise "verify against
 *        the spec": the specification text is authoritative.
 */

export interface S026Procedure {
  /** Short id used in the lists ("som-l2"). */
  id: string;
  title: string;
  /** SUBSET-026 section when certain; null = verify against the spec. */
  section: string | null;
  /** One entry per scenario step: "phase: what to show (messages + packets, mode, states)". */
  phases: string[];
  /** Drawing hint (objects the layout needs, how to show it). */
  draw?: string;
}

/** Every chapter 5 procedure a scenario may show (the 30 of the SUBSET-026 skill test and a few more). */
export const S026_PROCEDURES: readonly S026Procedure[] = [
  {
    id: 'som-l2-valid',
    title: 'Start of Mission, Level 2, position valid',
    section: '5.4',
    phases: [
      'SB, desk open, driver ID, level 2; stored LRBG valid',
      'session: M155 → M32 → M159; M157 SoM position report + P0 (Q_STATUS valid); M43 position confirmed',
      'train data M129 + P11 → M8; M41 train accepted',
      'Start: M132 MA request → M3 MA + P15 + P21 + P27 (route set by the IXL); mode FS',
      'BG passed: M136 + P0 (new LRBG), confidence resets; FS',
    ],
  },
  {
    id: 'som-l2-invalid',
    title: 'Start of Mission, Level 2, position invalid / unknown (SR then FS)',
    section: '5.4',
    phases: [
      'SB, driver ID, level 2; position invalid or unknown (confidence false)',
      'session M155 / M32 / M159; M157 + P0 (Q_STATUS invalid / unknown)',
      'M129 + P11 → M8, M41',
      'Start: M132 → M2 SR authorisation (D_SR, optional P63 list of balises); mode SR, V_NVSTFF, SR distance',
      'first BG: M136 + P0 (position known) → M3 MA; FS',
    ],
  },
  {
    id: 'som-l1',
    title: 'Start of Mission, Level 1',
    section: '5.4',
    phases: [
      'SB, driver ID, level 1 (no radio session)',
      'train data entered (no RBC)',
      'Start: mode SR (acknowledge), V_NVSTFF; signal ahead may already show proceed',
      'BG at the signal: P12 Level 1 MA + P21 + P27 (+ P5 linking); mode FS',
      'next BG / signal: MA extended (P12); the passed signal back to stop',
    ],
  },
  {
    id: 'som-l0',
    title: 'Start of Mission, Level 0 (UN)',
    section: '5.4',
    phases: ['SB, driver ID, level 0', 'Start: acknowledge UN; ceiling V_NVUNFIT, no MA', 'running in UN: lineside signals only, national values supervised', 'BG with P41 announces a level change (optional)'],
  },
  {
    id: 'eom',
    title: 'End of Mission',
    section: null,
    phases: ['standstill in FS / SR / OS (routes release keeps the train\'s section occupied)', 'desk closed / driver ends the mission: M150 End of Mission; mode SB', 'session terminated: M156 → M39 (the radio link closes; draw no radio edge any more)'],
  },
  {
    id: 'sh-driver',
    title: 'Shunting initiated by the driver',
    section: null,
    phases: [
      'standstill (SB / FS), driver selects SH',
      'L2/3: M130 request for shunting (+ P0); RBC asks the IXL for the shunting area (route of shunting signals)',
      'M28 SH authorised (+ P49 list of balises for the SH area) or M27 SH refused; mode SH, ceiling V_NVSHUNT, no MA; points set, shunting signal shows shunt',
      'session terminated M156 / M39; shunting movement (move the train with follow so the sections follow it; onto the siding with track)',
      'driver leaves SH at standstill: SB; a new Start of Mission is needed',
    ],
    draw: 'A siding with points and a shunting signal; the shunting route (routes tool) must start at the shunting signal, not at the main signal.',
  },
  {
    id: 'sh-trackside',
    title: 'Shunting ordered by trackside (mode profile SH)',
    section: null,
    phases: [
      'FS, M3 MA + P80 mode profile (M_MAMODE = SH, D_MAMODE, L_ACKMAMODE)',
      'acknowledgement window reached: DMI asks to acknowledge SH',
      'start of the profile passed: mode SH, session terminated (M156 / M39)',
      'shunting in the area under lineside control',
    ],
  },
  {
    id: 'override',
    title: 'Override (passing an EoA / stop marker)',
    section: null,
    phases: [
      'train stopped at the EoA (marker board / signal at stop), FS / SR',
      'driver selects override: trip suppressed; speed V_NVSUPOVTRP, distance D_NVOVTRP, time T_NVOVTRP; mode SR (or stays UN / SN)',
      'EoA passed without trip (show the passed marker as the override point)',
      'new MA (M3 / P12) or the override ends at D_NVOVTRP / T_NVOVTRP',
    ],
  },
  {
    id: 'sr-stop',
    title: 'Stop if in Staff Responsible (P137)',
    section: null,
    phases: ['SR after SoM / override', 'BG with P137 (Q_SRSTOP = stop) ahead', 'BG read in SR: trip (mode TR, emergency brake)', 'acknowledgement: PT', 'new MA / SR authorisation'],
  },
  {
    id: 'entry-fs',
    title: 'Entry into Full Supervision',
    section: null,
    phases: ['SR / OS / LS / SH with valid train data and position', 'M3 MA (L2) or P12 (L1) with the SSP and gradient covering the train', 'mode FS: DMI shows target and permitted speed', 'running in FS'],
  },
  {
    id: 'entry-os',
    title: 'Entry into On Sight',
    section: null,
    phases: ['FS, the section ahead occupied (other train)', 'M3 MA + P80 (M_MAMODE = OS, V_MAMODE or V_NVONSIGHT, L_ACKMAMODE)', 'acknowledgement window: acknowledge OS', 'start of the OS profile passed: mode OS'],
  },
  {
    id: 'sr',
    title: 'Staff Responsible',
    section: null,
    phases: ['authorisation: M2 (L2, D_SR) or driver selection (L1 / L0 to L1)', 'mode SR: V_NVSTFF, SR distance D_NVSTFF / D_SR', 'BGs in the list (P63) are passed; others trip the train', 'MA received: FS'],
  },
  {
    id: 'trip',
    title: 'Train Trip and Post Trip',
    section: null,
    phases: ['FS, EoA ahead', 'EoA passed (front beyond the EoA) or emergency stop: mode TR, emergency brake until standstill', 'driver acknowledges: PT (may move back up to D_NVPOTRP)', 'M132 → M6 exit from trip recognised, then M3 MA: FS'],
  },
  {
    id: 'trip-l1',
    title: 'Train trip after passing the EoA (Level 1)',
    section: null,
    phases: ['L1 FS, signal at stop ahead (EoA at the signal; red lamp)', 'EoA passed: TR (the signal is still at stop)', 'standstill, acknowledgement: PT', 'SR (driver selection, written order)', 'next BG with P12: FS'],
  },
  {
    id: 'cab-change',
    title: 'Changing of the cab / train orientation',
    section: null,
    phases: ['standstill, cab A closed: SB / NP', 'cab B opened, driver ID; position valid with the orientation reversed: set_states {id: "TR1", direction: "reverse"} (front = old rear end, occupancy kept)', 'session (L2), train data', 'Start: MA in the reverse direction (M3) or SR'],
    draw: 'Signals / marker boards of the reverse direction and a route for it; after the turn show_etcs_state shows the front at the old rear end and the MA in the reverse direction.',
  },
  {
    id: 'reversing',
    title: 'Reversing (RV)',
    section: null,
    phases: ['FS in a reversing area given by P138 (D_STARTREVERSE, L_REVERSEAREA) + P139 (D_REVERSE, V_REVERSE)', 'standstill, driver selects RV (direction controller reverse)', 'mode RV: max V_REVERSE, max D_REVERSE (show_etcs_state modeProfile {mode: "RV"}: the area, V_REVERSE and D_REVERSE from the packets; move the train back with set_states at + follow)', 'RV ends: new MA (FS) or the area / distance is exhausted (trip)'],
  },
  {
    id: 'l0-l1',
    title: 'Level transition L0 → L1',
    section: '5.10',
    phases: ['L0 UN', 'BG with P41 (M_LEVELTR = L1, D_LEVELTR, L_ACKLEVELTR) announcing the border', 'acknowledgement window: acknowledge L1 (show_etcs_state levelTransition: true)', 'border passed: L1; P12 MA from the BG at the border → FS (or SR)'],
    draw: 'Draw the level border (a border object / board at D_LEVELTR). No RBC: the Interlocking box goes on the row above the layout (add_shapes place {park: true}).',
  },
  {
    id: 'l1-l2',
    title: 'Level transition L1 → L2',
    section: '5.10',
    phases: ['L1 FS with P12', 'BG with P42 (Q_RBC establish, NID_RBC, NID_RADIO): session M155 / M32 / M159, M129 / M8', 'P41 (L2 at D_LEVELTR) read; M3 MA into L2', 'border passed: level 2, M136 + P0', 'running in L2, sections released behind'],
  },
  {
    id: 'l2-l1',
    title: 'Level transition L2 → L1',
    section: '5.10',
    phases: ['L2 FS', 'M24 + P41 (L1 at the border) or a BG with P41; MA to the border', 'acknowledgement window: acknowledge L1 (levelTransition {border, ackM})', 'border passed: L1, P12 from the BG beyond; session terminated (M156 / M39)'],
  },
  {
    id: 'l2-ntc',
    title: 'Level transition L2 → NTC',
    section: '5.10',
    phases: ['L2 FS', 'M24 + P41 (M_LEVELTR = NTC, NID_NTC) + P44 national data; STM ready', 'acknowledgement window', 'border passed: level NTC, mode SN; session terminated'],
  },
  {
    id: 'rbc-handover',
    title: 'RBC / RBC handover',
    section: '5.15',
    phases: [
      'L2 FS supervised by RBC1 (session 1 open)',
      'M3 MA + P131 RBC transition order (D_RBCTR, NID_C, NID_RBC = RBC2, NID_RADIO): MA to the border',
      'second session with RBC2: M155 / M32 / M159 (two radio links open)',
      'border passed: M136 + P0 to both RBCs; RBC2 gives M3 MA beyond the border',
      'RBC1 terminates: M156 / M39 (only the RBC2 link stays)',
    ],
    draw: 'RBC2 beside RBC1, not on the RBC1–IXL link; one radio link per RBC; an RBC border marker at D_RBCTR.',
  },
  {
    id: 'es-conditional',
    title: 'Conditional emergency stop (M15)',
    section: null,
    phases: ['FS', 'M15 conditional emergency stop (stop location): EoA shortened if not yet passed', 'M147 acknowledgement of emergency stop', 'M18 revocation, MA restored (M3)'],
  },
  {
    id: 'es-unconditional',
    title: 'Unconditional emergency stop (M16)',
    section: null,
    phases: ['FS', 'M16 unconditional emergency stop: TR immediately, emergency brake', 'M147 acknowledgement; standstill, PT after the driver acknowledges', 'M18 revocation, M6 / M3 new MA'],
  },
  {
    id: 'joining-splitting',
    title: 'Joining and splitting',
    section: null,
    phases: ['two trains (two train objects with their length: drawn to scale), the joining one in OS / SH towards the other', 'coupled: set_states {id: "TR2", coupledTo: "TR1"} (one consist, not an overlap); the rear cab to SL (sleeping), new train data (length) M129', 'joined train runs: one MA for the whole length (moving one vehicle moves the consist)', 'splitting: coupledTo "" , new train data per part, each part a Start of Mission'],
  },
  {
    id: 'sleeping-ps',
    title: 'Sleeping / Passive shunting',
    section: null,
    phases: ['multiple traction: the leading cab supervises, the other cab SL (no supervision of its own)', 'passive shunting: PS on the non-leading engine during shunting', 'end: SL / PS back to SB when the cab is opened'],
  },
  {
    id: 'non-leading',
    title: 'Non Leading',
    section: null,
    phases: ['driver selects NL in the second engine (banking / tandem)', 'mode NL: the leading train supervises', 'running: TR1 FS, TR2 NL', 'NL ends: SB'],
  },
  {
    id: 'isolation',
    title: 'Isolation',
    section: null,
    phases: ['on-board isolated (IS): no supervision, national procedures', 'running isolated (lineside signals)', 'isolation removed: SB, new Start of Mission'],
  },
  {
    id: 'ls',
    title: 'Limited Supervision',
    section: null,
    phases: ['FS / L1, M3 / P12 MA + P80 (M_MAMODE = LS, V_MAMODE or V_NVLIMSUPERV)', 'acknowledgement window: acknowledge LS', 'mode LS: no target information on the DMI, the driver obeys lineside signals', 'end of the LS profile: FS'],
  },
  {
    id: 'track-ahead-free',
    title: 'Track ahead free',
    section: null,
    phases: ['SoM / OS in L2 with a section ahead occupied or not proven free', 'M34 track ahead free request', 'driver confirms: M149 track ahead free granted', 'M3 MA (FS / OS)'],
  },
  {
    id: 'entry-un',
    title: 'Entry into Unfitted (L1 → L0)',
    section: '5.10',
    phases: ['L1 FS', 'P41 (L0 at the border)', 'acknowledgement window: acknowledge UN', 'border passed: level 0, mode UN, ceiling V_NVUNFIT'],
  },
  {
    id: 'shorten-ma',
    title: 'Shortening of the MA on request of the RBC',
    section: null,
    phases: ['FS with an MA', 'M9 request to shorten MA (new EoA)', 'M137 granted (EoA shortened) or M138 rejected', 'running to the new EoA'],
  },
];

/** Markdown of the phase lists (one bullet per procedure, phases numbered). */
export function procedurePhasesMarkdown(): string {
  return S026_PROCEDURES.map((p) => {
    const where = p.section ? `SUBSET-026 ${p.section}` : 'section: verify against the spec';
    const phases = p.phases.map((x, i) => `${i + 1} ${x}`).join('; ');
    return `- ${p.title} (${where}): ${phases}.${p.draw ? ` Draw: ${p.draw}` : ''}`;
  }).join('\n');
}

/** National values (packet 3) the chapter 5 procedures use; defaults only where we are sure. */
export const NATIONAL_VALUES_MD = `## National values (packet 3; used by the procedures; check the project's values)
- V_NVSHUNT: ceiling speed in Shunting (default 30 km/h).
- V_NVSTFF: ceiling speed in Staff Responsible (default 40 km/h).
- D_NVSTFF: max distance in SR without an SR distance from the RBC (default infinite).
- V_NVONSIGHT: ceiling speed in On Sight when V_MAMODE says "national" (default 30 km/h).
- V_NVLIMSUPERV: ceiling speed in Limited Supervision when V_MAMODE says "national" (default 100 km/h).
- V_NVUNFIT: ceiling speed in Unfitted (default 100 km/h).
- V_NVREL: release speed when the trackside gives "national" (default 40 km/h).
- D_NVROLL: roll-away / reverse movement protection distance (default 2 m).
- V_NVSUPOVTRP: ceiling speed while override (trip suppression) is active (default 30 km/h).
- V_NVALLOWOVTRP: speed below which override may be selected (default 0 km/h = standstill).
- D_NVOVTRP: max distance with override active (default 200 m); T_NVOVTRP: max time (default 60 s).
- D_NVPOTRP: max distance for the reverse movement in Post Trip (default 200 m).
- Q_NVEMRRLS: whether the emergency brake may be released before standstill (verify the default).
- Q_NVSBTSMPERM, Q_NVGUIPERM, Q_NVSBFBPERM, Q_NVINHSMICPERM: permissions for the braking curves.
- T_NVCONTACT / M_NVCONTACT: radio supervision timer and the reaction when it expires.
- A_NVMAXREDADH1..3, M_NVAVADH, M_NVEBCL, K_NVKRINT…: adhesion and braking-model values.
Write the values used in the step text (e.g. "SH, V_NVSHUNT 30 km/h"). show_etcs_state limits the chart and
V perm to these ceilings (defaults above; give nationalValues {V_NVSHUNT, V_NVSTFF, V_NVONSIGHT,
V_NVLIMSUPERV} when the project's differ) and warns about overspeed.`;

/** How to write a radio message with its packets in UML / step text / the DMI message. */
export const RADIO_NOTATION_MD = `## Radio messages with packets (notation for UML, step text and DMI messages)
Write "M<message> <name> + P<packet> (<name>) + ...", e.g.
- "R -> T: M3 MA + P15 (L2/3 MA) + P21 + P27 + P80 (mode profile OS)"
- "R -> T: M24 General message + P41 (level transition order L1 at 25+100)"
- "R -> T: M3 MA + P131 (RBC transition order: RBC2 at 24+000)" or "M24 + P131"
- "R -> T: M24 + P42 (session management: call RBC2)"; balise: "B -> T: BG2 P42 + P41"
- "R -> T: M28 SH authorised + P49 (list of balises for the SH area)"
- "R -> T: M2 SR authorisation (D_SR) + P63 (list of balises in SR authority)"
- "T -> R: M136 Position report + P0"; "T -> R: M129 Validated train data + P11"
Packets mostly sent by radio: P0 / P1 position report (train to track), P11 train data, P3 national values, P15 Level
2/3 MA, P57 / P58 MA request / position report parameters, P49, P63, P88 level crossing, P90 track
ahead free up to the L2/3 transition. Balise packets (P5, P12, P41, P42, P80, P131, P137, P138, P139)
can be stored on a balise group with set_balise_packets; packets of radio messages are written in the text
only (no tool stores them).`;
