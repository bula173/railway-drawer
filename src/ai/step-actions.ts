/**
 * @file step-actions.ts
 * @brief Runtime state changes the AI makes on the drawing: object states (set_states) and the
 *        states / route actions of a scenario step (add_scenario_step, build_scenario). Resolving is
 *        separate from applying, so a step with an unknown id changes nothing.
 */
import { Point } from '@maxgraph/core';
import type { Cell, Graph } from '@maxgraph/core';
import { styleOf } from '../railway/layout-lint';
import { RADIO_STYLE_KEY, radioWaypoints } from './cell-tools';
import { applyObjectStates, cellSchemeId, readStates, resetAllStates, resetObjectStates, runRouteCommand } from '../railway/state-apply';
import type { StateItem } from '../railway/state-apply';
import { schemeDimensions, stateOption } from '../railway/states';
import type { StateDimension } from '../railway/states';
import type { RailObject } from '../railway/validation';
import { parseNumber, splitRefList } from '../railway/catalogue';
import { kmScaleOf } from '../railway/km';
import { readAttr } from '../railway/object-data';
import { TURN_KM_ATTR, TURN_TRACK_ATTR } from '../railway/lrbg';
import { describeFollow, findJunction, orientTrain, planTrainFollow, refreshConsistLabels, trackIdOf, trainLabelFor } from '../railway/train-follow';
import type { FollowPlan } from '../railway/train-follow';
import { labelsCoveredBy, placeLabels } from '../railway/label-placement';
import { absoluteBounds } from '../railway/geometry';
import { findObject, validIdsText } from './tool-kit';
import type { Input } from './tool-kit';

export const STATE_DIMENSIONS: StateDimension[] = ['state', 'aspect', 'position'];

/** Kinds that carry runtime states (named in "valid ids" messages). */
const STATE_KINDS = ['train', 'trackSection', 'track', 'points', 'signal', 'route', 'levelCrossing', 'balise', 'baliseGroup', 'leu', 'axleCounter', 'insulatedJoint'] as const;

/** A train moved to a new front km (state item `at`, optionally onto another `track`). */
export interface TrainMove {
  cell: Cell;
  km: number;
  x: number;
  /** New y of the train (moved onto another track). */
  y?: number;
  train: RailObject;
  fromTrack: RailObject;
  toTrack: RailObject;
  /** Front km before the move (null: unknown). */
  fromKm: number | null;
  /** Drive the infrastructure (sections, signals, routes, points) along the way. */
  follow: boolean;
  /** Moved along with this coupled train (one consist): its id. */
  withConsist?: string;
}

/** What a following move did (set_states / step result). */
export interface FollowReport {
  train: string;
  report: Record<string, unknown>;
}

/** A train turned round where it stands (change of cab): the front becomes the old rear. */
export interface TrainTurn {
  cell: Cell;
  train: RailObject;
  direction: 'nominal' | 'reverse';
  /** New front km (the old rear end). */
  km: number | null;
  /** Drawing x of the new front on the track line (the symbol moves there when it is not drawn to its length). */
  x?: number;
}

/** A train coupled to another one (joining) or uncoupled (coupledTo ""). */
export interface TrainCoupling {
  cell: Cell;
  coupledTo: string;
}

export interface ResolvedStates {
  stateItems: StateItem[];
  moves: TrainMove[];
  turns: TrainTurn[];
  couplings: TrainCoupling[];
  resetCells: Cell[];
  problems: string[];
  /** Coupled vehicles moved along with a listed train (one consist). */
  consistMoves: Array<{ train: string; with: string; at: number; track: string }>;
  /** Ids that match no object. */
  unknown: string[];
}

