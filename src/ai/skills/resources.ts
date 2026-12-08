/**
 * @file resources.ts
 * @brief Reference texts served as MCP resources (railway-drawer://docs/<id>) and quoted by the
 *        skills: Railway Script grammar, symbol catalogue summary, PL-EN conventions glossary,
 *        ETCS modes / levels / messages glossary and the lessons doc. Pure; Markdown in template
 *        strings (no backticks inside).
 */
import { KINDS } from '../../railway/catalogue';
import { railwayScriptReference } from '../system-prompt';
import { CONNECTOR_PRESET_IDS, LAYOUT_RULE_IDS, TRACKSIDE_TYPE_IDS } from '../tool-defs';
import { LESSONS_MD } from './lessons';
import { NATIONAL_VALUES_MD, RADIO_NOTATION_MD, procedurePhasesMarkdown } from './subset026';
import { RESOURCE_URI_PREFIX } from './names';
import type { ResourceId } from './names';

export const GLOSSARY_MD = `# Railway conventions and glossary (PL - EN - app)

## Conventions of the app
- Positions are kilometre chainages: 12.345 or "12+345". Nominal direction = increasing km = left to
  right on screen; reverse = right to left. Signals stand on the right-hand side of their direction.
- Tracks are horizontal lanes: lane 0 first row, 1 below, -1 above. Main tracks kind main, sidings
  kind siding; buffer stops with bufferStops [start, end].
- Points hand is read from the toe: looking from the toe to the frog, diverging leg to the left =
  left. On screen with the toe on the left: leg up = left, leg down = right.
- Ids: tracks T1, points W1, main signals S1 (or A, B, N1, M1 at PKP stations), shunting signals Tm1,
  marker boards MB1, balise groups BG1, axle counters AC1, joints J1, track sections TC1 (or TS1),
  routes R1, trains TR1, RBC RBC1, level crossings LC1.
- PKP PLK numbering: odd numbers for the nominal (increasing km) direction is "oddNominal"; even for
  reverse. Station tracks: main through tracks 1 and 2, further tracks odd on the odd side. Entry
  signals A, B...; exit signals of track n: Nn / Mn (by direction). renumber_objects applies templates
  ("S{n}", parity oddNominal | evenNominal).

## Vocabulary
| Polish | English | App |
|---|---|---|
| stacja | station | layout with several tracks |
| szlak | line section between stations | tracks with block signals |
| mijanka | passing loop | track + siding between two points |
| tor główny zasadniczy | main through track | track kind main |
| tor boczny | siding | track kind siding |
| rozjazd / zwrotnica | points / switch | points W1 |
| położenie zasadnicze / zwrotne | normal / reverse | position normal / reverse |
| połączenie torów (przejście) | crossover | two partner points |
| semafor wjazdowy / wyjazdowy | entry / exit signal | signal type main |
| semafor odstępowy | block signal | signal type main |
| tarcza manewrowa | shunting signal | signal type shunting |
| wskaźnik W4 / wskaźnik ETCS | ETCS marker board | signal type markerBoard |
| wskaźnik zatrzymania ETCS | ETCS stop marker | signal type etcsStopMarker |
| granica poziomów ETCS / zmiana poziomu | level transition border | borders type level (fromLevel, toLevel) |
| zapowiedź zmiany poziomu | level transition announcement | borders type levelAnnouncement |
| granica NTC / systemu krajowego | NTC border | borders type ntc (ntc: SHP) |
| granica RBC / przekazanie RBC | RBC border (handover) | borders type rbc (fromRbc, toRbc) |
| zapowiedź granicy RBC | RBC border announcement | borders type rbcAnnouncement |
| odcinek izolowany / sekcja | track section | sections TC1 |
| licznik osi | axle counter | axleCounters AC1 |
| styk izolowany | insulated joint | joints J1 |
| balisa / grupa balis | balise / balise group | baliseGroups BG1 |
| przejazd kolejowy | level crossing | levelCrossings LC1 |
| kozioł oporowy | buffer stop | bufferStops |
| peron | platform | place_on_track platform |
| słupek hektometrowy / kilometrowy | km post | place_on_track kmPost |
| wskaźnik prędkości (W8, W9) | speed board | place_on_track speedBoard |
| pochylenie | gradient | track gradient (per mille) |
| przebieg pociągowy / manewrowy | train / shunting route | routes R1 |
| droga ochronna / ześlizg | overlap | route overlap |
| zajęty / wolny / zarezerwowany / zablokowany | occupied / free / reserved / locked | states |
| sygnał stój / jazda / jazda ostrożna | stop / proceed / caution | aspects |
| zezwolenie na jazdę | movement authority (MA) | show_etcs_state routes |
| koniec zezwolenia | end of authority (EoA) | |
| punkt niebezpieczny | supervised location (SvL) / danger point | |
| ograniczenie prędkości (doraźne) | (temporary) speed restriction (TSR) | |
| przejście poziomu | level transition | packet 41 |
| centrala RBC | Radio Block Centre | rbcs RBC1 |
| urządzenia srk / nastawnica | interlocking | library box "Interlocking" |
| pociąg | train | trains TR1 |
| scenariusz / krok | scenario / step | scenarios |
`;

