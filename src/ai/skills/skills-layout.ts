/**
 * @file skills-layout.ts
 * @brief Layout skills: draw-station, draw-line-section, interlocking-review, pkp-numbering.
 *        Markdown in template strings (no backticks inside); examples are run by skills.test.ts.
 */
import type { Skill, SkillCall } from './types';

/** Two-track station with a crossover, platforms and km posts (the phase-1 drawing "b-station"). */
export const STATION_SCRIPT = {
  name: 'Stacja dwutorowa',
  tracks: [
    { id: 'T1', name: 'tor 1', startKm: 10.0, endKm: 12.0, lane: 0 },
    { id: 'T2', name: 'tor 2', startKm: 10.0, endKm: 12.0, lane: 1 },
  ],
  points: [
    { id: 'W1', track: 'T1', at: 10.8, to: 'T2', hand: 'right' },
    { id: 'W2', track: 'T2', at: 10.95, to: 'T1', hand: 'right' },
  ],
  signals: [
    { id: 'S1', track: 'T1', at: 10.3, direction: 'nominal', type: 'main' },
    { id: 'S3', track: 'T1', at: 11.5, direction: 'nominal', type: 'main' },
    { id: 'S5', track: 'T2', at: 11.5, direction: 'nominal', type: 'main' },
    { id: 'S2', track: 'T2', at: 11.7, direction: 'reverse', type: 'main' },
    { id: 'S4', track: 'T2', at: 10.5, direction: 'reverse', type: 'main' },
  ],
  sections: [
    { id: 'TC1', track: 'T1', from: 10.0, to: 10.3 },
    { id: 'TC2', track: 'T1', from: 10.3, to: 11.5 },
    { id: 'TC3', track: 'T1', from: 11.5, to: 12.0 },
    { id: 'TC4', track: 'T2', from: 10.0, to: 10.5 },
    { id: 'TC5', track: 'T2', from: 10.5, to: 11.7 },
    { id: 'TC6', track: 'T2', from: 11.7, to: 12.0 },
  ],
  routes: [
    { id: 'R1', from: 'S1', to: 'S3' },
    { id: 'R2', from: 'S2', to: 'S4' },
    { id: 'R3', from: 'S1', to: 'S5', via: { W1: 'reverse' } },
  ],
};

export const STATION_TRACKSIDE: SkillCall = {
  tool: 'place_on_track',
  input: {
    items: [
      { id: 'P1', type: 'platform', track: 'T1', from: 11.0, to: 11.3, label: 'Peron 1', side: 'above' },
      { id: 'P2', type: 'platform', track: 'T2', from: 11.0, to: 11.3, label: 'Peron 2' },
      { id: 'KM1', type: 'kmPost', track: 'T1', at: 10.5 },
      { id: 'KM2', type: 'kmPost', track: 'T1', at: 11.0 },
      { id: 'KM3', type: 'kmPost', track: 'T1', at: 11.5 },
    ],
  },
};