/** Resolves `[{id, kind?, state?, aspect?, position?, reset?}]` against the drawing's objects. */
export function resolveStateItems(objects: RailObject[], items: Input[]): ResolvedStates {
  const out: ResolvedStates = { stateItems: [], moves: [], turns: [], couplings: [], resetCells: [], problems: [], consistMoves: [], unknown: [] };
  for (const item of items) {
    const found = findObject(objects, String(item.id), item.kind as string | undefined);
    if (found.length === 0) {
      out.unknown.push(String(item.id));
      out.problems.push(`${String(item.id)}: not found`);
      continue;
    }
    for (const o of found) {
      if (item.reset === true) {
        out.resetCells.push(o.cell);
        continue;
      }
      let turned: TrainTurn | null = null;
      if (typeof item.direction === 'string' && item.direction) {
        const turn = resolveTurn(o, item.direction, objects);
        if (typeof turn === 'string') out.problems.push(turn);
        else if (turn) {
          out.turns.push(turn);
          turned = turn;
        }
      }
      if (typeof item.coupledTo === 'string') {
        const partner = item.coupledTo.trim();
        const other = partner ? findObject(objects, partner, 'train')[0] : undefined;
        if (o.kind.id !== 'train') out.problems.push(`${o.id}: only trains can be coupled`);
        else if (partner && !other) out.problems.push(`${o.id}: coupledTo train "${partner}" not found; trains: ${validIdsText(objects, ['train'])}`);
        else if (other === o) out.problems.push(`${o.id}: a train cannot be coupled to itself`);
        else out.couplings.push({ cell: o.cell, coupledTo: other ? other.id : '' });
      }
      if (item.at !== undefined && item.at !== null && item.at !== '') {
        const move = resolveMove(objects, o, item.at, item.track, item.follow === true);
        if (typeof move === 'string') out.problems.push(move);
        else {
          // turned round first: the move starts at the new front
          if (turned && turned.km !== null) move.fromKm = turned.km;
          out.moves.push(move);
        }
      }
      const onlyTrain = (item.at !== undefined && item.at !== null && item.at !== '') || turned || typeof item.coupledTo === 'string';
      if (onlyTrain && !STATE_DIMENSIONS.some((d) => typeof item[d] === 'string')) continue;
      const scheme = cellSchemeId(o.cell);
      if (!scheme) {
        out.problems.push(`${o.id}: ${o.kind.label.toLowerCase()} has no states`);
        continue;
      }
      const change: StateItem['change'] = {};
      for (const d of STATE_DIMENSIONS) {
        const v = item[d];
        if (typeof v !== 'string') continue;
        const dim = schemeDimensions(scheme).find((x) => x.dimension === d);
        if (!dim) {
          out.problems.push(`${o.id}: no ${d}`);
          continue;
        }
        if (v.trim() === '') change[d] = null;
        else if (stateOption(scheme, d, v.trim())) change[d] = v.trim();
        else out.problems.push(`${o.id}: ${d} "${v}" is not one of ${dim.options.map((x) => x.value).join('|')}`);
      }
      if (Object.keys(change).length > 0) out.stateItems.push({ cell: o.cell, change });
    }
  }
  addConsistMoves(objects, out);
  return out;
}

/**
 * The trains coupled with `train` (one consist, transitively over rdCoupledTo in either direction).
 * Of the couplings in the same call only the splits ("") count: a train that drives up and couples
 * in one item ({id, at, coupledTo}) moves alone, then couples. Without `train` itself.
 */
export function consistOf(objects: readonly RailObject[], train: RailObject, pending: readonly TrainCoupling[] = []): RailObject[] {
  const trains = objects.filter((o) => o.kind.id === 'train');
  const partnerOf = new Map<RailObject, string>();
  for (const o of trains) {
    const p = pending.find((c) => c.cell === o.cell);
    const to = (p && !p.coupledTo ? '' : readAttr(o.cell, 'rdCoupledTo')).trim().toUpperCase();
    if (to) partnerOf.set(o, to);
  }
  const seen = new Set<RailObject>([train]);
  const queue = [train];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const o of trains) {
      if (seen.has(o)) continue;
      if (partnerOf.get(o) === cur.id.toUpperCase() || partnerOf.get(cur) === o.id.toUpperCase()) {
        seen.add(o);
        queue.push(o);
      }
    }
  }
  seen.delete(train);
  return [...seen];
}

/**
 * A move of one vehicle of a consist moves the others too (same distance along the path, gaps
 * kept, the same follow), unless they have their own `at` in the call.
 */
