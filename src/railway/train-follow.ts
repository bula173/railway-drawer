/**
 * @file train-follow.ts
 * @brief A train moved in steps (set_states `{id, at, track?, follow: true}`) drives the
 *        infrastructure like a real one, by km along its path (no geometry guessing):
 *        - the track sections under the new train extent (front .. front - length) become occupied;
 *        - sections the train left (old extent and everything swept between the old and the new
 *          tail) that were occupied / reserved / overlap become free (sequential release);
 *        - lit signals passed by the front, facing the train, go back to stop;
 *        - a set route whose entry signal the front passed is "in use"; a route in use whose
 *          sections are all free afterwards is released (route and overlap free; points stay);
 *        - moving onto another track (`track`) runs over the points joining the two tracks, which
 *          are put in reverse (the train's direction follows the branch).
 *        Planning is pure (planTrainFollow); the caller applies the state items in its update.
 */
import { parseNumber, splitRefList } from './catalogue';
import { kmScaleOf } from './km';
import { readAttr } from './object-data';
import { cellSchemeId, readStates } from './state-apply';
import type { StateItem } from './state-apply';
import type { RailObject } from './validation';
import type { Cell, GraphDataModel } from '@maxgraph/core';
import { styleOf } from './layout-lint';
import { parsePointsList } from './routes';
import { mirrorChildren, pictogramFacing } from './train-symbol';

/** Tolerance (km) for "touches" when comparing km ranges: 1 m. */
const EPS_KM = 0.001;
/** Points count as joining two tracks when their km lies this close (km) to an end of the other track. */
const JUNCTION_KM = 0.08;

const up = (s: string): string => s.trim().toUpperCase();
const kmOf = (o: RailObject, key = 'km'): number | null => parseNumber(o.values[key] || readAttr(o.cell, `rd${key[0].toUpperCase()}${key.slice(1)}`), 'km');
export const trackIdOf = (o: RailObject): string => o.values.trackId || readAttr(o.cell, 'rdTrackId');
const directionOf = (o: RailObject): 1 | -1 => ((o.values.direction || readAttr(o.cell, 'rdDirection') || 'nominal') === 'reverse' ? -1 : 1);

/**
 * The label of a train for a direction of travel: the generated "%rdId% ▶" / "◀ %rdId%" arrow moves
 * to the other side; a label without an arrow stays as it is.
 */
export function trainLabelFor(label: string, direction: string): string {
  if (!/[◀▶]/.test(label)) return label;
  const core = label.replace(/[◀▶]/g, '').replace(/\s{2,}/g, ' ').trim();
  return direction === 'reverse' ? `◀ ${core}` : `${core} ▶`;
}

/** Attribute keeping the generated label of a coupled (non-leading) vehicle while its consist shows one label. */
export const HIDDEN_LABEL_ATTR = 'rdConsistLabel';

/** The id core of a generated train label ("TR1+TR2 ▶" -> "TR1"; "◀ %rdId%" -> "%rdId%"). */
const labelBase = (label: string): string => label.replace(/[◀▶]/g, '').trim().split('+')[0].trim();

/**
 * One label per consist: the vehicle the others are coupled to shows "TR1+TR2 ▶" (its generated
 * label plus the coupled ids), the coupled vehicles show none; uncoupled, each shows its own again.
 * Only generated labels (with the direction arrow) change. Inside the caller's update.
 */