const STATION_BODY = `
## Data checklist (collect or choose before drawing)
- Layout type (through station, passing loop, terminal, junction), number of tracks and which are
  main through tracks, km range of the station (entry signals at both ends) and the nominal direction.
- Points: id, km, track, diverging track, hand; crossovers = two partner points facing each other.
- Signals: entry (A / B or S1 / S2), exit per track and direction, shunting signals if asked.
- Detection: track sections covering every track completely (axle counters / joints as from / to or
  plain km), section ids TC1...
- Routes: entry signal, exit signal of the same direction, via for diverging points positions.
- Trackside: platforms (from / to km, label), km posts at round km, buffer stops for dead ends only.

## Steps (tool sequence)
1. list_templates {query: "<layout words, PL or EN>"}: a built-in template may already fit
   (insert_template mode newTab, then adapt). Otherwise build from scratch.
2. apply_railway_script {data: {...}} with tracks, points, signals, sections, routes (complete
   script; nothing changes when it returns errors with line:col). Read result.layout: fix issues now.
3. place_on_track for platforms and km posts (no side: the freer side is chosen; side "above" for a
   platform of the upper track).
4. routes {action: "list"}: every route has a path, sections and points; a refused route usually has
   the wrong direction (exit signal must face the same way as the entry signal).
5. renumber_objects {dryRun: true, ...} when PKP numbering is asked (see skill pkp-numbering).
6. Verify (below), then answer with what was drawn.

## Conventions
- Nominal = increasing km = left to right; nominal signals below the track (ID below), reverse
  signals above (ID above). Signals on the right of their direction of travel.
- Page scale 0.5 for a station of 1 to 3 km; keep symbols about 40 drawing units (80 m) apart and
  balise groups / boards clear of the lamps of a nominal main signal (they lie in rear of its km).
- Crossover: W1 on T1 to T2 and W2 on T2 to T1, 100 to 200 m apart, same hand; never a short
  connector track. Points IDs are drawn at the junction.
- Track sections: cover every track end to end, otherwise route paths show the bare track id.
- Lines continuing beyond the station need no buffer stops; dead-end sidings get bufferStops.
`;

/** Single-track line with a passing loop (the phase-1 drawing "a-loop", loop lengthened). */
export const LOOP_SCRIPT = {
  name: 'Mijanka (single track, passing loop)',
  tracks: [
    { id: 'T1', name: 'tor 1', startKm: 0.6, endKm: 3.4 },
    { id: 'T2', name: 'tor 2', startKm: 1.4, endKm: 2.6, kind: 'siding' },
  ],
  points: [
    { id: 'W1', track: 'T1', at: 1.4, to: 'T2', hand: 'right' },
    { id: 'W2', track: 'T1', at: 2.6, to: 'T2', hand: 'left' },
  ],
  signals: [
    { id: 'A', track: 'T1', at: 1.0, direction: 'nominal', type: 'main' },
    { id: 'N1', track: 'T1', at: 2.3, direction: 'nominal', type: 'main' },
    { id: 'N2', track: 'T2', at: 2.3, direction: 'nominal', type: 'main' },
    { id: 'B', track: 'T1', at: 3.0, direction: 'reverse', type: 'main' },
    { id: 'M1', track: 'T1', at: 1.7, direction: 'reverse', type: 'main' },
    { id: 'M2', track: 'T2', at: 1.7, direction: 'reverse', type: 'main' },
  ],
  axleCounters: [
    { id: 'AC1', track: 'T1', at: 1.0 },
    { id: 'AC2', track: 'T1', at: 1.7 },
    { id: 'AC3', track: 'T1', at: 2.3 },
    { id: 'AC4', track: 'T1', at: 3.0 },
    { id: 'AC5', track: 'T2', at: 1.7 },
    { id: 'AC6', track: 'T2', at: 2.3 },
  ],
  sections: [
    { id: 'TC1', track: 'T1', from: 0.6, to: 'AC1' },
    { id: 'TC2', track: 'T1', from: 'AC1', to: 'AC2' },
    { id: 'TC3', track: 'T1', from: 'AC2', to: 'AC3' },
    { id: 'TC4', track: 'T1', from: 'AC3', to: 'AC4' },
    { id: 'TC5', track: 'T1', from: 'AC4', to: 3.4 },
    { id: 'TC6', track: 'T2', from: 1.4, to: 'AC5' },
    { id: 'TC7', track: 'T2', from: 'AC5', to: 'AC6' },
    { id: 'TC8', track: 'T2', from: 'AC6', to: 2.6 },
  ],
  routes: [
    { id: 'R1', from: 'A', to: 'N1' },
    { id: 'R2', from: 'A', to: 'N2', via: { W1: 'reverse' } },
    { id: 'R3', from: 'B', to: 'M1' },
    { id: 'R4', from: 'B', to: 'M2', via: { W2: 'reverse' } },
  ],
};