function addConsistMoves(objects: RailObject[], out: ResolvedStates): void {
  const movedCells = new Set(out.moves.map((m) => m.cell));
  for (const m of [...out.moves]) {
    if (m.fromKm === null) continue;
    for (const p of consistOf(objects, m.train, out.couplings)) {
      if (movedCells.has(p.cell)) continue;
      const pKm = parseNumber(p.values.km || readAttr(p.cell, 'rdKm'), 'km');
      const pTrack = findObject(objects, trackIdOf(p), 'track')[0];
      if (pKm === null || !pTrack) continue;
      if (pTrack !== m.fromTrack) {
        out.problems.push(`${p.id}: coupled to ${m.train.id} but on another track (${pTrack.id}): give it its own {id, at, track} in the same call`);
        continue;
      }
      const target = consistTarget(objects, m, pKm);
      if (typeof target === 'string') {
        out.problems.push(`${p.id} (coupled to ${m.train.id}): ${target}`);
        continue;
      }
      const move = resolveMove(objects, p, target.km, target.track.id, m.follow);
      if (typeof move === 'string') {
        out.problems.push(`${move} (moved with the coupled ${m.train.id})`);
        continue;
      }
      move.withConsist = m.train.id;
      out.moves.push(move);
      movedCells.add(p.cell);
      out.consistMoves.push({ train: p.id, with: m.train.id, at: move.km, track: target.track.id });
    }
  }
}

/** Where a coupled vehicle (front at `pKm` on the mover's old track) goes when `m` moves. */
function consistTarget(objects: RailObject[], m: TrainMove, pKm: number): { km: number; track: RailObject } | string {
  const r5 = (x: number): number => Math.round(x * 1e5) / 1e5;
  if (m.toTrack === m.fromTrack) return { km: r5(pKm + (m.km - m.fromKm!)), track: m.toTrack };
  // onto another track over the points: keep the gap along the path through the junction
  const j = findJunction(objects, m.fromTrack, m.toTrack);
  if (!j) return `no points join ${m.fromTrack.id} and ${m.toTrack.id}`;
  const dirB = j.kmA === m.fromKm ? 1 : Math.sign(j.kmA - m.fromKm!);
  const gap = (m.fromKm! - pKm) * dirB; // > 0: the vehicle is behind the mover
  const dirA = m.km === j.kmB ? 1 : Math.sign(m.km - j.kmB);
  const onTo = Math.abs(m.km - j.kmB);
  if (gap <= onTo) return { km: r5(m.km - gap * dirA), track: m.toTrack };
  return { km: r5(j.kmA - (gap - onTo) * dirB), track: m.fromTrack };
}

/** Width of a drawn train in km of its track (the km scale of the track line). */
function drawnLengthKm(train: RailObject, track: RailObject | undefined): number | null {
  const scale = track ? kmScaleOf(track) : null;
  const w = Number(train.cell.getGeometry()?.width) || 0;
  if (!scale || w <= 0 || scale.length <= 0) return null;
  return (w * Math.abs(scale.kmEnd - scale.kmStart)) / scale.length;
}

/**
 * Turns a train round where it stands (change of cab, reversing): the front km becomes the old rear
 * end (by its length, else its drawn width), the direction and the arrow of its label flip, the
 * symbol is mirrored with its nose at the new front. null: already that way.
 */
function resolveTurn(o: RailObject, direction: unknown, objects?: RailObject[]): TrainTurn | string | null {
  if (o.kind.id !== 'train') return `${o.id}: only trains have a direction`;
  if (direction !== 'nominal' && direction !== 'reverse') return `${o.id}: direction "${String(direction)}" is not nominal|reverse`;
  const now = (o.values.direction || readAttr(o.cell, 'rdDirection') || 'nominal') === 'reverse' ? 'reverse' : 'nominal';
  if (now === direction) return null;
  const fromKm = parseNumber(o.values.km || readAttr(o.cell, 'rdKm'), 'km');
  const track = objects ? findObject(objects, trackIdOf(o), 'track')[0] : undefined;
  const metres = parseNumber(o.values.length || readAttr(o.cell, 'rdLength'), 'number');
  const len = metres !== null && metres > 0 ? metres / 1000 : drawnLengthKm(o, track) ?? 0.2;
  const km = fromKm === null ? null : Math.round((fromKm - (now === 'reverse' ? -1 : 1) * len) * 1e5) / 1e5;
  const scale = track ? kmScaleOf(track) : null;
  // the follow planning of a move in the same item reads the new direction
  o.values.direction = direction;
  return { cell: o.cell, train: o, direction, km, ...(scale && km !== null ? { x: pointOnScale(scale, km).x } : {}) };
}