export const ETCS_GLOSSARY_MD = `# ETCS modes, levels, messages (SUBSET-026 summary for drawing scenarios)

Simplified reference for drawing procedures (SUBSET-026 chapter 4 modes, chapter 5 procedures,
chapters 7 and 8 packets and messages). Use it for step texts, DMI messages and UML sequences; it is
not a specification.

## Levels
- L0: ETCS-fitted train on an unfitted line; supervision of the max speed only (mode UN).
- NTC (STM): national system supervises (mode SN), e.g. SHP in Poland.
- L1: MA from balises (packet 12) / Euroloop / radio infill; trackside signals stay.
- L2: MA by radio from the RBC (message 3), train position reports (message 136); marker boards.
- L3: as L2 with train integrity; train-borne position, moving block.
- Level transition: announced by packet 41 (level transition order) on a balise group in advance,
  executed at the border (D_LEVELTR), acknowledged by the driver within L_ACKLEVELTR (the window in
  rear of the border: show_etcs_state levelTransition). Going to L2 the train opens the RBC session
  first (packet 42 session management, or 131 RBC transition order).

## Modes (abbreviation, name, typical entry)
- SB Stand By: power on / desk opened; no movement supervision.
- FS Full Supervision: valid MA + train data + track description; full braking curves.
- OS On Sight: MA with an on-sight section (occupied track ahead); ceiling speed (e.g. 30 km/h).
- SR Staff Responsible: no MA, driver authorised (L2: RBC message 2 SR authorisation, or override);
  SR ceiling speed (e.g. 40 km/h) and SR distance.
- LS Limited Supervision: MA with LS mode profile; lineside signals obeyed.
- SH Shunting: requested by driver, authorised by RBC (message 28) or trackside; refused by message
  27.
- UN Unfitted: Level 0.
- SN National System: Level NTC.
- TR Trip: train passed EoA / stop marker / emergency stop received; emergency brake until stop.
- PT Post Trip: after trip and driver acknowledgement; may reverse a short distance.
- RV Reversing: reversing area (P138), limited distance D_REVERSE and speed V_REVERSE (P139); the
  train runs against its orientation (show_etcs_state modeProfile {mode: "RV"}).
- Change of cab: the train orientation is reversed (set_states {id, direction: "reverse"}: the front
  becomes the old rear end).
- Joining / splitting, multiple traction: the vehicles are one consist (set_states coupledTo).
- PS Passive Shunting, SL Sleeping (non-leading cab of a multiple unit, no supervision of its own),
  NL Non Leading, IS Isolation, SF System Failure, NP No Power.
- AD (ATO) and SM (supervised manoeuvre) are shown as given.

## Typical mode transitions
SB to FS / SR / OS / SH (Start of Mission); FS to OS / LS (MA with mode profile); FS / OS / SR to TR
(EoA passed, emergency stop, balise read in wrong direction); TR to PT (acknowledgement); PT to SR /
FS (new MA); any to SB at End of Mission; FS to SH (shunting request accepted); SB to SL (sleeping).

## RBC session and radio messages (message number, direction, name)
Train to RBC: 155 initiation of a communication session; 159 session established; 157 SoM position
report; 129 validated train data; 132 MA request; 136 train position report; 130 request for
shunting; 137 request to shorten MA is granted; 138 request to shorten MA is rejected; 147
acknowledgement of emergency stop; 149 track ahead free granted; 150 end of mission; 154 no
compatible version supported; 156 termination of a communication session.
RBC to Train: 32 RBC / RIU system version (configuration determination); 8 acknowledgement of
train data; 41 train accepted; 40 train rejected; 43 SoM position report confirmed by RBC; 3 movement
authority; 33 MA with shifted location reference; 2 SR authorisation; 9 request to shorten MA; 15
conditional emergency stop; 16 unconditional emergency stop; 18 revocation of emergency stop; 24
general message (packets such as 21, 27, 57, 58); 27 SH refused; 28 SH authorised; 6 recognition of
exit from TRIP mode; 34 track ahead free request; 37 infill MA; 38 initiation of a communication
session (RBC side); 39 acknowledgement of termination of a communication session; 45 assignment of
coordinate system.
Handover (RBC-RBC): handing-over RBC sends packet 131 (RBC transition order) in the MA, the train
opens a second session with the accepting RBC (155/32/159), reports at the border, the handing-over
RBC terminates its session (156/39).

## Balise packets used by the app (packet number, name, key variables)
- 5 linking: D_LINK, NID_BG, Q_LINKORIENTATION, Q_LINKREACTION, Q_LOCACC (location accuracy).
- 12 Level 1 MA: V_LOA, L_ENDSECTION, sections.
- 21 gradient profile: D_GRADIENT, Q_GDIR, G_A (per mille).
- 27 international static speed profile: D_STATIC, V_STATIC.
- 41 level transition order: D_LEVELTR, M_LEVELTR (0 L0, 1 NTC, 2 L1, 3 L2, 4 L3), L_ACKLEVELTR.
- 42 session management: Q_RBC (establish / terminate), NID_C, NID_RBC, NID_RADIO, Q_SLEEPSESSION.
- 80 mode profile: D_MAMODE, M_MAMODE (OS / SH / LS), V_MAMODE, L_MAMODE, L_ACKMAMODE.
- 131 RBC transition order: D_RBCTR (handover border), NID_C, NID_RBC (next RBC), NID_RADIO.
- 138 reversing area (D_STARTREVERSE, L_REVERSEAREA), 139 reversing supervision (D_REVERSE, V_REVERSE).
- 132 danger for shunting, 137 stop if in SR (Q_SRSTOP).

## Position and confidence
- LRBG: last relevant balise group, the reference of every position report.
- Confidence interval = Q_LOCACC of the LRBG + odometry error (e.g. 5 % of the distance since the
  LRBG); min / max safe front end = estimated front minus / plus the interval. It grows while the
  train runs and resets when the next linked balise group is read.
- Unknown position (SoM without stored LRBG): RBC answers with SR authorisation until the first
  balise group is read; then FS with an MA.
- After running over points onto a branch / siding the LRBG stays the group read on the main track
  (the distance counts over the points).
- Change of orientation (change of cab, step state direction): the LRBG is the balise group ahead of
  the new front (the one last read), not the one behind it, until the new front passes a group;
  none ahead: position unknown. show_etcs_state applies this by itself.

## MA and braking
- MA: EoA (end of authority, usually a marker board / signal), SvL (supervised location: end of the
  overlap or danger point), release speed, sections with timers, mode profiles.
- Braking curves: EBD (emergency brake deceleration to the SvL / EoA), EBI (emergency brake
  intervention), SBI (service brake intervention), W (warning), P (permitted), I (indication).
  show_etcs_state and get_speed_profile draw a simplified MRSP / permitted / SBI / EBI / EBD.
- Mode ceilings: SR V_NVSTFF, SH V_NVSHUNT, OS V_NVONSIGHT (or V_MAMODE), LS V_NVLIMSUPERV (or
  V_MAMODE), RV V_REVERSE limit the MRSP; show_etcs_state applies them and reports overspeed.

## DMI information worth showing per step
Mode and level symbols, V (actual) / V perm, target distance and target speed, text messages ("SR
authorised", "Level 2 announced", "Train data accepted"), acknowledgement requests (level
transition, OS, SR, trip).

## SUBSET-026 chapter 5 procedures (phase lists: one scenario step per phase)
${procedurePhasesMarkdown()}

${NATIONAL_VALUES_MD}

${RADIO_NOTATION_MD}
`;