export function refreshConsistLabels(model: GraphDataModel, trains: readonly Cell[]): number {
  const idOf = (c: Cell): string => readAttr(c, 'rdId');
  const byId = new Map(trains.map((c) => [idOf(c).toUpperCase(), c]));
  const leadOf = (c: Cell): Cell => {
    let cur = c;
    for (let i = 0; i < trains.length; i++) {
      const next = byId.get(readAttr(cur, 'rdCoupledTo').trim().toUpperCase());
      if (!next || next === c) break;
      cur = next;
    }
    return cur;
  };
  let n = 0;
  for (const c of trains) {
    const value = c.getValue() as unknown;
    if (!(value instanceof Element)) continue;
    const label = value.getAttribute('label') ?? '';
    const hidden = value.getAttribute(HIDDEN_LABEL_ATTR);
    const lead = leadOf(c);
    const direction = readAttr(c, 'rdDirection') || 'nominal';
    let next = label;
    let keep: string | null = hidden;
    if (lead !== c) {
      if (/[◀▶]/.test(label)) {
        keep = direction === 'reverse' ? `◀ ${labelBase(label)}` : `${labelBase(label)} ▶`;
        next = '';
      }
    } else {
      if (label === '' && hidden !== null) next = trainLabelFor(hidden, direction);
      keep = null;
      if (/[◀▶]/.test(next)) {
        const members = trains.filter((t) => t !== c && leadOf(t) === c).map(idOf);
        next = trainLabelFor(`${labelBase(next)}${members.map((m) => `+${m}`).join('')} ▶`, direction);
      }
    }
    if (next === label && keep === hidden) continue;
    const v = value.cloneNode(true) as Element;
    v.setAttribute('label', next);
    if (keep === null) v.removeAttribute(HIDDEN_LABEL_ATTR);
    else v.setAttribute(HIDDEN_LABEL_ATTR, keep);
    model.setValue(c, v);
    n++;
  }
  return n;
}

/** A style with one key changed (string or maxGraph style object). */
function withStyleKey(raw: unknown, key: string, value: string): unknown {
  if (typeof raw === 'string') {
    const re = new RegExp(`(^|;)${key}=[^;]*`);
    return re.test(raw) ? raw.replace(re, `$1${key}=${value}`) : `${raw.replace(/;?$/, ';')}${key}=${value};`;
  }
  return { ...((raw as Record<string, unknown>) ?? {}), [key]: value };
}

/**
 * Points a train symbol in its direction of travel: the library pictogram (train-symbol.ts, its
 * direction arrow tells where it points) is mirrored inside its group; an older generated train
 * (body + a nose triangle, direction east) gets its parts mirrored and the nose pointing west for
 * reverse. Returns whether anything changed (changes go through the model: call inside an update).
 */
export function orientTrain(model: GraphDataModel, cell: Cell, direction: string): boolean {
  const facing = pictogramFacing(cell);
  if (facing) {
    if (facing === (direction === 'reverse' ? 'west' : 'east')) return false;
    mirrorChildren(model, cell);
    return true;
  }
  const g = cell.getGeometry();
  const kids = cell.getChildren?.() ?? [];
  const nose = kids.find((k) => ['east', 'west'].includes(styleOf(k).direction ?? ''));
  const want = direction === 'reverse' ? 'west' : 'east';
  if (!g || !nose || styleOf(nose).direction === want) return false;
  for (const k of kids) {
    const kg = k.getGeometry();
    if (kg && !kg.relative) {
      const n = kg.clone();
      n.x = Math.round((g.width - kg.x - kg.width) * 100) / 100;
      model.setGeometry(k, n);
    }
    const d = styleOf(k).direction;
    if (d === 'east' || d === 'west') model.setStyle(k, withStyleKey(k.getStyle(), 'direction', d === 'east' ? 'west' : 'east') as never);
  }
  return true;
}

/** One track of the train's path: path coordinate s (km, growing in travel direction) = (km - origin) * dir. */
interface PathTrack {
  trackId: string;
  origin: number;
  dir: 1 | -1;
  /** Part of the path on this track: s <= 0 (track before the junction) or s >= 0 (after it); both for a single track. */
  side: 'before' | 'after' | 'all';
}

export interface FollowPlan {
  items: StateItem[];
  /** New travel direction of the train (changes when it runs onto a branch in the other km sense). */
  direction: 'nominal' | 'reverse';
  occupied: string[];
  /** Every section under the new train extent (occupied before or now). */
  extent: string[];
  freed: string[];
  signalsToStop: string[];
  routesInUse: string[];
  routesReleased: string[];
  points: Record<string, string>;
  warnings: string[];
}