/** Where a train goes for `at` (km on its own track, or on `trackRef`), or the problem. */
function resolveMove(objects: RailObject[], o: RailObject, at: unknown, trackRef: unknown, follow: boolean): TrainMove | string {
  if (o.kind.id !== 'train') return `${o.id}: only trains can be moved with "at" (move other objects in the Railway Script)`;
  const km = typeof at === 'number' ? at : parseNumber(String(at), 'km');
  if (km === null) return `${o.id}: at "${String(at)}" is not a km`;
  const ownId = trackIdOf(o);
  const fromTrack = findObject(objects, ownId, 'track')[0];
  const wanted = typeof trackRef === 'string' && trackRef.trim() ? trackRef.trim() : ownId;
  const track = findObject(objects, wanted, 'track')[0];
  if (!track) return `${o.id}: track "${wanted}" not found; tracks: ${validIdsText(objects, ['track'])}`;
  const scale = kmScaleOf(track);
  if (!scale) return `${o.id}: track ${track.id} has no km range (give the train track and at in the Railway Script)`;
  const lo = Math.min(scale.kmStart, scale.kmEnd);
  const hi = Math.max(scale.kmStart, scale.kmEnd);
  if (km < lo - 1e-9 || km > hi + 1e-9) return `${o.id}: km ${km} is outside track ${track.id} (${lo}–${hi})`;
  const p = pointOnScale(scale, km);
  const fromKm = parseNumber(o.values.km || readAttr(o.cell, 'rdKm'), 'km');
  let y: number | undefined;
  if (fromTrack && fromTrack !== track) {
    // keep the train's offset to its track line on the new track
    const oldScale = kmScaleOf(fromTrack);
    const geo = o.cell.getGeometry();
    const oldY = oldScale && fromKm !== null ? pointOnScale(oldScale, fromKm).y : null;
    if (geo && oldY !== null) y = Math.round((p.y + (geo.y - oldY)) * 100) / 100;
  }
  return { cell: o.cell, km, x: p.x, ...(y !== undefined ? { y } : {}), train: o, fromTrack: fromTrack ?? track, toTrack: track, fromKm, follow };
}