export function symbolsMarkdown(): string {
  const kinds = KINDS.map((k) => `- ${k.id} (${k.label}): ids ${k.idPrefix}1, ${k.idPrefix}2 ...`).join('\n');
  return `# Symbol catalogue summary

## Railway objects (Railway Script lists; drawn with the ERTMS library symbols in standard sizes)
${kinds}

Drawn by apply_railway_script; never place these as free shapes. States and aspects: set_states,
routes.

## Trackside items (place_on_track types)
${TRACKSIDE_TYPE_IDS.join(', ')}: placed beside a track at a km (or from / to for platforms, bridges,
tunnels); the side is chosen automatically unless side is given.

## Library shapes (add_shapes; find ids with search_shapes or list_libraries then list_library_shapes)
- ertms: ERTMS/ETCS symbols (the same as the Railway Script ones; use for legends).
- etcs-extra: ERTMS/ETCS extras (RBC, LEU, GSM-R, boards).
- rail-pl: Polish signalling (PKP PLK) signals, indicators W4, W8, W9 and boards.
- track-layout: platforms, km posts, crossovers, speed and gradient boards.
- General draw.io palettes (Rectangle, Ellipse, Text ...), and with includeDrawio the "More shapes"
  sets (UML, network).

## Connectors (connect_cells / add_shapes edges presets)
${CONNECTOR_PRESET_IDS.join(', ')}.

## Visual checks (check_layout rules)
${LAYOUT_RULE_IDS.join(', ')}.
`;
}