export interface FollowInput {
  train: RailObject;
  /** km of the front before the move (on the old track). */
  fromKm: number;
  /** New front km (on `toTrack`). */
  toKm: number;
  fromTrack: RailObject;
  toTrack: RailObject;
  /** Ids given explicit states in the same call: follow leaves them alone. */
  explicit?: ReadonlySet<string>;
}

/** Train length in km: its `length` (m), else its drawn width on the track scale, else 200 m. */
export function trainLengthKm(train: RailObject, track: RailObject): number {
  const m = parseNumber(train.values.length || readAttr(train.cell, 'rdLength'), 'number');
  if (m !== null && m > 0) return m / 1000;
  const scale = kmScaleOf(track);
  const w = Number(train.cell.getGeometry()?.width) || 0;
  if (scale && w > 0 && scale.kmEnd !== scale.kmStart) return (w * Math.abs(scale.kmEnd - scale.kmStart)) / scale.length;
  return 0.2;
}

/** The points joining tracks `a` and `b`: km on a and km on b of the junction, or null. */
export function findJunction(objects: readonly RailObject[], a: RailObject, b: RailObject): { points: RailObject; kmA: number; kmB: number } | null {
  const ends = (t: RailObject): number[] => [kmOf(t, 'kmStart'), kmOf(t, 'kmEnd')].filter((x): x is number => x !== null);
  let best: { points: RailObject; kmA: number; kmB: number; d: number } | null = null;
  for (const p of objects) {
    if (p.kind.id !== 'points') continue;
    const km = kmOf(p);
    if (km === null) continue;
    const on = up(trackIdOf(p));
    const other = on === up(a.id) ? b : on === up(b.id) ? a : null;
    if (!other) continue;
    for (const e of ends(other)) {
      const d = Math.abs(e - km);
      if (d <= JUNCTION_KM && (!best || d < best.d)) best = on === up(a.id) ? { points: p, kmA: km, kmB: e, d } : { points: p, kmA: e, kmB: km, d };
    }
  }
  return best ? { points: best.points, kmA: best.kmA, kmB: best.kmB } : null;
}

/** The points at the rear end of `track` (in travel direction `dir`) joining another track, or null. */
export function rearJunction(objects: readonly RailObject[], track: RailObject, dir: 1 | -1): { track: RailObject; kmHere: number; kmOther: number } | null {
  const end = kmOf(track, dir === 1 ? 'kmStart' : 'kmEnd');
  if (end === null) return null;
  for (const other of objects) {
    if (other.kind.id !== 'track' || other === track) continue;
    const j = findJunction(objects, other, track);
    if (j && Math.abs(j.kmB - end) <= JUNCTION_KM && up(trackIdOf(j.points)) === up(other.id)) return { track: other, kmHere: j.kmB, kmOther: j.kmA };
  }
  return null;
}

/** km ranges (per track) of the path interval [s1, s2]. */
function rangesOf(path: PathTrack[], s1: number, s2: number): Array<{ trackId: string; lo: number; hi: number }> {
  const out: Array<{ trackId: string; lo: number; hi: number }> = [];
  for (const t of path) {
    const a = t.side === 'after' ? Math.max(s1, 0) : s1;
    const b = t.side === 'before' ? Math.min(s2, 0) : s2;
    if (b - a < -1e-9) continue;
    const k1 = t.origin + a * t.dir;
    const k2 = t.origin + b * t.dir;
    out.push({ trackId: t.trackId, lo: Math.min(k1, k2), hi: Math.max(k1, k2) });
  }
  return out;
}

/** Path coordinate of a km on a track of the path (null: not on the path). */
function sOf(path: PathTrack[], trackId: string, km: number): number | null {
  for (const t of path) {
    if (up(t.trackId) !== up(trackId)) continue;
    const s = (km - t.origin) * t.dir;
    if (t.side === 'before' && s > 1e-9) continue;
    if (t.side === 'after' && s < -1e-9) continue;
    return s;
  }
  return null;
}

