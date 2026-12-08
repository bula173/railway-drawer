/**
 * @file rules.ts
 * @brief The smart suggestions table: per railway kind the objects worth adding next, each rule
 *        placed by topology / km (walk.ts) and skipped where it makes no sense (an object already
 *        there, no track, no exit signal, ...). Add a row to SUGGESTION_RULES to extend it.
 *        docs/architecture/suggestions.md lists the rules and their distances.
 */
import type { Cell, Graph } from '@maxgraph/core';
import type { KindId } from '../catalogue';
import { splitRefList } from '../catalogue';
import { emit } from '../../core/event-bus';
import { formatChainage, roundKm } from '../km';
import { handOfLeg } from '../hand';
import { readAttr, setRailwayData } from '../object-data';
import { addRoute } from '../route-store';
import { findRoutePaths } from '../routes';
import type { RoutePath } from '../routes';
import { buildSpeedProfile } from '../speed-profile/profile';
import { computeBraking, normalizeTrainParams, presetParams, readTrainParams } from '../speed-profile/braking';
import type { CurveInput, Step } from '../speed-profile/braking';
import { pickLrbg, turnPosition } from '../lrbg';
import { setStateOnCells } from '../state-apply';
import type { TopoLocation } from '../topology';
import { parseNumber } from '../catalogue';
import { upNormal } from '../geometry';
import type { RailObject } from '../validation';
import type { Ctx, Direction, Ghost, Placement, SuggestionBody, SuggestionIcon } from './context';
import {
  DEFAULT_OVERLAP_M, Draft, EdgeGroupXml, add, bgDistanceM, cellsWithAttr, ghostsFromXml, insertDraftCells, kmOn, signalSpacingM,
} from './context';
import type { Cursor, Met } from './walk';
import { blockBoundaries, cursorAt, cursorIsNominal, metresPerUnit, objectsAhead, turnAround, walk } from './walk';

