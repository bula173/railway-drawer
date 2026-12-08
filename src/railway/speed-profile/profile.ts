/**
 * @file profile.ts
 * @brief The speed / gradient profile of a route, a chain of consecutive routes or the track
 *        between two signals (lazy chunk: Speed Profile dialog, AI tool): the path over the drawn
 *        topology (the route's stored sections like Railway > Update Route Paths) and on beyond
 *        the EoA through the overlap (interlocking.ts `walkOverlap`) to the SvL, in metres from
 *        the first entry / start signal; the static speed profile from `rdSpeedLimit` / `rdVmax`
 *        (points leg, else section, else track) and the gradient from `rdGradient` (section, else
 *        track; `km:value` steps), both overridden by ETCS packet 27 / 21 of the balise groups
 *        on the path where they apply to the travel direction; markers (signals reading for the
 *        travel, balise groups, points, EoA, SvL) and the km of every position where known.
 */
import type { GraphDataModel } from '@maxgraph/core';
import { splitRefList } from '../catalogue';
import { signalReadsFor, walkOverlap } from '../interlocking';
import { kmAtPoint, kmScaleOf } from '../km';
import { findRoutePaths } from '../routes';
import type { PathStep, RoutePath } from '../routes';
import { buildTopology, forwardIsNominal, locateObject, pointAlong } from '../topology';
import type { Topology } from '../topology';
import { collectObjects, indexObjects } from '../validation';
import type { RailObject } from '../validation';
import { collectGroups } from '../etcs/etcs-compute';
import { numericValue } from '../etcs/etcs-data';
import type { EtcsBlock, EtcsValue } from '../etcs/etcs-data';
import { pieceGradient, pieceSpeed } from '../etcs/etcs-recompute';

const EPS = 0.5;
const upper = (s: string | undefined): string => (s ?? '').trim().toUpperCase();

export type StepSource = 'drawing' | 'etcs' | 'none';

export interface ProfileStep {
  fromM: number;
  toM: number;
  /** km/h (SSP) or ‰ (gradient, + = uphill in the travel direction); null = no data. */
  value: number | null;
  source: StepSource;
  /** Object the value comes from (section / track / points ID, or the balise group of a packet). */
  ref: string;
}

export type MarkerKind = 'signal' | 'baliseGroup' | 'points' | 'eoa' | 'svl';

export interface ProfileMarker {
  m: number;
  kind: MarkerKind;
  id: string;
  label: string;
  km: number | null;
}

export interface KmSpan {
  fromM: number;
  toM: number;
  kmFrom: number;
  kmTo: number;
}

export interface SpeedProfile {
  /** Route IDs, or [] for the track between two signals. */
  routes: string[];
  /** Start (entry) and end (EoA) signal. */
  from: string;
  to: string;
  /** Title: "R1 → R2" or "S1 → S3". */
  title: string;
  /** Path length up to the EoA (m). */
  eoaM: number;
  /** End of the overlap = supervised location (m); = eoaM without overlap. */
  svlM: number;
  overlapM: number;
  overlapSections: string[];
  /** The signal before the EoA signal (entry of the last route) and its position. */
  prevSignal: { id: string; m: number } | null;
  ssp: ProfileStep[];
  gradient: ProfileStep[];
  markers: ProfileMarker[];
  km: KmSpan[];
  approximate: boolean;
  warnings: string[];
}

export interface ProfileSelection {
  routes?: string[];
  /** Two signals (when no routes are given): the track between them. */
  from?: string;
  to?: string;
}

interface Run {
  fromM: number;
  toM: number;
  step: PathStep;
}

function pathOfRoute(topo: Topology, signals: Map<string, RailObject> | undefined, r: RailObject): { path?: RoutePath; entry?: RailObject; exit?: RailObject; error?: string; warning?: string } {
  const entryId = (r.values.entrySignal ?? '').trim();
  const exitId = (r.values.exitSignal ?? '').trim();
  const entry = signals?.get(upper(entryId));
  const exit = signals?.get(upper(exitId));
  if (!entry || !exit) return { error: `Route ${r.id}: ${!entry ? `entry signal "${entryId}"` : `exit signal "${exitId}"`} not found` };
  const found = findRoutePaths(topo, entry, exit, { maxPaths: 16, passShuntingSignals: true });
  if (found.paths.length === 0) return { error: `Route ${r.id}: ${found.problem ?? 'no path in the drawing'}` };
  const sections = splitRefList(r.values.sections).map(upper);
  const exact = found.paths.find((p) => p.sections.map(upper).join(',') === sections.join(','));
  if (exact || sections.length === 0) return { path: exact ?? found.paths[0], entry, exit };
  return { path: found.paths[0], entry, exit, warning: `Route ${r.id}: the stored sections (${sections.join(', ')}) are not a path of the drawing; using ${found.paths[0].sections.join(', ')}` };
}