const LINE_BODY = `
## Data checklist
- Km range, single or double track, block system (fixed block signals, ETCS marker boards),
  stations / passing loops on the way (loop: siding between two points, length 600 to 1200 m).
- Block / entry / exit signals with km and direction; detection points (axle counters) at signals.
- Sections covering every track end to end; line speed and gradient per track if relevant
  (speedLimit, gradient "km:+x; km:-y" in per mille).
- Routes per signal pair; level crossings (levelCrossings: id, track, at, protection) if asked.

## Steps (tool sequence)
1. list_templates {query: "..."} (conventional block, passing loop, level transition...).
2. apply_railway_script {data: {...}}: tracks with startKm / endKm, points, signals, axleCounters,
   sections (from / to may name an axle counter), routes. page.scale 0.25 for 5 to 10 km.
3. place_on_track: km posts at round km, speed boards (speedBoard, label "120"), bridges, tunnels.
4. routes {action: "list"} to confirm the paths.
5. Verify.

## Conventions
- Double track: T1 lane 0 for the nominal direction, T2 lane 1 for the reverse direction (or both
  directions on both tracks with signals on each).
- Signals every 1 to 2 km (block), axle counters at signals, section ids along the km.
- Short sections (under about 150 m at scale 0.5) give overlapping labels: lengthen the loop or
  use a smaller scale.
- Two RBCs (RBC-RBC handover): list both in rbcs without x / y; the script parks each over its
  share of the line (RBC1 left, RBC2 right). Put the interlocking box leftOf RBC1 (add_shapes
  place: a box asked rightOf RBC1 would sit on the NRBC link and is moved, the result says so),
  connect RBC1-RBC2 with preset bidirectional (label NRBC) and give EACH RBC its own radio link
  to the train (preset radio: a second link takes another lane / drop point). check_layout reports
  a link through a label (label-crossed) or a symbol (edge-through-symbol).
`;

const REVIEW_BODY = `
## Data checklist
- The drawing has routes (Railway Script routes or routes add); otherwise create them first
  (routes {action: "find", from, to} then routes {action: "add", ...}).

## Steps (tool sequence)
1. get_drawing: objects, routes, script state.
2. check_drawing: data rules (route paths, detection at signals, overlaps, flank, ETCS data).
3. routes {action: "list"}: per route entry / exit, points with positions, sections, conflicts.
4. get_interlocking_table {lang: "en" | "pl"}: points facing / trailing, overlap, flank
   protection, conflicting routes with codes S (shared section), O (overlap), P (points), F (flank),
   D (opposing direction), entry aspect.
5. get_route_conflicts: the matrix; explain every pair that is NOT in conflict but shares
   infrastructure.
6. Report: missing routes (every entry signal should have one per reachable exit), sections without
   detection at signals, routes without overlap, opposing routes not mutually excluded, missing flank
   protection; propose the Railway Script change and apply it only when asked.

## Conventions
- PKP table name: tablica zależności (lang pl).
- Conflicts are computed from the drawn topology: a wrong points hand or a missing section changes
  the table; fix the drawing, not the table.
`;

const NUMBERING_BODY = `
## Data checklist
- Station prefix (optional), conventions per kind: signals S{n} with parity oddNominal (PKP: odd
  numbers for the nominal direction, even for reverse) or letters, points W{n} (or Zw{n}), sections
  TC{n} or {n}T, balise groups BG{n}; axle counters, joints and routes only when asked.
- Objects whose ID must stay: lock them in the app (renumbering keeps locked IDs).

## Steps (tool sequence)
1. renumber_objects {dryRun: true, kinds: {...}}: read the plan (old to new ids, conflicts).
2. renumber_objects {kinds: {...}} to apply (one undo step); routes, balise refs and sections follow.
3. get_drawing: the Railway Script shows the new ids.
4. Verify.

## Conventions (PKP PLK)
- Numbering runs along the km (nominal direction), lane top to bottom at the same km.
- Signals: odd nominal, even reverse (S1, S3 ... nominal; S2, S4 ... reverse); entry signals may be
  letters (A, B), exit signals N1 / M1 per track.
- Points numbered from the nominal end of the station: W1, W2 ...
`;