export interface SuggestionRule {
  id: string;
  /** Subject kinds the rule applies to (tracks: also track sections drawn as lines). */
  kinds: readonly KindId[];
  label: string | ((c: Ctx) => string);
  icon: SuggestionIcon;
  build(c: Ctx): SuggestionBody | null;
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

const MAIN_TYPES = new Set(['', 'main']);
const isMainSignal = (o: RailObject): boolean => o.kind.id === 'signal' && MAIN_TYPES.has(o.values.signalType ?? '');
/** A signal or ETCS board that ends an MA / a block for the travel direction. */
const isBlockSignal = (o: RailObject): boolean => o.kind.id === 'signal' && (o.values.signalType ?? '') !== 'shunting';
const dirOf = (o: RailObject): Direction => ((o.values.direction ?? '') === 'reverse' ? 'reverse' : 'nominal');
const facing = (d: Direction) => (o: RailObject): boolean => dirOf(o) === d;

function cursorOf(c: Ctx, loc: TopoLocation | null = c.loc, d: Direction = c.direction): Cursor | null {
  return loc ? cursorAt(c.topo, loc, d === 'nominal') : null;
}

function placementAt(c: Ctx, cursor: Cursor): Placement {
  const w = walk(c.topo, cursor, 0);
  const piece = c.topo.pieces[cursor.piece];
  return { point: w.point, dir: w.dir, trackId: piece.trackId || piece.linkId };
}

const metresText = (m: number): string => `${Math.round(m)} m`;
const kmText = (km: number | undefined): string => (km === undefined ? '' : ` at km ${formatChainage(km)}`);

/** Body of a suggestion that inserts the draft's cells. */
function draftBody(d: Draft, title: string, replace: () => Cell[] = () => []): SuggestionBody | null {
  if (d.size === 0) return null;
  const xml = d.xml();
  return {
    title,
    creates: d.creates,
    ghosts: ghostsFromXml(xml),
    apply: (graph) => insertDraftCells(graph, xml, d.main, replace()),
  };
}

/** Selects `cells` and emits a dialog request (route-request command or the ETCS editor). */
function dialogBody(title: string, cells: () => Cell[], request: () => void): SuggestionBody {
  return {
    title,
    creates: [],
    ghosts: [],
    opensDialog: true,
    apply: (graph) => {
      const sel = cells().filter((cell) => graph.getDataModel().contains(cell));
      graph.setSelectionCells(sel);
      request();
      return sel;
    },
  };
}

/** Where the next block signal ahead of `start` goes: the block boundary near the spacing, else the spacing. */
function nextBlockPlace(c: Ctx, start: Cursor, d: Direction): { cursor: Cursor; metres: number } | null {
  const spacing = signalSpacingM(c);
  const ahead = objectsAhead(c.topo, c.located, start, spacing * 1.2, (o) => isBlockSignal(o) && facing(d)(o));
  if (ahead.length > 0) return null;
  const near = blockBoundaries(c.topo, start, spacing * 1.5).filter((m) => m >= spacing * 0.6);
  let target = near.length > 0 ? near.reduce((a, b) => (Math.abs(b - spacing) < Math.abs(a - spacing) ? b : a)) : spacing;
  let w = walk(c.topo, start, target);
  if (w.end) {
    target = w.metres - 15;
    if (target < 40) return null;
    w = walk(c.topo, start, target);
  }
  return { cursor: w.cursor, metres: target };
}

function routesOf(c: Ctx): RailObject[] {
  return c.objects.filter((o) => o.kind.id === 'route');
}

const sameId = (a: string | undefined, b: string | undefined): boolean => (a ?? '').trim().toUpperCase() === (b ?? '').trim().toUpperCase() && (a ?? '').trim() !== '';

function routeBody(c: Ctx, entry: RailObject, exit: RailObject, path: RoutePath, via?: string): SuggestionBody | null {
  if (routesOf(c).some((r) => sameId(r.values.entrySignal, entry.id) && sameId(r.values.exitSignal, exit.id) && (!via || (r.values.points ?? '').toUpperCase().includes(via.toUpperCase())))) return null;
  const d = new Draft(c);
  const id = d.newId('route', { entry: entry.id, exit: exit.id });
  const points = path.points.map((p) => `${p.id}:${p.position}`).join(', ');
  return {
    title: `Route ${id}: ${entry.id} → ${exit.id}${path.sections.length ? ` over ${path.sections.join(', ')}` : ''}${points ? ` (${points})` : ''}${path.overlap.length ? `, overlap ${path.overlap.join(', ')}` : ''}`,
    creates: [{ kind: 'route', id, note: `${entry.id} → ${exit.id}` }],
    ghosts: [{ line: path.line }],
    apply: (graph) => {
      const edge = addRoute(graph, path, entry, exit, id);
      graph.setSelectionCell(edge);
      return [edge];
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Train: MA, braking curve, confidence
// ---------------------------------------------------------------------------------------------

interface MaPlan {
  head: Cursor;
  eoaM: number;
  svlM: number;
  eoa: string;
  route: RailObject | null;
  input: CurveInput;
}

function trainHead(c: Ctx): Cursor | null {
  const start = cursorOf(c);
  if (!start) return null;
  const g = c.subject.cell.getGeometry();
  const half = (g ? Math.max(g.width, g.height) : 50) / 2;
  return walk(c.topo, start, half * metresPerUnit(c.topo.pieces[start.piece])).cursor;
}

function lineSpeed(c: Ctx, cursor: Cursor): number | null {
  const piece = c.topo.pieces[cursor.piece];
  for (const id of [piece.pointsId, piece.sectionId, piece.trackId]) {
    if (!id) continue;
    const o = c.objects.find((x) => x.id.toUpperCase() === id.toUpperCase() && ['points', 'trackSection', 'track'].includes(x.kind.id));
    const v = parseNumber(o?.values.speedLimit || readAttr(o?.cell ?? null, 'rdVmax'), 'number');
    if (v !== null && v > 0) return v;
  }
  return null;
}

function maPlan(c: Ctx): MaPlan | null {
  const head = trainHead(c);
  if (!head) return null;
  const d = c.direction;
  const first = objectsAhead(c.topo, c.located, head, 5000, (o) => isBlockSignal(o) && facing(d)(o))[0] ?? null;
  const trainMax = parseNumber(c.subject.values.maxSpeed, 'number');
  const line = lineSpeed(c, head) ?? trainMax ?? 160;
  // a route from the first signal ahead: the MA runs to its exit signal (the speed profile of the route)
  const route = first ? routesOf(c).find((r) => sameId(r.values.entrySignal, first.o.id)) ?? null : null;
  if (first && route) {
    const built = buildSpeedProfile(c.model, { routes: [route.id] });
    if (built.profile) {
      const p = built.profile;
      const s0 = first.metres;
      const shift = (steps: Step[]): Step[] => steps.map((s) => ({ fromM: s.fromM + s0, toM: s.toM + s0, value: s.value }));
      const ssp: Step[] = [{ fromM: 0, toM: s0, value: line }, ...shift(p.ssp)];
      const gradient: Step[] = [{ fromM: 0, toM: s0, value: null }, ...shift(p.gradient)];
      return { head, eoaM: s0 + p.eoaM, svlM: s0 + p.svlM, eoa: p.to, route, input: { ssp, gradient, eoaM: s0 + p.eoaM, svlM: s0 + p.svlM } };
    }
  }
  let eoaM: number;
  let eoa: string;
  if (first) {
    eoaM = first.metres;
    eoa = first.o.id;
  } else {
    const w = walk(c.topo, head, 5000);
    if (w.metres < 20) return null;
    eoaM = w.metres - 5;
    eoa = 'track end';
  }
  const eoaCursor = walk(c.topo, head, eoaM).cursor;
  const boundary = blockBoundaries(c.topo, eoaCursor, 300).find((m) => m > 5);
  const room = walk(c.topo, eoaCursor, 300).metres;
  const svlM = eoaM + Math.min(room, boundary ?? DEFAULT_OVERLAP_M);
  return { head, eoaM, svlM, eoa, route: null, input: { ssp: [{ fromM: 0, toM: svlM, value: line }], gradient: [], eoaM, svlM } };
}

const MA_STYLE = {
  permitted: 'endArrow=none;html=1;rounded=1;strokeWidth=2;strokeColor=light-dark(#2e7d32,#81c784);fontSize=8;fontColor=light-dark(#2e7d32,#81c784);labelBackgroundColor=none;',
  ebi: 'endArrow=none;html=1;rounded=1;strokeWidth=1.5;dashed=1;strokeColor=light-dark(#c62828,#ef9a9a);',
  marker: 'endArrow=none;html=1;strokeWidth=2;strokeColor=light-dark(#c62828,#ef9a9a);fontSize=8;fontColor=light-dark(#c62828,#ef9a9a);labelBackgroundColor=none;verticalAlign=bottom;',
  ma: 'endArrow=block;endSize=4;html=1;strokeWidth=1;strokeColor=light-dark(#1565c0,#90caf9);fontSize=8;fontColor=light-dark(#1565c0,#90caf9);labelBackgroundColor=none;verticalAlign=bottom;align=left;',
};
/** Height of the braking curve above the track at the top speed (drawing units). */
const CURVE_HEIGHT = 40;

function maCurveBody(c: Ctx): SuggestionBody | null {
  const plan = maPlan(c);
  if (!plan) return null;
  const stored = readTrainParams(c.model) ?? presetParams('etcs');
  const trainMax = parseNumber(c.subject.values.maxSpeed, 'number');
  const params = normalizeTrainParams({ ...stored, ...(trainMax ? { vMaxKmh: trainMax } : {}), preset: trainMax ? 'custom' : stored.preset });
  const braking = computeBraking(plan.input, params);
  const vTop = Math.max(10, ...braking.samples.map((s) => s.v.ebi ?? s.v.permitted ?? 0));
  const at = (m: number, h = 0): { p: { x: number; y: number }; dir: { x: number; y: number } } => {
    const w = walk(c.topo, plan.head, Math.max(0, m));
    return { p: add(w.point, upNormal(w.dir), h), dir: w.dir };
  };
  const curve = (id: 'permitted' | 'ebi', upTo: number): Array<{ x: number; y: number }> => braking.samples
    .filter((s) => s.s <= upTo + 1e-6 && s.v[id] !== null)
    .map((s) => at(s.s, ((s.v[id] ?? 0) / vTop) * CURVE_HEIGHT).p);
  const id = c.subject.id || c.subject.cellId;
  const g = new EdgeGroupXml({ rdMaCurve: id, rdEoa: plan.eoa, rdEoaM: String(Math.round(plan.eoaM)), rdSvlM: String(Math.round(plan.svlM)), ...(plan.route ? { rdRoute: plan.route.id } : {}) });
  g.edge(curve('permitted', plan.eoaM), MA_STYLE.permitted);
  g.edge(curve('ebi', plan.svlM), MA_STYLE.ebi);
  const mark = (m: number, label: string): void => {
    g.edge([at(m, 0).p, at(m, CURVE_HEIGHT * 0.6).p], MA_STYLE.marker, label);
  };
  mark(plan.eoaM, `EoA ${plan.eoa === 'track end' ? '' : plan.eoa}`.trim());
  if (plan.svlM - plan.eoaM > 1) mark(plan.svlM, 'SvL');
  g.edge([at(0, CURVE_HEIGHT + 8).p, at(plan.eoaM, CURVE_HEIGHT + 8).p], MA_STYLE.ma, `MA ${id}: ${metresText(plan.eoaM)}`);
  const xml = g.xml();
  const existing = (): Cell[] => cellsWithAttr(c.model, 'rdMaCurve', id);
  return {
    title: `MA of ${id} to ${plan.eoa} (${metresText(plan.eoaM)}${plan.route ? `, route ${plan.route.id}` : ''}), SvL ${metresText(plan.svlM)}; simplified braking curves (permitted, EBI), not SUBSET-026`,
    creates: [{ kind: 'maCurve', id: `MA ${id}`, note: `EoA ${plan.eoa}, ${metresText(plan.eoaM)}, SvL ${metresText(plan.svlM)}` }],
    ghosts: g.lines().map((line) => ({ line })),
    apply: (graph) => insertDraftCells(graph, xml, '', existing()),
  };
}

function confidenceBody(c: Ctx): SuggestionBody | null {
  const head = trainHead(c);
  if (!head) return null;
  const isGroup = (o: RailObject): boolean => o.kind.id === 'baliseGroup';
  // one LRBG rule (railway/lrbg.ts): in rear of the front; after a change of orientation the group ahead of the new front
  const train = c.subject;
  const turnS = turnPosition(train.cell, train.values.trackId || readAttr(train.cell, 'rdTrackId'), parseNumber(train.values.km || readAttr(train.cell, 'rdKm'), 'km'), c.direction === 'reverse' ? -1 : 1, 1000);
  const pick = pickLrbg([
    ...objectsAhead(c.topo, c.located, turnAround(head), 3000, isGroup).map((m) => ({ item: m, s: -m.metres })),
    ...(turnS !== null ? objectsAhead(c.topo, c.located, head, 3000, isGroup).map((m) => ({ item: m, s: m.metres })) : []),
  ], turnS, 1e-6);
  const lrbg = pick?.item;
  if (!lrbg) return null;
  const conf = Math.round(5 + 0.05 * lrbg.metres);
  const back = walk(c.topo, turnAround(head), conf);
  const front = walk(c.topo, head, conf);
  const lift = (p: { x: number; y: number }, dir: { x: number; y: number }): { x: number; y: number } => add(p, upNormal(dir), 6);
  const id = c.subject.id || c.subject.cellId;
  const g = new EdgeGroupXml({ rdConfidence: id, rdLrbg: lrbg.o.id, rdConfidenceM: String(conf) });
  g.edge([lift(back.point, back.dir), lift(front.point, front.dir)],
    'endArrow=baseDash;startArrow=baseDash;endFill=0;startFill=0;html=1;rounded=0;strokeWidth=3;strokeColor=light-dark(#6a1b9a,#ce93d8);fontSize=8;fontColor=light-dark(#6a1b9a,#ce93d8);labelBackgroundColor=none;verticalAlign=top;',
    `±${conf} m (LRBG ${lrbg.o.id}${pick.ahead ? ' ahead' : ''})`);
  const xml = g.xml();
  return {
    title: `Position confidence of ${id}: ±${conf} m (5 m + 5 % of ${metresText(lrbg.metres)}${pick.ahead ? ' to' : ' since'} LRBG ${lrbg.o.id}${pick.ahead ? ' ahead of the new front (change of orientation)' : ''}; illustrative odometry)`,
    creates: [{ kind: 'confidence', id: `±${conf} m`, note: `LRBG ${lrbg.o.id}${pick.ahead ? ' ahead' : ''}` }],
    ghosts: g.lines().map((line) => ({ line })),
    apply: (graph) => insertDraftCells(graph, xml, '', cellsWithAttr(c.model, 'rdConfidence', id)),
  };
}

/** The route from the first signal ahead of the train (Speed profile / Run). */
function routeAhead(c: Ctx): RailObject | null {
  const head = trainHead(c);
  if (!head) return null;
  const first = objectsAhead(c.topo, c.located, head, 5000, (o) => isBlockSignal(o) && facing(c.direction)(o))[0];
  return first ? routesOf(c).find((r) => sameId(r.values.entrySignal, first.o.id)) ?? null : null;
}

// ---------------------------------------------------------------------------------------------
// Points
// ---------------------------------------------------------------------------------------------

function junctionOf(c: Ctx): number | null {
  const node = c.topo.nodes.find((n) => n.points?.cellId === c.subject.cellId);
  return node ? node.id : null;
}

/** Cursor at a node on `pieceId`, travelling away from the node. */
function awayFrom(c: Ctx, nodeId: number, pieceId: number): Cursor {
  const p = c.topo.pieces[pieceId];
  return p.a === nodeId ? { piece: pieceId, along: 0, forward: true } : { piece: pieceId, along: p.length, forward: false };
}

// ---------------------------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------------------------

const TRACK_KINDS: readonly KindId[] = ['track', 'trackSection'];

/** A spot object at the hovered point of a track (no other object of `kind` within 10 units). */
function atHover(c: Ctx, kind: KindId, build: (d: Draft, at: Placement) => void, describe: (d: Draft) => string): SuggestionBody | null {
  if (!c.loc) return null;
  const cursor = cursorOf(c)!;
  const near = [...c.located].some(([o, loc]) => o.kind.id === kind && loc.piece === c.loc!.piece && Math.abs(loc.along - c.loc!.along) < 10);
  if (near) return null;
  const d = new Draft(c);
  build(d, placementAt(c, cursor));
  return draftBody(d, describe(d));
}

export const SUGGESTION_RULES: readonly SuggestionRule[] = [
  // ---- signal
  {
    id: 'next-signal',
    kinds: ['signal'],
    label: 'Next signal',
    icon: 'signal',
    build: (c) => {
      const start = cursorOf(c);
      if (!start || !isMainSignal(c.subject)) return null;
      const place = nextBlockPlace(c, start, c.direction);
      if (!place) return null;
      const d = new Draft(c);
      const id = d.object('signal', { signalType: 'main', direction: c.direction, aspects: c.subject.values.aspects || '3' }, placementAt(c, place.cursor), `${metresText(place.metres)} ahead`);
      d.main = id;
      return draftBody(d, `Signal ${id} (${c.direction}) ${metresText(place.metres)} ahead${kmText(d.creates[0]?.km)}, at the next block boundary / signal spacing`);
    },
  },
  {
    id: 'route-from-here',
    kinds: ['signal'],
    label: 'Route from here',
    icon: 'route',
    build: (c) => {
      const start = cursorOf(c);
      if (!start || !c.subject.id) return null;
      const exits: Met[] = objectsAhead(c.topo, c.located, start, 10000, (o) => isBlockSignal(o) && facing(c.direction)(o) && !!o.id);
      for (const exit of exits.slice(0, 3)) {
        const path = findRoutePaths(c.topo, c.subject, exit.o, { maxPaths: 4 }).paths[0];
        if (path) return routeBody(c, c.subject, exit.o, path);
      }
      return null;
    },
  },
  {
    id: 'overlap',
    kinds: ['signal'],
    label: 'Overlap',
    icon: 'overlap',
    build: (c) => {
      if (!c.subject.id) return null;
      const routes = routesOf(c).filter((r) => sameId(r.values.exitSignal, c.subject.id) && splitRefList(r.values.overlap).length === 0);
      const signals = new Map(c.objects.filter((o) => o.kind.id === 'signal' && o.id).map((o) => [o.id.toUpperCase(), o]));
      const updates: Array<{ route: RailObject; overlap: string[] }> = [];
      for (const r of routes) {
        const entry = signals.get((r.values.entrySignal ?? '').trim().toUpperCase());
        const path = entry ? findRoutePaths(c.topo, entry, c.subject, { maxPaths: 4 }).paths[0] : undefined;
        if (path && path.overlap.length > 0) updates.push({ route: r, overlap: path.overlap });
      }
      if (updates.length === 0) return null;
      const ghosts: Ghost[] = c.topo.pieces.filter((p) => updates.some((u) => u.overlap.some((s) => sameId(s, p.sectionId || p.trackId)))).map((p) => ({ line: p.line }));
      return {
        title: `Overlap beyond ${c.subject.id}: ${updates.map((u) => `${u.route.id} → ${u.overlap.join(', ')}`).join('; ')}`,
        creates: updates.map((u) => ({ kind: 'route', id: u.route.id, note: `overlap ${u.overlap.join(', ')}` })),
        ghosts,
        apply: (graph) => {
          const model = graph.getDataModel();
          model.beginUpdate();
          try {
            for (const u of updates) setRailwayData(model, [u.route.cell], { values: { overlap: u.overlap.join(', ') } });
          } finally {
            model.endUpdate();
          }
          const cells = updates.map((u) => u.route.cell);
          graph.setSelectionCells(cells);
          return cells;
        },
      };
    },
  },
  {
    id: 'balise-group',
    kinds: ['signal'],
    label: 'Balise group',
    icon: 'baliseGroup',
    build: (c) => {
      const start = cursorOf(c);
      if (!start || !isMainSignal(c.subject)) return null;
      const rear = turnAround(start);
      const dist = bgDistanceM(c);
      if (objectsAhead(c.topo, c.located, rear, dist * 2.4, (o) => o.kind.id === 'baliseGroup' && facing(c.direction)(o)).length > 0) return null;
      const w = walk(c.topo, rear, dist);
      if (w.metres < 5) return null;
      const d = new Draft(c);
      const id = d.baliseGroup(c.direction, placementAt(c, w.cursor));
      return draftBody(d, `Balise group ${id} (2 balises, ${c.direction}) ${metresText(w.metres)} in rear of ${c.subject.id || 'the signal'}${kmText(d.creates[0]?.km)}`);
    },
  },
  {
    id: 'marker-board',
    kinds: ['signal'],
    label: 'Marker board',
    icon: 'markerBoard',
    build: (c) => {
      const start = cursorOf(c);
      if (!start || !isBlockSignal(c.subject)) return null;
      const place = nextBlockPlace(c, start, c.direction);
      if (!place) return null;
      const d = new Draft(c);
      const id = d.object('signal', { signalType: 'markerBoard', direction: c.direction }, placementAt(c, place.cursor), `${metresText(place.metres)} ahead`);
      d.main = id;
      return draftBody(d, `ETCS marker board ${id} (${c.direction}) at the next block ${metresText(place.metres)} ahead${kmText(d.creates[0]?.km)}`);
    },
  },
  {
    id: 'tc-joint-at-signal',
    kinds: ['signal'],
    label: 'TC joint',
    icon: 'joint',
    build: (c) => {
      const loc = c.loc;
      if (!loc) return null;
      const taken = [...c.located].some(([o, l]) => (o.kind.id === 'insulatedJoint' || o.kind.id === 'axleCounter') && l.piece === loc.piece && Math.abs(l.along - loc.along) < 10);
      if (taken) return null;
      const d = new Draft(c);
      const piece = c.topo.pieces[loc.piece];
      const id = d.object('insulatedJoint', { sections: piece.sectionId }, placementAt(c, cursorOf(c)!));
      d.main = id;
      return draftBody(d, `Insulated rail joint ${id} at ${c.subject.id || 'the signal'}${kmText(d.creates[0]?.km)} (block boundary)`);
    },
  },
  // ---- balise group
  {
    id: 'train-before-bg',
    kinds: ['baliseGroup'],
    label: 'Train',
    icon: 'train',
    build: (c) => {
      const start = cursorOf(c);
      if (!start) return null;
      const rear = turnAround(start);
      const w = walk(c.topo, rear, 60 * metresPerUnit(c.topo.pieces[start.piece]));
      if (w.metres < 30 * metresPerUnit(c.topo.pieces[start.piece])) return null;
      const d = new Draft(c);
      // the train's head 60 units before the group: its centre half a train further back
      const back = walk(c.topo, w.cursor, 25 * metresPerUnit(c.topo.pieces[w.cursor.piece]));
      const id = d.object('train', { etcsLevel: '2', direction: c.direction }, placementAt(c, back.cursor), `before ${c.subject.id}`);
      d.main = id;
      return draftBody(d, `Train ${id} (ETCS level 2, ${c.direction}) approaching ${c.subject.id || 'the balise group'}`);
    },
  },
  {
    id: 'linked-bg',
    kinds: ['baliseGroup'],
    label: 'Linked BG',
    icon: 'link',
    build: (c) => {
      const start = cursorOf(c);
      if (!start) return null;
      const spacing = signalSpacingM(c);
      if (objectsAhead(c.topo, c.located, start, spacing * 1.2, (o) => o.kind.id === 'baliseGroup' && facing(c.direction)(o)).length > 0) return null;
      const w = walk(c.topo, start, spacing);
      if (w.end) return null;
      const d = new Draft(c);
      const id = d.baliseGroup(c.direction, placementAt(c, w.cursor));
      return draftBody(d, `Linked balise group ${id} (${c.direction}) ${metresText(spacing)} ahead of ${c.subject.id || 'the group'}${kmText(d.creates[0]?.km)}`);
    },
  },
  {
    id: 'packets',
    kinds: ['baliseGroup'],
    label: 'Packets…',
    icon: 'packets',
    build: (c) => dialogBody(`ETCS packets of ${c.subject.id || 'the balise group'} (ETCS data editor)`, () => [c.subject.cell], () => emit('railway-etcs-request')),
  },
  // ---- train
  { id: 'ma-curve', kinds: ['train'], label: 'MA curve', icon: 'curve', build: maCurveBody },
  {
    id: 'speed-profile',
    kinds: ['train'],
    label: 'Speed profile…',
    icon: 'profile',
    build: (c) => {
      const route = routeAhead(c);
      return route ? dialogBody(`Speed profile and braking curves of route ${route.id}`, () => [route.cell], () => emit('railway-route-request', 'speedProfile')) : null;
    },
  },
  {
    id: 'train-run',
    kinds: ['train'],
    label: 'Run…',
    icon: 'run',
    build: (c) => {
      const route = routeAhead(c);
      return route ? dialogBody(`Train run of ${c.subject.id || 'the train'} over route ${route.id}`, () => [route.cell, c.subject.cell], () => emit('railway-route-request', 'trainRun')) : null;
    },
  },
  { id: 'position-confidence', kinds: ['train'], label: 'Position confidence', icon: 'confidence', build: confidenceBody },
  // ---- points
  {
    id: 'protecting-signal',
    kinds: ['points'],
    label: 'Protecting signal',
    icon: 'signal',
    build: (c) => {
      const node = junctionOf(c);
      if (node === null) return null;
      const j = c.topo.nodes[node].points!;
      const away = awayFrom(c, node, j.toe);
      const towards = !cursorIsNominal(c.topo, away) ? 'nominal' : 'reverse';
      if (objectsAhead(c.topo, c.located, away, 150, (o) => isBlockSignal(o) && dirOf(o) === towards).length > 0) return null;
      const w = walk(c.topo, away, Math.max(30, bgDistanceM(c)));
      if (w.metres < 10) return null;
      const d = new Draft(c);
      const id = d.object('signal', { signalType: 'main', direction: towards, aspects: '3' }, placementAt(c, w.cursor), `protects ${c.subject.id}`);
      d.main = id;
      return draftBody(d, `Signal ${id} (${towards}) ${metresText(w.metres)} in rear of the toe of points ${c.subject.id}${kmText(d.creates[0]?.km)}`);
    },
  },
  {
    id: 'route-via',
    kinds: ['points'],
    label: 'Route via',
    icon: 'route',
    build: (c) => {
      const node = junctionOf(c);
      if (node === null || !c.subject.id) return null;
      const j = c.topo.nodes[node].points!;
      const away = awayFrom(c, node, j.toe);
      const towards: Direction = !cursorIsNominal(c.topo, away) ? 'nominal' : 'reverse';
      const entry = objectsAhead(c.topo, c.located, away, 5000, (o) => isBlockSignal(o) && dirOf(o) === towards && !!o.id)[0];
      if (!entry) return null;
      const out = awayFrom(c, node, j.reverse);
      const outDir: Direction = cursorIsNominal(c.topo, out) ? 'nominal' : 'reverse';
      const exits = objectsAhead(c.topo, c.located, out, 10000, (o) => isBlockSignal(o) && dirOf(o) === outDir && !!o.id);
      for (const exit of exits.slice(0, 3)) {
        const path = findRoutePaths(c.topo, entry.o, exit.o, { maxPaths: 8 }).paths.find((p) => p.points.some((q) => sameId(q.id, c.subject.id) && q.position === 'reverse'));
        if (path) return routeBody(c, entry.o, exit.o, path, `${c.subject.id}:reverse`);
      }
      return null;
    },
  },
  {
    id: 'crossover-partner',
    kinds: ['points'],
    label: 'Crossover partner',
    icon: 'points',
    build: (c) => {
      const geo = c.subject.cell.isEdge() ? c.subject.cell.getGeometry() : null;
      const a = geo?.sourcePoint;
      const b = geo?.targetPoint;
      if (!a || !b || Math.abs(a.y - b.y) < 5) return null;
      // both ends on a track: the leg joins two tracks (a crossover half)
      const ends = c.topo.nodes.filter((n) => n.points?.cellId === c.subject.cellId);
      if (ends.length < 2) return null;
      const [l, r] = a.x <= b.x ? [a, b] : [b, a];
      const gap = 20;
      const from = { x: r.x + gap, y: r.y };
      const to = { x: from.x + (r.x - l.x), y: l.y };
      const clash = c.topo.pieces.some((p) => p.pointsCellId && p.line.some((q) => Math.hypot(q.x - from.x, q.y - from.y) < 15 || Math.hypot(q.x - to.x, q.y - to.y) < 15));
      if (clash) return null;
      const piece = c.topo.pieces.find((p) => !p.pointsCellId && p.line.length >= 2 && Math.abs(p.line[0].y - from.y) < 1 && Math.min(p.line[0].x, p.line[p.line.length - 1].x) <= from.x && Math.max(p.line[0].x, p.line[p.line.length - 1].x) >= to.x);
      if (!piece) return null;
      const d = new Draft(c);
      const id = d.pointsLeg(from, to, piece.trackId || piece.linkId, handOfLeg(from, to));
      d.main = id;
      return draftBody(d, `Points ${id}: crossover leg mirrored after ${c.subject.id || 'the points'} (${d.creates[0]?.note ?? ''})`);
    },
  },
  // ---- track section
  {
    id: 'occupy-free',
    kinds: ['trackSection'],
    label: (c) => (readAttr(c.subject.cell, 'rdState') === 'occupied' ? 'Free' : 'Occupy'),
    icon: 'occupy',
    build: (c) => {
      if (!c.subject.cell.isEdge() && !c.topo.pieces.some((p) => p.linkCellId === c.subject.cellId)) return null;
      const next = readAttr(c.subject.cell, 'rdState') === 'occupied' ? 'free' : 'occupied';
      return {
        title: `${next === 'occupied' ? 'Occupy' : 'Free'} ${c.subject.id || 'the section'} (object state)`,
        creates: [{ kind: 'trackSection', id: c.subject.id, note: `state ${next}` }],
        ghosts: [],
        apply: (graph: Graph) => {
          setStateOnCells(graph, [c.subject.cell], 'state', next);
          graph.setSelectionCell(c.subject.cell);
          return [c.subject.cell];
        },
      };
    },
  },
  {
    id: 'axle-counters',
    kinds: ['trackSection'],
    label: 'Axle counters',
    icon: 'axleCounter',
    build: (c) => {
      const pieces = c.topo.pieces.filter((p) => p.sectionId && sameId(p.sectionId, c.subject.id));
      if (pieces.length === 0) return null;
      const ends = new Map<number, { piece: number; along: number }>();
      for (const p of pieces) {
        for (const [node, along] of [[p.a, 0], [p.b, p.length]] as const) {
          const inner = c.topo.nodes[node].pieces.filter((q) => q !== p.id && pieces.some((x) => x.id === q)).length > 0;
          if (!inner) ends.set(node, { piece: p.id, along });
        }
      }
      const d = new Draft(c);
      for (const [node, end] of ends) {
        const taken = [...c.located].some(([o, l]) => (o.kind.id === 'axleCounter' || o.kind.id === 'insulatedJoint') && Math.hypot(l.point.x - c.topo.nodes[node].x, l.point.y - c.topo.nodes[node].y) < 8);
        if (taken) continue;
        const neighbours = c.topo.nodes[node].pieces.map((q) => c.topo.pieces[q].sectionId).filter((s) => s && !sameId(s, c.subject.id));
        d.object('axleCounter', { sections: [c.subject.id, ...new Set(neighbours)].join(', ') }, placementAt(c, { piece: end.piece, along: end.along, forward: true }));
      }
      return draftBody(d, `Axle counters at the boundaries of ${c.subject.id}: ${d.creates.map((x) => x.id).join(', ')}`);
    },
  },
  // ---- track (and sections drawn as track lines): at the hovered point
  {
    id: 'track-balise-group',
    kinds: TRACK_KINDS,
    label: 'Balise group',
    icon: 'baliseGroup',
    build: (c) => atHover(c, 'baliseGroup', (d, at) => d.baliseGroup(c.direction, at), (d) => `Balise group ${d.main} (${c.direction})${kmText(d.creates[0]?.km)} on ${c.loc ? placementAt(c, cursorOf(c)!).trackId : ''}`),
  },
  {
    id: 'track-train',
    kinds: TRACK_KINDS,
    label: 'Train',
    icon: 'train',
    build: (c) => atHover(c, 'train', (d, at) => { d.main = d.object('train', { etcsLevel: '2', direction: c.direction }, at); }, (d) => `Train ${d.main} (ETCS level 2, ${c.direction})${kmText(kmOn(c, placementAt(c, cursorOf(c)!).trackId, c.loc!.point) ?? undefined)}`),
  },
  {
    id: 'track-signal',
    kinds: TRACK_KINDS,
    label: 'Signal',
    icon: 'signal',
    build: (c) => atHover(c, 'signal', (d, at) => { d.main = d.object('signal', { signalType: 'main', direction: c.direction, aspects: '3' }, at); }, (d) => `Signal ${d.main} (${c.direction}: ${c.direction === 'nominal' ? 'below the track, left to right' : 'above the track, right to left'})${kmText(d.creates[0]?.km)}`),
  },
  {
    id: 'track-tc-joint',
    kinds: TRACK_KINDS,
    label: 'TC joint',
    icon: 'joint',
    build: (c) => atHover(c, 'insulatedJoint', (d, at) => { d.main = d.object('insulatedJoint', { sections: c.loc ? c.topo.pieces[c.loc.piece].sectionId : '' }, at); }, (d) => `Insulated rail joint ${d.main}${kmText(d.creates[0]?.km)}`),
  },
  {
    id: 'track-axle-counter',
    kinds: TRACK_KINDS,
    label: 'Axle counter',
    icon: 'axleCounter',
    build: (c) => atHover(c, 'axleCounter', (d, at) => { d.main = d.object('axleCounter', { sections: c.loc ? c.topo.pieces[c.loc.piece].sectionId : '' }, at); }, (d) => `Axle counter ${d.main}${kmText(d.creates[0]?.km)}`),
  },
  {
    id: 'track-points',
    kinds: TRACK_KINDS,
    label: 'Points',
    icon: 'points',
    build: (c) => {
      if (!c.loc) return null;
      const at = placementAt(c, cursorOf(c)!);
      const len = Math.hypot(at.dir.x, at.dir.y) || 1;
      const along = { x: at.dir.x / len, y: at.dir.y / len };
      const fwd = c.direction === 'nominal' ? (along.x > 0 || (along.x === 0 && along.y > 0) ? along : { x: -along.x, y: -along.y }) : (along.x < 0 || (along.x === 0 && along.y < 0) ? along : { x: -along.x, y: -along.y });
      const side = c.point.y < at.point.y ? upNormal(along) : { x: -upNormal(along).x, y: -upNormal(along).y };
      const to = add(add(at.point, fwd, 60), side, 40);
      const d = new Draft(c);
      d.main = d.pointsLeg(at.point, to, at.trackId, handOfLeg(at.point, to));
      return draftBody(d, `Points ${d.main} (${d.creates[0]?.note ?? ''}, diverging ${c.point.y < at.point.y ? 'up' : 'down'})${kmText(d.creates[0]?.km)}`);
    },
  },
  {
    id: 'track-km-post',
    kinds: ['track'],
    label: 'Km post',
    icon: 'kmPost',
    build: (c) => {
      if (!c.loc) return null;
      const at = placementAt(c, cursorOf(c)!);
      const km = kmOn(c, at.trackId, at.point);
      if (km === null) return null;
      const d = new Draft(c);
      const id = `KM${formatChainage(km)}`;
      if (cellsWithAttr(c.model, 'rdAnchorId', id).length > 0) return null;
      if (!d.trackside({ id, type: 'kmPost', trackId: at.trackId, km: roundKm(km), side: 'below' }, 'km Post', at, formatChainage(km))) return null;
      return draftBody(d, `Km post ${formatChainage(km)} below ${at.trackId}`);
    },
  },
  {
    id: 'track-speed-board',
    kinds: ['track'],
    label: 'Speed board',
    icon: 'speedBoard',
    build: (c) => {
      if (!c.loc) return null;
      const at = placementAt(c, cursorOf(c)!);
      const km = kmOn(c, at.trackId, at.point);
      const n = cellsWithAttrPrefix(c, 'rdAnchorType', 'speedBoard') + 1;
      const d = new Draft(c);
      if (!d.trackside({ id: `V${n}`, type: 'speedBoard', trackId: at.trackId, km: km === null ? null : roundKm(km), side: 'above' }, 'Speed Board', at)) return null;
      return draftBody(d, `Speed board V${n} above ${at.trackId}${kmText(km ?? undefined)}`);
    },
  },
  {
    id: 'track-marker-board',
    kinds: TRACK_KINDS,
    label: 'Marker board',
    icon: 'markerBoard',
    build: (c) => atHover(c, 'signal', (d, at) => { d.main = d.object('signal', { signalType: 'markerBoard', direction: c.direction }, at); }, (d) => `ETCS marker board ${d.main} (${c.direction})${kmText(d.creates[0]?.km)}`),
  },
  {
    id: 'track-buffer-stop',
    kinds: ['track'],
    label: 'Buffer stop',
    icon: 'bufferStop',
    build: (c) => {
      if (!c.loc) return null;
      const piece = c.topo.pieces[c.loc.piece];
      const reach = Math.max(80, piece.length * 0.15);
      for (const [node, along] of [[piece.a, 0], [piece.b, piece.length]] as const) {
        if (c.topo.nodes[node].pieces.length !== 1 || Math.abs(c.loc.along - along) > reach) continue;
        const n = c.topo.nodes[node];
        if ([...c.located].some(([o, l]) => o.kind.id === 'bufferStop' && Math.hypot(l.point.x - n.x, l.point.y - n.y) < 20)) return null;
        const d = new Draft(c);
        d.main = d.object('bufferStop', {}, placementAt(c, { piece: piece.id, along, forward: along === 0 }));
        return draftBody(d, `Buffer stop ${d.main} at the free end of ${piece.trackId || piece.linkId}${kmText(d.creates[0]?.km)}`);
      }
      return null;
    },
  },
  {
    id: 'track-platform',
    kinds: ['track'],
    label: 'Platform',
    icon: 'platform',
    build: (c) => {
      if (!c.loc) return null;
      const at = placementAt(c, cursorOf(c)!);
      const km = kmOn(c, at.trackId, at.point);
      const n = cellsWithAttrPrefix(c, 'rdAnchorType', 'platform') + 1;
      const d = new Draft(c);
      const side = c.point.y < at.point.y ? 'above' : 'below';
      if (!d.trackside({ id: `P${n}`, type: 'platform', trackId: at.trackId, km: km === null ? null : roundKm(km), side }, 'Platform', at, `P${n}`)) return null;
      return draftBody(d, `Platform P${n} ${side} ${at.trackId}${kmText(km ?? undefined)}`);
    },
  },
];

function cellsWithAttrPrefix(c: Ctx, attr: string, value: string): number {
  return Object.values(c.model.cells ?? {}).filter((cell) => readAttr(cell, attr) === value).length;
}