/** Replaces the values in [from, to) (merging equal neighbours). */
export function overlayStep(steps: ProfileStep[], next: ProfileStep): ProfileStep[] {
  if (next.toM <= next.fromM) return steps;
  const out: ProfileStep[] = [];
  for (const s of steps) {
    if (s.toM <= next.fromM || s.fromM >= next.toM) out.push(s);
    else {
      if (s.fromM < next.fromM) out.push({ ...s, toM: next.fromM });
      if (s.toM > next.toM) out.push({ ...s, fromM: next.toM });
    }
  }
  out.push(next);
  return mergeSteps(out.sort((a, b) => a.fromM - b.fromM));
}

function mergeSteps(steps: ProfileStep[]): ProfileStep[] {
  const out: ProfileStep[] = [];
  for (const s of steps) {
    const last = out[out.length - 1];
    if (last && last.value === s.value && last.source === s.source && last.ref === s.ref && Math.abs(last.toM - s.fromM) < 1e-6) last.toM = s.toM;
    else if (s.toM - s.fromM > 1e-6) out.push({ ...s });
  }
  return out;
}

/** km at m (linear within the known spans; null outside). */
export function kmAt(profile: Pick<SpeedProfile, 'km'>, m: number): number | null {
  const span = profile.km.find((k) => m >= k.fromM - 1e-6 && m <= k.toM + 1e-6);
  if (!span) return null;
  const f = span.toM > span.fromM ? (m - span.fromM) / (span.toM - span.fromM) : 0;
  return span.kmFrom + f * (span.kmTo - span.kmFrom);
}

const iterEntries = (vars: EtcsBlock, key: string): EtcsBlock[] => (Array.isArray(vars[key]) ? (vars[key] as EtcsBlock[]) : []);

/** Profile entries of packet 27 / 21 as (distance increment, value | 'end'). */
function packetSteps(nid: 21 | 27, vars: EtcsBlock): Array<{ d: number; value: number | 'end' }> {
  const out: Array<{ d: number; value: number | 'end' }> = [];
  for (const e of [vars, ...iterEntries(vars, 'steps')]) {
    const d = numericValue((nid === 27 ? e.D_STATIC : e.D_GRADIENT) as EtcsValue);
    const raw = (nid === 27 ? e.V_STATIC : e.G_A) as EtcsValue | undefined;
    if (d === null) break;
    if (raw === 'end') {
      out.push({ d, value: 'end' });
      break;
    }
    const v = numericValue(raw);
    if (v === null) break;
    const value = nid === 21 ? (numericValue(e.Q_GDIR as EtcsValue) === 0 ? -v : v) : v;
    out.push({ d, value });
  }
  return out;
}