export const LAYOUT_SKILLS: Skill[] = [
  {
    name: 'draw-station',
    title: 'Draw a station',
    description: 'Draw a railway station (tracks, points / crossovers, signals, sections, routes, platforms, km posts) with the Railway Script.',
    args: [
      { name: 'layout', description: 'Layout type: through station, passing loop, terminal, junction.' },
      { name: 'tracks', description: 'Number of tracks / which are main through tracks.' },
      { name: 'km', description: 'Km range or centre of the station, e.g. 10.0-12.0.' },
      { name: 'direction', description: 'Nominal direction (increasing km) and the line names at both ends.' },
    ],
    body: STATION_BODY,
    example: [
      { tool: 'apply_railway_script', input: { data: STATION_SCRIPT } },
      STATION_TRACKSIDE,
      { tool: 'routes', input: { action: 'list' } },
      { tool: 'check_drawing', input: {} },
      { tool: 'check_layout', input: {} },
      { tool: 'export_drawing', input: { format: 'png' } },
    ],
  },
  {
    name: 'draw-line-section',
    title: 'Draw a line section',
    description: 'Draw a line section between stations (single / double track, block signals, passing loops, detection, routes, km posts, speed boards).',
    args: [
      { name: 'from', description: 'Start km.' },
      { name: 'to', description: 'End km.' },
      { name: 'tracks', description: 'single or double track.' },
      { name: 'features', description: 'Passing loops, level crossings, block signals, line speed, gradients.' },
    ],
    body: LINE_BODY,
    example: [
      { tool: 'apply_railway_script', input: { data: LOOP_SCRIPT } },
      { tool: 'place_on_track', input: { items: [{ id: 'KM1', type: 'kmPost', track: 'T1', at: 1.0 }, { id: 'KM2', type: 'kmPost', track: 'T1', at: 3.2 }] } },
      { tool: 'routes', input: { action: 'list' } },
      { tool: 'check_drawing', input: {} },
      { tool: 'check_layout', input: {} },
      { tool: 'export_drawing', input: { format: 'png' } },
    ],
  },
  {
    name: 'interlocking-review',
    title: 'Review the interlocking of a drawing',
    description: 'Review routes, conflicts, overlaps, flank protection and detection of the drawn layout (interlocking table, conflict matrix) and report problems.',
    args: [{ name: 'focus', description: 'What to look at: all, a route, a station end, flank protection...' }],
    body: REVIEW_BODY,
    exampleNote: 'Shown on the station of draw-station (its first call draws it).',
    example: [
      { tool: 'apply_railway_script', input: { data: STATION_SCRIPT } },
      { tool: 'check_drawing', input: {} },
      { tool: 'routes', input: { action: 'list' } },
      { tool: 'get_interlocking_table', input: { lang: 'en' } },
      { tool: 'get_route_conflicts', input: {} },
    ],
  },
  {
    name: 'pkp-numbering',
    title: 'PKP PLK numbering',
    description: 'Renumber signals, points, sections and balise groups by PKP PLK conventions (odd nominal / even reverse, along the km).',
    args: [{ name: 'scope', description: 'Kinds to renumber and the station prefix, e.g. "signals and points, prefix Kr".' }],
    body: NUMBERING_BODY,
    exampleNote: 'On the station of draw-station.',
    example: [
      { tool: 'apply_railway_script', input: { data: STATION_SCRIPT } },
      { tool: 'renumber_objects', input: { dryRun: true, kinds: { signal: { enabled: true, template: 'S{n}', parity: 'oddNominal' }, points: { enabled: true, template: 'W{n}' } } } },
      { tool: 'renumber_objects', input: { kinds: { signal: { enabled: true, template: 'S{n}', parity: 'oddNominal' }, points: { enabled: true, template: 'W{n}' } } } },
      { tool: 'get_drawing', input: {} },
      { tool: 'check_drawing', input: {} },
      { tool: 'check_layout', input: {} },
    ],
  },
];