export interface ResourceDoc {
  id: ResourceId;
  uri: string;
  title: string;
  description: string;
  text: () => string;
}

const doc = (id: ResourceId, title: string, description: string, text: () => string): ResourceDoc => ({ id, uri: `${RESOURCE_URI_PREFIX}${id}`, title, description, text });

export const RESOURCES: readonly ResourceDoc[] = [
  doc('railway-script', 'Railway Script grammar', 'Railway Script (railwayScript: 1) grammar, keys per list and built-in examples.', railwayScriptReference),
  doc('symbols', 'Symbol catalogue', 'Railway object kinds, trackside item types, libraries, connector presets and check_layout rules.', symbolsMarkdown),
  doc('glossary', 'Conventions and PL-EN glossary', 'Railway conventions of the app (km, direction, hand, ids, PKP numbering) and a Polish-English glossary.', () => GLOSSARY_MD),
  doc('etcs-glossary', 'ETCS modes, levels and messages', 'ETCS levels, modes and transitions, RBC messages, balise packets, position confidence, MA and braking curves, chapter 5 procedures.', () => ETCS_GLOSSARY_MD),
  doc('lessons', 'Drawing lessons', 'Pitfalls met when drawing with these tools and the rules that avoid them.', () => LESSONS_MD),
];

export function getResource(uriOrId: string): ResourceDoc | undefined {
  const id = uriOrId.startsWith(RESOURCE_URI_PREFIX) ? uriOrId.slice(RESOURCE_URI_PREFIX.length) : uriOrId;
  return RESOURCES.find((r) => r.id === id);
}