/** Builds the profile of the selection. */
export function buildSpeedProfile(model: GraphDataModel, sel: ProfileSelection): { profile: SpeedProfile | null; error?: string } {
  const objects = collectObjects(model);
  const index = indexObjects(objects) as Map<string, Map<string, RailObject>>;
  const topo = buildTopology(objects);
  const signals = index.get('signal');
  const warnings: string[] = [];
  const legs: Array<{ id: string; entry: RailObject; exit: RailObject; path: RoutePath; overlap: string[] }> = [];
  const routeIds = (sel.routes ?? []).map((r) => r.trim()).filter(Boolean);

  if (routeIds.length > 0) {
    for (const id of routeIds) {
      const r = index.get('route')?.get(upper(id));
      if (!r) return { profile: null, error: `Route "${id}" not found` };
      const res = pathOfRoute(topo, signals, r);
      if (!res.path) return { profile: null, error: res.error };
      if (res.warning) warnings.push(res.warning);
      const prev = legs[legs.length - 1];
      if (prev && prev.exit !== res.entry) return { profile: null, error: `Route ${r.id} does not start at ${prev.exit.id} (the exit signal of ${prev.id}): routes must be consecutive` };
      legs.push({ id: r.id, entry: res.entry!, exit: res.exit!, path: res.path, overlap: splitRefList(r.values.overlap) });
    }
  } else {
    const a = signals?.get(upper(sel.from));
    const b = signals?.get(upper(sel.to));
    if (!sel.from || !sel.to) return { profile: null, error: 'Choose a route (or a start and an end signal)' };
    if (!a || !b) return { profile: null, error: `Signal "${!a ? sel.from : sel.to}" not found` };
    // the two signals in either order (a selection has none)
    let found = findRoutePaths(topo, a, b, { maxPaths: 4 });
    let [entry, exit] = [a, b];
    if (found.paths.length === 0) {
      const back = findRoutePaths(topo, b, a, { maxPaths: 4 });
      if (back.paths.length > 0) [found, entry, exit] = [back, b, a];
    }
    if (found.paths.length === 0) return { profile: null, error: `No path from ${a.id} to ${b.id}: ${found.problem ?? 'not connected in the signal direction'}` };
    legs.push({ id: `${entry.id}→${exit.id}`, entry, exit, path: found.paths[0], overlap: [] });
  }

  // ---- the path (entry -> EoA) and the overlap (EoA -> SvL)
  const runs: Run[] = [];
  let m = 0;
  let approximate = false;
  const pushStep = (step: PathStep): void => {
    const units = Math.abs(step.to - step.from);
    if (units < EPS) return;
    const piece = topo.pieces[step.piece];
    if (piece.metresPerUnit === null) approximate = true;
    const metres = units * (piece.metresPerUnit ?? 1);
    runs.push({ fromM: m, toM: m + metres, step });
    m += metres;
  };
  let prevSignal: SpeedProfile['prevSignal'] = null;
  for (const leg of legs) {
    prevSignal = { id: leg.entry.id, m };
    for (const s of leg.path.steps) pushStep(s);
  }
  const eoaM = m;
  if (eoaM <= 0) return { profile: null, error: 'The path has no length in the drawing' };
  const last = legs[legs.length - 1];
  const lastStep = last.path.steps[last.path.steps.length - 1];
  const ov = walkOverlap(topo, lastStep, last.overlap);
  let overlapSections: string[] = [];
  if (ov.reached) {
    overlapSections = ov.sections;
    for (const s of ov.steps) pushStep(s);
  }
  const svlM = m;

  // ---- km
  const km: KmSpan[] = [];
  for (const r of runs) {
    const p = topo.pieces[r.step.piece];
    const section = p.sectionId ? index.get('trackSection')?.get(upper(p.sectionId)) : undefined;
    const track = p.trackId ? index.get('track')?.get(upper(p.trackId)) : undefined;
    const scale = (section && kmScaleOf(section)) || (track && kmScaleOf(track)) || null;
    if (!scale) continue;
    const a = kmAtPoint(scale, pointAlong(p.line, r.step.from));
    const b = kmAtPoint(scale, pointAlong(p.line, r.step.to));
    if (a !== null && b !== null) km.push({ fromM: r.fromM, toM: r.toM, kmFrom: a, kmTo: b });
  }

  // ---- static speed profile and gradient from the drawing
  const env = { objects, topo };
  let ssp: ProfileStep[] = [];
  let gradient: ProfileStep[] = [];
  for (const r of runs) {
    const p = topo.pieces[r.step.piece];
    const v = pieceSpeed(env, r.step.piece);
    const ref = p.pointsId && v !== null && pieceSpeedOfPoints(env, r.step.piece) ? p.pointsId : p.sectionId || p.trackId || p.pointsId;
    ssp.push({ fromM: r.fromM, toM: r.toM, value: v, source: v === null ? 'none' : 'drawing', ref: v === null ? '' : ref });
    const sign = forwardIsNominal(p, (r.step.from + r.step.to) / 2) === r.step.forward ? 1 : -1;
    const scale = (r.toM - r.fromM) / Math.abs(r.step.to - r.step.from);
    const g = pieceGradient(env, r.step);
    g.forEach((x, i) => {
      const fromM = r.fromM + x.at * scale;
      const toM = i + 1 < g.length ? r.fromM + g[i + 1].at * scale : r.toM;
      gradient.push({ fromM, toM, value: x.value === null ? null : x.value * sign, source: x.value === null ? 'none' : 'drawing', ref: x.value === null ? '' : p.sectionId || p.trackId });
    });
  }
  ssp = mergeSteps(ssp);
  gradient = mergeSteps(gradient);

  // ---- markers
  const markers: ProfileMarker[] = [];
  const seen = new Set<string>();
  const runAt = (piece: number, along: number): { r: Run; m: number } | null => {
    for (const r of runs) {
      if (r.step.piece !== piece) continue;
      const lo = Math.min(r.step.from, r.step.to) - EPS;
      const hi = Math.max(r.step.from, r.step.to) + EPS;
      if (along < lo || along > hi) continue;
      const f = Math.abs(along - r.step.from) / (Math.abs(r.step.to - r.step.from) || 1);
      return { r, m: r.fromM + Math.min(1, f) * (r.toM - r.fromM) };
    }
    return null;
  };
  for (const o of objects) {
    if (o.kind.id !== 'signal') continue;
    const loc = locateObject(topo, o);
    const hit = loc ? runAt(loc.piece, loc.along) : null;
    if (!loc || !hit || !signalReadsFor(topo, o, loc, hit.r.step.forward)) continue;
    seen.add(o.cellId);
    const type = (o.values.signalType ?? '').trim();
    markers.push({ m: hit.m, kind: 'signal', id: o.id, label: `${o.id || '?'}${type && type !== 'main' ? ` (${type})` : ''}`, km: null });
  }
  const groups = collectGroups(objects, topo);
  const groupHits: Array<{ m: number; along: boolean; g: (typeof groups)[number] }> = [];
  for (const g of groups) {
    const loc = g.loc;
    const hit = loc ? runAt(loc.piece, loc.along) : null;
    if (!loc || !hit) continue;
    markers.push({ m: hit.m, kind: 'baliseGroup', id: g.o.id, label: g.o.id || 'BG', km: null });
    const travelNominal = forwardIsNominal(topo.pieces[loc.piece], loc.along) === hit.r.step.forward;
    if (g.orientation !== null && g.data) groupHits.push({ m: hit.m, along: (g.orientation === 'nominal') === travelNominal, g });
  }
  for (let i = 0; i + 1 < runs.length; i++) {
    const p = topo.pieces[runs[i].step.piece];
    const node = topo.nodes[runs[i].step.forward ? p.b : p.a];
    if (node?.points && !seen.has(`pts:${node.points.pointsId}`)) {
      seen.add(`pts:${node.points.pointsId}`);
      markers.push({ m: runs[i].toM, kind: 'points', id: node.points.pointsId, label: node.points.pointsId || 'points', km: null });
    }
  }
  markers.push({ m: eoaM, kind: 'eoa', id: last.exit.id, label: `EoA ${last.exit.id}`, km: null });
  markers.push({
    m: svlM,
    kind: 'svl',
    id: overlapSections.join(', '),
    label: svlM > eoaM + 1e-6 ? `SvL (end of overlap ${overlapSections.join(', ')})` : 'SvL = EoA (no overlap)',
    km: null,
  });
  for (const mk of markers) mk.km = kmAt({ km }, mk.m);
  markers.sort((a, b) => a.m - b.m);

  // ---- ETCS packets 27 / 21 of the groups on the path (where they apply to the travel)
  groupHits.sort((a, b) => a.m - b.m);
  for (const h of groupHits) {
    for (const packet of h.g.data!.packets) {
      if (packet.nid !== 27 && packet.nid !== 21) continue;
      const qDir = numericValue(packet.vars.Q_DIR as EtcsValue) ?? 1;
      if (!(qDir === 2 || (qDir === 1) === h.along)) continue;
      let at = h.m;
      const steps = packetSteps(packet.nid, packet.vars);
      for (let i = 0; i < steps.length; i++) {
        at += steps[i].d;
        const value = steps[i].value;
        if (value === 'end') break;
        const endAt = i + 1 < steps.length ? at + steps[i + 1].d : svlM;
        const next: ProfileStep = { fromM: Math.max(0, at), toM: Math.min(svlM, endAt), value, source: 'etcs', ref: `${h.g.o.id || 'BG'} p${packet.nid}` };
        if (packet.nid === 27) ssp = overlayStep(ssp, next);
        else gradient = overlayStep(gradient, next);
      }
    }
  }

  // ---- data warnings
  const missing = (steps: ProfileStep[]): number => steps.filter((s) => s.value === null).reduce((sum, s) => sum + s.toM - s.fromM, 0);
  const noSpeed = missing(ssp);
  const noGradient = missing(gradient);
  if (approximate) warnings.unshift('Some tracks have no length or km: drawing units are used as metres there (approximate).');
  if (noSpeed > 0) warnings.push(`No speed limit (rdSpeedLimit) on ${Math.round(noSpeed)} m of the path: the train's max speed is used there (approximate).`);
  if (noGradient > 0) warnings.push(`No gradient (rdGradient) on ${Math.round(noGradient)} m of the path: level track assumed there (approximate).`);
  if (!ov.reached) warnings.push(`No overlap beyond ${last.exit.id}: the SvL is the EoA.`);

  const routes = routeIds.length > 0 ? legs.map((l) => l.id) : [];
  return {
    profile: {
      routes,
      from: legs[0].entry.id,
      to: last.exit.id,
      title: routes.length > 0 ? routes.join(' → ') : `${legs[0].entry.id} → ${last.exit.id}`,
      eoaM,
      svlM,
      overlapM: svlM - eoaM,
      overlapSections,
      prevSignal,
      ssp,
      gradient,
      markers,
      km,
      approximate,
      warnings,
    },
  };
}

/** The points leg has its own speed limit (the SSP names the points then). */
function pieceSpeedOfPoints(env: { objects: RailObject[]; topo: Topology }, piece: number): boolean {
  const p = env.topo.pieces[piece];
  if (!p.pointsId) return false;
  const points = env.objects.find((o) => o.kind.id === 'points' && upper(o.id) === upper(p.pointsId));
  return !!points && pieceSpeed({ objects: [points], topo: env.topo }, piece) !== null;
}