/** Plans what the move does to the infrastructure (nothing is changed here). */
export function planTrainFollow(objects: readonly RailObject[], input: FollowInput): FollowPlan {
  const { train, fromKm, toKm, fromTrack, toTrack } = input;
  const explicit = input.explicit ?? new Set<string>();
  const warnings: string[] = [];
  const points: Record<string, string> = {};
  let path: PathTrack[];
  let dirAfter: 1 | -1 = directionOf(train);
  let s0: number;
  let s1: number;
  if (up(fromTrack.id) === up(toTrack.id)) {
    const dir = directionOf(train);
    // a branch / siding: the tail may still hang over the points on the track it came from
    const rear = rearJunction(objects, toTrack, dir);
    if (rear) {
      path = [
        { trackId: rear.track.id, origin: rear.kmOther, dir, side: 'before' },
        { trackId: toTrack.id, origin: rear.kmHere, dir, side: 'after' },
      ];
      s0 = (fromKm - rear.kmHere) * dir;
      s1 = (toKm - rear.kmHere) * dir;
    } else {
      path = [{ trackId: toTrack.id, origin: 0, dir, side: 'all' }];
      s0 = fromKm * dir;
      s1 = toKm * dir;
    }
  } else {
    const j = findJunction(objects, fromTrack, toTrack);
    if (!j) {
      warnings.push(`no points join ${fromTrack.id} and ${toTrack.id}: only the new track is followed`);
      path = [{ trackId: toTrack.id, origin: 0, dir: dirAfter, side: 'all' }];
      s1 = toKm * dirAfter;
      s0 = s1;
    } else {
      const dirB: 1 | -1 = j.kmA === fromKm ? directionOf(train) : j.kmA > fromKm ? 1 : -1;
      const dirA: 1 | -1 = toKm === j.kmB ? (j.kmB === kmOf(toTrack, 'kmStart') ? 1 : -1) : toKm > j.kmB ? 1 : -1;
      dirAfter = dirA;
      path = [
        { trackId: fromTrack.id, origin: j.kmA, dir: dirB, side: 'before' },
        { trackId: toTrack.id, origin: j.kmB, dir: dirA, side: 'after' },
      ];
      s0 = (fromKm - j.kmA) * dirB;
      s1 = (toKm - j.kmB) * dirA;
      if (!explicit.has(up(j.points.id))) points[j.points.id] = 'reverse';
    }
  }
  const length = trainLengthKm(train, toTrack);
  const forward = s1 >= s0;
  const newExtent = rangesOf(path, s1 - length, s1);
  const swept = rangesOf(path, Math.min(s0, s1) - length, Math.max(s0, s1));
  const overlaps = (o: RailObject, ranges: Array<{ trackId: string; lo: number; hi: number }>): boolean => {
    const a = kmOf(o, 'kmStart');
    const b = kmOf(o, 'kmEnd');
    if (a === null || b === null) return false;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return ranges.some((r) => up(r.trackId) === up(trackIdOf(o)) && Math.min(hi, r.hi) - Math.max(lo, r.lo) > EPS_KM);
  };

  const items: StateItem[] = [];
  const finalState = new Map<string, string>();
  const occupied: string[] = [];
  const extent: string[] = [];
  const freed: string[] = [];
  const sections = objects.filter((o) => o.kind.id === 'trackSection');
  const pathTracks = new Set(path.map((t) => up(t.trackId)));
  if (sections.some((s) => pathTracks.has(up(trackIdOf(s))) && kmOf(s, 'kmStart') === null)) warnings.push('some track sections on the path have no km start / end: they are not followed');
  for (const s of sections) {
    const now = readStates(s.cell).state || 'free';
    finalState.set(up(s.id), now);
    if (overlaps(s, newExtent)) extent.push(s.id);
    if (explicit.has(up(s.id))) continue;
    if (overlaps(s, newExtent)) {
      if (now !== 'occupied' && now !== 'disturbed') {
        items.push({ cell: s.cell, change: { state: 'occupied' } });
        occupied.push(s.id);
      }
      finalState.set(up(s.id), now === 'disturbed' ? now : 'occupied');
    } else if (overlaps(s, swept) && (now === 'occupied' || now === 'reserved' || now === 'overlap')) {
      items.push({ cell: s.cell, change: { state: 'free' } });
      freed.push(s.id);
      finalState.set(up(s.id), 'free');
    }
  }

  // signals passed by the front (forward moves), facing the train
  const signalsToStop: string[] = [];
  const passed = new Set<string>();
  if (forward && s1 - s0 > 1e-9) {
    for (const o of objects) {
      if (o.kind.id !== 'signal') continue;
      const km = kmOf(o);
      if (km === null) continue;
      const s = sOf(path, trackIdOf(o), km);
      if (s === null || s <= s0 + 1e-9 || s > s1 + 1e-9) continue;
      const leg = path.find((t) => up(t.trackId) === up(trackIdOf(o)));
      if (!leg || directionOf(o) !== leg.dir) continue;
      passed.add(up(o.id));
      if (explicit.has(up(o.id)) || !cellSchemeId(o.cell)) continue;
      const aspect = readStates(o.cell).aspect || 'stop';
      if (aspect !== 'stop') {
        items.push({ cell: o.cell, change: { aspect: 'stop' } });
        signalsToStop.push(o.id);
      }
    }
  }

  // routes: in use once the entry is passed, released when all their sections are free
  const routesInUse: string[] = [];
  const routesReleased: string[] = [];
  for (const r of objects) {
    if (r.kind.id !== 'route' || explicit.has(up(r.id))) continue;
    const state = readStates(r.cell).state || 'free';
    if (state === 'free') continue;
    const entry = up(readAttr(r.cell, 'rdEntrySignal'));
    const routeSections = splitRefList(readAttr(r.cell, 'rdSections'));
    const allFree = routeSections.length > 0 && routeSections.every((id) => (finalState.get(up(id)) ?? 'free') === 'free');
    const touched = routeSections.some((id) => freed.includes(id) || occupied.includes(id));
    if ((state === 'occupied' || passed.has(entry)) && allFree && touched) {
      items.push({ cell: r.cell, change: { state: 'free', attrs: { rdRouteRestore: null } } });
      routesReleased.push(r.id);
      // the route's points no longer show it (their position stays)
      for (const pe of parsePointsList(readAttr(r.cell, 'rdPoints')).entries) {
        const p = objects.find((o) => o.kind.id === 'points' && up(o.id) === up(pe.id));
        const st = p ? readStates(p.cell).state || 'free' : 'free';
        if (p && st !== 'free' && st !== 'disturbed' && !explicit.has(up(p.id))) items.push({ cell: p.cell, change: { state: null } });
      }
      for (const id of splitRefList(readAttr(r.cell, 'rdOverlap'))) {
        const o = sections.find((s) => up(s.id) === up(id));
        if (o && finalState.get(up(id)) === 'overlap' && !explicit.has(up(id))) {
          items.push({ cell: o.cell, change: { state: 'free' } });
          freed.push(o.id);
        }
      }
    } else if (state === 'reserved' && passed.has(entry)) {
      items.push({ cell: r.cell, change: { state: 'occupied' } });
      routesInUse.push(r.id);
    }
  }

  for (const [id, position] of Object.entries(points)) {
    const p = objects.find((o) => o.kind.id === 'points' && up(o.id) === up(id));
    if (p && (readStates(p.cell).position || 'normal') !== position) items.push({ cell: p.cell, change: { position } });
  }
  return { items, direction: dirAfter === 1 ? 'nominal' : 'reverse', occupied, extent, freed, signalsToStop, routesInUse, routesReleased, points, warnings };
}

/** Compact report of a plan for tool results (empty lists left out). */
export function describeFollow(plan: FollowPlan): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['occupied', 'freed', 'signalsToStop', 'routesInUse', 'routesReleased', 'warnings'] as const) if (plan[key].length > 0) out[key] = plan[key];
  if (Object.keys(plan.points).length > 0) out.points = plan.points;
  return out;
}