function pointOnScale(scale: NonNullable<ReturnType<typeof kmScaleOf>>, km: number): { x: number; y: number } {
  const t = scale.kmEnd === scale.kmStart ? 0 : (km - scale.kmStart) / (scale.kmEnd - scale.kmStart);
  let rest = t * scale.length;
  for (let i = 1; i < scale.line.length; i++) {
    const a = scale.line[i - 1];
    const b = scale.line[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (rest <= len || i === scale.line.length - 1) {
      const f = len === 0 ? 0 : Math.min(1, rest / len);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    rest -= len;
  }
  return scale.line[0];
}

/**
 * Moves trains (front at the km, rdKm / rdTrackId / rdDirection updated), inside the caller's
 * update. A following move (follow=true) also drives the infrastructure (train-follow.ts); ids in
 * `explicit` got their own states in the same call and are left alone. Reports go to `reports`.
 */
export function applyMoves(graph: Graph, moves: TrainMove[], objects: RailObject[] = [], explicit: ReadonlySet<string> = new Set(), reports?: FollowReport[]): number {
  const model = graph.getDataModel();
  let n = 0;
  const movedCells: Cell[] = [];
  const plans = moves.map((m) => (m.follow && m.fromKm !== null ? planTrainFollow(objects, { train: m.train, fromKm: m.fromKm, toKm: m.km, fromTrack: m.fromTrack, toTrack: m.toTrack, explicit }) : null));
  keepOccupiedUnderTrains(plans, objects);
  // where the trains stood (their ID above, the symbols' IDs below the line): the IDs they pushed
  // aside (an axle counter ID onto the signal below) go back to a clear place once they have left
  const before = moves.flatMap((m) => {
    const b = absoluteBounds(m.cell);
    return b ? [{ x: b.x, y: b.y - 16, w: b.width, h: b.height + 40 }] : [];
  });
  moves.forEach((m, i) => {
    const geo = m.cell.getGeometry();
    if (!geo) return;
    const plan = plans[i];
    const g = geo.clone();
    // the front of the train at the km (as the Railway Script and the train run draw it): the body behind
    const reverse = (plan ? plan.direction : readAttr(m.cell, 'rdDirection')) === 'reverse';
    g.x = Math.round((reverse ? m.x : m.x - geo.width) * 100) / 100;
    if (m.y !== undefined) g.y = m.y;
    if (g.x !== geo.x || g.y !== geo.y) {
      model.setGeometry(m.cell, g);
      n++;
      movedCells.push(m.cell);
    }
    const value = m.cell.getValue() as unknown;
    if (value instanceof Element) {
      const attrs: Record<string, string> = { rdKm: String(m.km) };
      if (m.toTrack !== m.fromTrack) attrs.rdTrackId = m.toTrack.id;
      if (plan && plan.direction !== (readAttr(m.cell, 'rdDirection') || 'nominal')) attrs.rdDirection = plan.direction;
      if (Object.entries(attrs).some(([k, v]) => value.getAttribute(k) !== v)) {
        const v = value.cloneNode(true) as Element;
        for (const [k, val] of Object.entries(attrs)) v.setAttribute(k, val);
        // running onto a branch in the other km sense: the symbol and its arrow turn with it
        if (attrs.rdDirection) {
          const label = v.getAttribute('label');
          if (label !== null) v.setAttribute('label', trainLabelFor(label, attrs.rdDirection));
        }
        model.setValue(m.cell, v);
        if (attrs.rdDirection) orientTrain(model, m.cell, attrs.rdDirection);
      }
    }
    if (plan) {
      if (plan.items.length > 0) n += applyObjectStates(graph, plan.items).length;
      reports?.push({ train: m.train.id, report: { ...describeFollow(plan), ...(m.withConsist ? { withConsist: m.withConsist } : {}) } });
    }
  });
  // the train's ID ("TR1 ▶") off the labels it now stands next to (a border board, an axle counter
  // ID); a section / axle counter ID the train now stands on moves clear of it
  if (moves.length > 0) {
    const trains = moves.map((m) => m.cell);
    n += placeLabels(model, new Set([...trains, ...labelsCoveredBy(model, trains, before)]));
  }
  // radio links (preset radio) come down onto the train where it now is (clear of its ID's new place)
  rerouteRadioLinks(graph, moves.map((m) => m.cell));
  return n;
}

/** Radio links (preset radio) of the trains come down onto them again (moved, label changed). Inside the caller's update. */
export function rerouteRadioLinks(graph: Graph, trains: readonly Cell[]): number {
  const model = graph.getDataModel();
  let n = 0;
  for (const cell of trains) {
    for (const edge of cell.getEdges?.() ?? []) {
      if (styleOf(edge)[RADIO_STYLE_KEY] !== '1') continue;
      const eg = edge.getGeometry();
      const rbc = edge.getTerminal(true) === cell ? edge.getTerminal(false) : edge.getTerminal(true);
      const way = rbc ? radioWaypoints(rbc, cell) : null;
      if (!eg || !way) continue;
      const pts = edge.getTerminal(true) === cell ? way.reverse() : way;
      const now = eg.points ?? [];
      if (now.length === pts.length && now.every((p, i) => p.x === pts[i].x && p.y === pts[i].y)) continue;
      const ng = eg.clone();
      ng.points = pts.map((p) => new Point(p.x, p.y));
      model.setGeometry(edge, ng);
      n++;
    }
  }
  return n;
}

/**
 * Several trains moved in one call (a consist, or two trains): one train's plan must not free a
 * section another train now stands on, nor release a route over it.
 */
function keepOccupiedUnderTrains(plans: Array<FollowPlan | null>, objects: readonly RailObject[]): void {
  const live = plans.filter((p): p is FollowPlan => p !== null);
  if (live.length < 2) return;
  const under = new Set(live.flatMap((p) => p.extent.map((id) => id.toUpperCase())));
  const kindOf = new Map(objects.map((o) => [o.cell, o.kind.id]));
  for (const p of live) {
    p.items = p.items.filter((item) => {
      if (item.change.state !== 'free') return true;
      const kind = kindOf.get(item.cell);
      const id = readAttr(item.cell, 'rdId').toUpperCase();
      if (kind === 'trackSection') return !under.has(id);
      if (kind === 'route') return !splitRefList(readAttr(item.cell, 'rdSections')).some((x) => under.has(x.toUpperCase()));
      return true;
    });
    p.freed = p.freed.filter((id) => !under.has(id.toUpperCase()));
    p.routesReleased = p.routesReleased.filter((id) => p.items.some((item) => readAttr(item.cell, 'rdId') === id));
  }
}

/** Turns trains round (inside the caller's update): rdDirection, rdKm, the turn mark (rdTurnKm / rdTurnTrack), the label arrow. */
export function applyTurns(graph: Graph, turns: TrainTurn[]): number {
  const model = graph.getDataModel();
  let n = 0;
  for (const t of turns) {
    const value = t.cell.getValue() as unknown;
    if (!(value instanceof Element)) continue;
    const v = value.cloneNode(true) as Element;
    v.setAttribute('rdDirection', t.direction);
    if (t.km !== null) v.setAttribute('rdKm', String(t.km));
    // the change of orientation, for the LRBG (src/railway/lrbg.ts): the group ahead of the new front
    v.setAttribute(TURN_KM_ATTR, t.km !== null ? String(t.km) : '');
    v.setAttribute(TURN_TRACK_ATTR, trackIdOf(t.train));
    const label = v.getAttribute('label');
    if (label !== null) v.setAttribute('label', trainLabelFor(label, t.direction));
    model.setValue(t.cell, v);
    orientTrain(model, t.cell, t.direction);
    // the nose at the new front (a symbol longer than its train, e.g. a loco, moves)
    const geo = t.cell.getGeometry();
    if (geo && t.x !== undefined) {
      const x = Math.round((t.direction === 'reverse' ? t.x : t.x - geo.width) * 100) / 100;
      if (Math.abs(x - geo.x) > 0.01) {
        const g = geo.clone();
        g.x = x;
        model.setGeometry(t.cell, g);
      }
    }
    n++;
  }
  return n;
}

/** Couples / uncouples trains (rdCoupledTo; check_layout does not count a coupled pair as overlapping). */
export function applyCouplings(graph: Graph, couplings: TrainCoupling[], objects: readonly RailObject[] = []): number {
  const model = graph.getDataModel();
  let n = 0;
  for (const c of couplings) {
    const value = c.cell.getValue() as unknown;
    if (!(value instanceof Element) || (value.getAttribute('rdCoupledTo') ?? '') === c.coupledTo) continue;
    const v = value.cloneNode(true) as Element;
    if (c.coupledTo) v.setAttribute('rdCoupledTo', c.coupledTo);
    else v.removeAttribute('rdCoupledTo');
    model.setValue(c.cell, v);
    n++;
  }
  // one label per consist ("TR1+TR2 ▶"); the radio links come down clear of the labels' new places
  if (couplings.length > 0) {
    const trains = objects.filter((o) => o.kind.id === 'train').map((o) => o.cell);
    n += refreshConsistLabels(model, trains);
    rerouteRadioLinks(graph, trains);
  }
  return n;
}

/** Upper-case ids given explicit states (follow leaves them alone). */
export function explicitIds(resolved: ResolvedStates): Set<string> {
  const ids = new Set<string>();
  for (const item of [...resolved.stateItems.map((i) => i.cell), ...resolved.resetCells]) {
    const id = readAttr(item, 'rdId');
    if (id) ids.add(id.toUpperCase());
  }
  return ids;
}

export interface StepActions {
  /** Absolute states for listed objects: `[{id, state|aspect|position}]` ("" = default). */
  states?: Input[];
  /** Route actions, run before `states`: `[{id, action: set|occupy|release}]`. */
  routes?: Input[];
  /** Reset every object's state (free / stop / normal) before the routes and states. */
  resetStates?: boolean;
}

export interface PreparedStep {
  run(): number;
  /** What following train moves did (after run). */
  follow: FollowReport[];
}

/**
 * Checks a step's states and route actions against the drawing and returns the runner, or throws
 * an Error naming the unknown ids together with the valid ones (nothing changed then).
 */
export function prepareStepActions(graph: Graph, objects: RailObject[], actions: StepActions, label = 'step'): PreparedStep {
  const states = resolveStateItems(objects, actions.states ?? []);
  const problems = [...states.problems];
  const routeCalls: Array<{ cell: Cell; action: 'set' | 'occupy' | 'release' }> = [];
  const unknownRoutes: string[] = [];
  for (const r of actions.routes ?? []) {
    const route = findObject(objects, String(r.id), 'route')[0];
    if (!route) {
      unknownRoutes.push(String(r.id));
      continue;
    }
    routeCalls.push({ cell: route.cell, action: r.action as 'set' | 'occupy' | 'release' });
  }
  if (problems.length > 0 || unknownRoutes.length > 0) {
    const parts: string[] = [];
    if (states.unknown.length > 0) parts.push(`unknown object id(s) ${states.unknown.join(', ')} — valid ids: ${validIdsText(objects, STATE_KINDS)}`);
    const other = problems.filter((p) => !p.endsWith(': not found'));
    if (other.length > 0) parts.push(other.slice(0, 10).join('; '));
    if (unknownRoutes.length > 0) {
      const routes = validIdsText(objects, ['route']);
      parts.push(`unknown route(s) ${unknownRoutes.join(', ')} — ${routes === 'none' ? 'the drawing has no routes: create one with the routes tool (action add, from/to signal ids) first' : `valid routes: ${routes}`}`);
    }
    throw new Error(`${label}: ${parts.join('. ')}. Nothing was changed.`);
  }
  const reports: FollowReport[] = [];
  return {
    follow: reports,
    run: () => {
      let changed = 0;
      const model = graph.getDataModel();
      model.beginUpdate();
      try {
        if (actions.resetStates) changed += resetAllStates(graph).length;
        for (const r of routeCalls) changed += runRouteCommand(graph, r.cell, r.action).changed.length;
        if (states.resetCells.length > 0) changed += resetObjectStates(graph, states.resetCells).length;
        if (states.stateItems.length > 0) changed += applyObjectStates(graph, states.stateItems).length;
        changed += applyTurns(graph, states.turns) + applyCouplings(graph, states.couplings, objects);
        if (states.moves.length > 0) changed += applyMoves(graph, states.moves, objects, explicitIds(states), reports);
      } finally {
        model.endUpdate();
      }
      return changed;
    },
  };
}

/** States of every object with a scheme (to put the drawing back after build_scenario). */
export function captureObjectStates(objects: RailObject[]): Array<{ cell: Cell; states: Record<StateDimension, string> }> {
  return objects.filter((o) => cellSchemeId(o.cell)).map((o) => ({ cell: o.cell, states: readStates(o.cell) }));
}

/** Puts captured states back (only on objects whose states differ now). */
export function restoreObjectStates(graph: Graph, captured: ReturnType<typeof captureObjectStates>): number {
  const items: StateItem[] = [];
  for (const { cell, states } of captured) {
    const now = readStates(cell);
    const scheme = cellSchemeId(cell);
    if (!scheme) continue;
    const change: StateItem['change'] = {};
    for (const dim of schemeDimensions(scheme)) {
      const d = dim.dimension;
      if ((now[d] ?? '') !== (states[d] ?? '')) change[d] = states[d] ? states[d] : null;
    }
    if (Object.keys(change).length > 0) items.push({ cell, change });
  }
  return items.length > 0 ? applyObjectStates(graph, items).length : 0;
}
