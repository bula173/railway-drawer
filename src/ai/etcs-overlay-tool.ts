/**
 * @file etcs-overlay-tool.ts
 * @brief AI tool `show_etcs_state`: what the ETCS on-board "knows" at one moment, drawn as an
 *        overlay strip under the layout (own layer `rd-etcs-overlay`, so scenario steps capture it
 *        and the railway checks ignore it), x-aligned with the km of the train's track:
 *        - train position confidence: the estimated front with its confidence interval (min / max
 *          safe front end) = balise location accuracy + odometry error growing with the distance
 *          travelled since the last relevant balise group (LRBG; reset at each group passed; after a
 *          change of orientation the group ahead of the new front: src/railway/lrbg.ts);
 *        - movement authority: an arrow from the train front to the EoA, the EoA and SvL markers
 *          (src/railway/speed-profile: the routes of the MA);
 *        - a DMI-like box: train, mode, level, speed / permitted speed, an optional message;
 *        - optionally a speed-distance chart (MRSP, permitted, SBI, EBI, EBD of the simplified
 *          braking model) for the MA, aligned with the layout.
 *        Calling it again replaces the overlay; clear=true removes it. ONE undo step.
 */
import { Cell, Geometry, Point } from '@maxgraph/core';
import type { Graph, GraphDataModel } from '@maxgraph/core';
import { parseNumber } from '../railway/catalogue';
import { kmScaleOf, formatChainage } from '../railway/km';
import type { KmScale } from '../railway/km';
import type { Pt } from '../railway/geometry';
import { absoluteBounds } from '../railway/geometry';
import { analyseSpeedProfile } from '../railway/speed-profile/analysis';
import { normalizeTrainParams, readTrainParams } from '../railway/speed-profile/braking';
import { buildSpeedProfile } from '../railway/speed-profile/profile';
import { readAttr } from '../railway/object-data';
import { pickLrbg, turnPosition } from '../railway/lrbg';
import { collectObjects } from '../railway/validation';
import type { RailObject } from '../railway/validation';
import { parseStyleString } from '../services/drawio-xml';
import { applyStyleToCells } from '../services/style-edit';
import { bordersOnTrack, trackLevelAt } from '../railway/borders';
import type { BorderInfo } from '../railway/borders';
import { readRuleSettings } from '../railway/rule-settings';
import { MIN_LABEL_GAP, displayedLabel, lineHitsRect, vertexLabelBox, overlapArea, shrink, styleOf, textBoxInside } from '../railway/layout-lint';
import type { Rect } from '../railway/layout-lint';
import { numericValue, readEtcsData } from '../railway/etcs/etcs-data';
import type { ProfileStep } from '../railway/speed-profile/profile';
import { findJunction, rearJunction } from '../railway/train-follow';
import { RADIO_STYLE_KEY } from './cell-tools';
import { fail, findObject, ok, validIdsText } from './tool-kit';
import type { Executor, Input, ToolOutcome } from './tool-kit';

export const ETCS_OVERLAY_LAYER_ID = 'rd-etcs-overlay';

/** ETCS operating modes (SUBSET-026 §4.4) and levels. */
export const ETCS_MODES = ['FS', 'LS', 'OS', 'SR', 'SH', 'UN', 'PS', 'SL', 'SB', 'TR', 'PT', 'SF', 'IS', 'NP', 'NL', 'SN', 'RV', 'AD', 'SM'] as const;
export const ETCS_LEVELS = ['0', '1', '2', '3', 'NTC'] as const;

const MODE_NAMES: Record<string, string> = {
  FS: 'Full Supervision',
  LS: 'Limited Supervision',
  OS: 'On Sight',
  SR: 'Staff Responsible',
  SH: 'Shunting',
  UN: 'Unfitted',
  PS: 'Passive Shunting',
  SL: 'Sleeping',
  SB: 'Stand By',
  TR: 'Trip',
  PT: 'Post Trip',
  SF: 'System Failure',
  IS: 'Isolation',
  NP: 'No Power',
  NL: 'Non Leading',
  SN: 'National System',
  RV: 'Reversing',
  AD: 'Automatic Driving',
  SM: 'Supervised Manoeuvre',
};

/** Overlap (m) behind the EoA when neither overlapM nor the rule settings give one. */
export const DEFAULT_OVERLAP_M = 50;

const PROFILE_COLORS: Record<string, string> = { OS: '#ef6c00', SH: '#6a1b9a', LS: '#00838f', RV: '#5d4037' };

/** Ceiling speeds (km/h) of the modes without a target speed: SUBSET-026 §3.18 defaults of the national values. */
export const DEFAULT_MODE_CEILINGS: Readonly<Record<string, number>> = { SH: 30, SR: 40, OS: 30, LS: 100, RV: 30 };
/** National value (packet 3) that sets each mode's ceiling. */
const NATIONAL_CEILING: Readonly<Record<string, string>> = { SH: 'V_NVSHUNT', SR: 'V_NVSTFF', OS: 'V_NVONSIGHT', LS: 'V_NVLIMSUPERV' };

/** The first value of `name` in a packet `nid` of the balise groups (track first), else null. */
function packetValue(groups: readonly RailObject[], nid: number, name: string): number | null {
  for (const g of groups) {
    const data = readEtcsData(g.cell).data;
    for (const p of data?.packets ?? []) {
      if (p.nid !== nid) continue;
      const v = numericValue(p.vars[name] as string | number | undefined);
      if (v !== null) return v;
    }
  }
  return null;
}

/**
 * Ceiling speed of a mode: the national value (V_NVSHUNT, V_NVSTFF, V_NVONSIGHT, V_NVLIMSUPERV:
 * `national`, else the SUBSET-026 defaults), V_REVERSE of packet 139 for RV; null for the supervised
 * modes (FS: the MRSP alone).
 */
export function modeCeiling(groups: readonly RailObject[], mode: string, national: Readonly<Record<string, unknown>> = {}): number | null {
  if (mode === 'RV') return packetValue(groups, 139, 'V_REVERSE') ?? DEFAULT_MODE_CEILINGS.RV;
  const nv = NATIONAL_CEILING[mode];
  if (!nv) return null;
  const given = national[nv];
  return typeof given === 'number' ? given : (DEFAULT_MODE_CEILINGS[mode] ?? null);
}

/** The speed steps with every value inside [fromM, toM] limited to `cap` (km/h). */
export function capSteps(steps: readonly ProfileStep[], fromM: number, toM: number, cap: number): ProfileStep[] {
  const out: ProfileStep[] = [];
  for (const st of steps) {
    const cuts = [st.fromM, ...[fromM, toM].filter((m) => m > st.fromM + 1e-6 && m < st.toM - 1e-6), st.toM].sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1];
      const b = cuts[i];
      const inside = a >= fromM - 1e-6 && b <= toM + 1e-6;
      const value = inside && (st.value === null || st.value > cap) ? cap : st.value;
      out.push({ ...st, fromM: a, toM: b, value, ...(inside && value === cap && st.value !== cap ? { ref: 'mode ceiling' } : {}) });
    }
  }
  return out;
}

/** One cell of the overlay with what the label de-collision needs to know. */
interface OverlayItem {
  cell: Cell;
  kind: 'text' | 'shape' | 'line';
  /** What the cell shows (its id: `rd-etcs-overlay-<role>`): the same thing keeps its id from step to step. */
  role: string;
  pts?: Pt[];
  /** Texts: lower = placed first (kept where it is when free). */
  prio?: number;
  /** Texts: only moved up / down (the MA text stays between the front and the SvL). */
  vOnly?: boolean;
  /** Not moved when the whole strip moves (the guide from the train down to the strip). */
  pinned?: boolean;
}

function boxOfText(item: OverlayItem): Rect {
  const g = item.cell.getGeometry()!;
  return textBoxInside({ x: g.x, y: g.y, w: g.width, h: g.height }, styleOf(item.cell), String(item.cell.getValue() ?? ''));
}

/**
 * Moves overlay texts that collide (with a text placed before, a line through them, a shape they
 * partly cover) to the nearest free place: beside, then staggered rows above / below. The strip
 * texts then pass check_layout (label-overlap / label-crossed) without the client moving anything.
 * Returns how many texts moved.
 */
export function declutterOverlay(items: OverlayItem[]): number {
  const lines = items.filter((i) => i.kind === 'line' && i.pts && styleOf(i.cell).dashPattern !== '1 3');
  const shapes = items.filter((i) => i.kind === 'shape').map((i) => {
    const g = i.cell.getGeometry()!;
    return { x: g.x, y: g.y, w: g.width, h: g.height };
  });
  const texts = items.filter((i) => i.kind === 'text').sort((a, b) => (a.prio ?? 5) - (b.prio ?? 5));
  const placed: Rect[] = [];
  const free = (box: Rect): boolean =>
    box.x >= 0 &&
    // never touching another text or a box either (check_layout's min gap MIN_LABEL_GAP)
    !placed.some((p) => overlapArea(shrink(box, -(MIN_LABEL_GAP / 2 + 1)), shrink(p, -(MIN_LABEL_GAP / 2 + 1))) > 0) &&
    !lines.some((l) => lineHitsRect(l.pts!, shrink(box, 0.5))) &&
    // inside a shape counts too: a moved label must not hide in the DMI box or the chart
    !shapes.some((sh) => overlapArea(shrink(box, -(MIN_LABEL_GAP + 2)), sh) > 0);
  let moved = 0;
  for (const t of texts) {
    const box = boxOfText(t);
    if (free(box)) {
      placed.push(box);
      continue;
    }
    const dxs = t.vOnly ? [0] : [0, -(box.w + 10), box.w + 10, -box.w / 2 - 6, box.w / 2 + 6];
    const cands: Array<{ dx: number; dy: number; cost: number }> = [];
    for (let k = -12; k <= 6; k++) for (const dx of dxs) if (k !== 0 || dx !== 0) cands.push({ dx, dy: k * 13, cost: Math.abs(dx) + 2.2 * Math.abs(k * 13) + (k > 0 ? 6 : 0) });
    cands.sort((a, b) => a.cost - b.cost);
    const hit = cands.find((c) => free({ ...box, x: box.x + c.dx, y: box.y + c.dy }));
    if (!hit) {
      placed.push(box);
      continue;
    }
    const g = t.cell.getGeometry()!.clone();
    g.x += hit.dx;
    g.y += hit.dy;
    t.cell.setGeometry(g);
    placed.push({ ...box, x: box.x + hit.dx, y: box.y + hit.dy });
    moved++;
  }
  return moved;
}

/** Moves every overlay cell (except pinned ones) by dy. */
function shiftOverlay(items: OverlayItem[], dy: number): void {
  for (const it of items) {
    if (it.pinned) continue;
    const g = it.cell.getGeometry()!.clone();
    if (it.kind === 'line') {
      const src = g.getTerminalPoint(true);
      const dst = g.getTerminalPoint(false);
      if (src) g.setTerminalPoint(new Point(src.x, src.y + dy), true);
      if (dst) g.setTerminalPoint(new Point(dst.x, dst.y + dy), false);
      g.points = (g.points ?? []).map((p) => new Point(p.x, p.y + dy));
      it.pts = it.pts?.map((p) => ({ x: p.x, y: p.y + dy }));
    } else g.y += dy;
    it.cell.setGeometry(g);
  }
}
const MARKER_COLORS: Record<string, string> = { trip: '#d50000', override: '#8e24aa', stop: '#b71c1c', info: '#607d8b' };

/** The overlap of the SvL: overlapM, else the rule settings' minimum overlap, else DEFAULT_OVERLAP_M. */
export function overlapMetres(model: GraphDataModel, input: unknown): number {
  if (typeof input === 'number' && input >= 0) return input;
  const min = Number(readRuleSettings(model)['overlap-length']?.params?.min);
  return Number.isFinite(min) && min > 0 ? min : DEFAULT_OVERLAP_M;
}

/** Round km tick step for a span (at most about 8 ticks). */
export function kmTickStep(spanKm: number, widthPx = Infinity, labelPx = 54): number {
  // at most 8 ticks, and never closer than a tick label is wide (a short MA on a narrow chart)
  for (const step of [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10]) if (Math.abs(spanKm) / step <= 8 && (Math.abs(spanKm) / step) * labelPx <= widthPx) return step;
  return 20;
}

function borderText(b: BorderInfo): string {
  const lv = (x?: string): string => (x ? (x === 'NTC' ? 'NTC' : `L${x}`) : '?');
  switch (b.type) {
    case 'rbc':
      return `${b.fromRbc ?? 'RBC'}|${b.toRbc ?? 'RBC'}`;
    case 'rbcAnnouncement':
      return `ann. ${b.toRbc ?? 'RBC'}`;
    case 'levelAnnouncement':
      return `ann. ${lv(b.toLevel)}`;
    case 'ntc':
      return `${lv(b.fromLevel)}|${b.ntc ?? 'NTC'}`;
    default:
      return `${lv(b.fromLevel)}|${lv(b.toLevel)}`;
  }
}

const C = {
  confidence: '#1e88e5',
  ma: '#2e7d32',
  eoa: '#d50000',
  svl: '#8e24aa',
  text: 'light-dark(#202020, #e6e6e6)',
};

function pointAtKm(scale: KmScale, km: number): Pt {
  const span = scale.kmEnd - scale.kmStart;
  const t = span === 0 ? 0 : Math.max(0, Math.min(1, (km - scale.kmStart) / span));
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

const r1 = (v: number): number => Math.round(v * 10) / 10;
const kmOf = (o: RailObject): number | null => parseNumber(o.values.km || readAttr(o.cell, 'rdKm'), 'km');
const trackOf = (o: RailObject): string => o.values.trackId || readAttr(o.cell, 'rdTrackId');

/** Odometry confidence interval (m): balise location accuracy + a share of the distance since the LRBG. */
export function confidenceInterval(distanceSinceLrbgM: number, accuracyM = 5, odometryPercent = 5): number {
  return Math.max(0, accuracyM) + (Math.max(0, odometryPercent) / 100) * Math.max(0, distanceSinceLrbgM);
}

/** Attribute of the overlay layer: the show_etcs_state input it was drawn from (JSON), so it can be drawn again. */
export const OVERLAY_INPUT_ATTR = 'rdEtcsState';
let xmlDoc: XMLDocument | null = null;

function overlayLayer(model: GraphDataModel, input: Record<string, unknown>): Cell {
  // no namespace: draw.io writes `<object>` in lower case and reads it by node name
  xmlDoc ??= document.implementation.createDocument(null, null, null);
  const value = xmlDoc.createElement('object');
  value.setAttribute('label', 'ETCS overlay');
  value.setAttribute(OVERLAY_INPUT_ATTR, JSON.stringify(input));
  const layer = new Cell(value);
  layer.setId(ETCS_OVERLAY_LAYER_ID);
  model.add(model.getRoot()!, layer);
  return layer;
}

/** The show_etcs_state input the overlay of `model` was drawn from (null: no overlay, or one drawn before it was kept). */
export function readOverlayInput(model: GraphDataModel): Record<string, unknown> | null {
  const layer = model.getCell(ETCS_OVERLAY_LAYER_ID);
  const raw = layer && layer.getParent() === model.getRoot() ? readAttr(layer, OVERLAY_INPUT_ATTR) : '';
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Lowest point of the drawing outside the overlay, its IDs included (where the strip starts). */
function drawingBottom(model: GraphDataModel): number {
  let bottom = 0;
  for (const cell of Object.values(model.cells ?? {})) {
    let layer: Cell | null = cell;
    while (layer && layer.getParent() !== model.getRoot()) layer = layer.getParent();
    if (!layer || layer.getId() === ETCS_OVERLAY_LAYER_ID || layer.getId() === 'rd-routes' || cell === layer) continue;
    const b = absoluteBounds(cell);
    if (b && b.y + b.height > bottom) bottom = b.y + b.height;
    // the IDs written under the symbols (signal / marker board labels) belong to the layout too
    const text = b && cell.isVertex() ? displayedLabel(cell) : '';
    if (b && text && styleOf(cell).noLabel !== '1') {
      const l = vertexLabelBox({ x: b.x, y: b.y, w: b.width, h: b.height }, styleOf(cell), text);
      bottom = Math.max(bottom, l.y + l.h + MIN_LABEL_GAP);
    }
  }
  return bottom;
}

/** Id of the overlay cell that shows `role` (ids never contain characters the draw.io XML would change). */
export function overlayCellId(role: string): string {
  return `${ETCS_OVERLAY_LAYER_ID}-${role.replace(/[^A-Za-z0-9_+.-]/g, '_')}`;
}

/**
 * The samples of curve `id` from `fromM` on (metres from the MA start): the first point is
 * interpolated at `fromM`, so the curve starts exactly at the train front.
 */
export function curveFrom(samples: ReadonlyArray<{ s: number; v: Partial<Record<string, number | null>> }>, id: string, fromM: number): Array<{ s: number; v: number }> {
  const pts = samples.filter((q) => typeof q.v[id] === 'number').map((q) => ({ s: q.s, v: q.v[id] as number }));
  const i = pts.findIndex((q) => q.s >= fromM - 1e-9);
  if (i < 0) return [];
  if (i === 0 || pts[i].s - fromM < 1e-9) return pts.slice(i);
  const a = pts[i - 1];
  const b = pts[i];
  const f = (fromM - a.s) / (b.s - a.s);
  return [{ s: fromM, v: a.v + (b.v - a.v) * f }, ...pts.slice(i)];
}

export const showEtcsState: Executor = (target, input) => drawEtcsOverlay(target.graph, input);

/**
 * show_etcs_state on `graph` (also called by etcs-overlay-follow.ts when a train of the overlay moved).
 * Synchronous inside: the model is changed before the returned promise settles.
 */
export async function drawEtcsOverlay(graph: Graph, input: Input): Promise<Omit<ToolOutcome, 'edits'>> {
  const model = graph.getDataModel();
  if (input.clear === true) {
    const layer = model.getCell(ETCS_OVERLAY_LAYER_ID);
    if (!layer) return ok('No ETCS overlay to clear', { cleared: false });
    model.beginUpdate();
    try {
      model.remove(layer);
    } finally {
      model.endUpdate();
    }
    return ok('ETCS overlay removed', { cleared: true });
  }
  const objects = collectObjects(model);
  const trainId = String(input.train ?? '');
  const train = findObject(objects, trainId, 'train')[0] ?? fail(`train "${trainId}" not found; trains: ${validIdsText(objects, ['train'])} (add one: apply_railway_script patch {"upsert": {"trains": [{"id": "TR1", "track": "T1", "at": 1.2, "direction": "nominal", "etcsLevel": "2"}]}})`);
  const track = findObject(objects, trackOf(train!), 'track')[0] ?? fail(`train ${train!.id} is not on a track (give it track and at)`);
  const scale = kmScaleOf(track!) ?? fail(`track ${track!.id} has no km range`);
  const nominal = (train!.values.direction || readAttr(train!.cell, 'rdDirection') || 'nominal') !== 'reverse';
  const dir = nominal ? 1 : -1;
  const frontKm = typeof input.frontKm === 'number' ? input.frontKm : (kmOf(train!) ?? fail(`train ${train!.id} has no km (at)`));
  const xAt = (km: number): number => pointAtKm(scale!, km).x;
  const trackY = pointAtKm(scale!, frontKm!).y;

  // ---- LRBG and confidence interval
  const allGroups = objects.filter((o) => o.kind.id === 'baliseGroup' && kmOf(o) !== null);
  const groups = allGroups.filter((o) => trackOf(o).toUpperCase() === track!.id.toUpperCase());
  let lrbg: RailObject | null = null;
  // a train that ran over points onto a branch / siding keeps the LRBG read on the track it came from
  let lrbgVia: string | null = null;
  // after a change of orientation: the group ahead of the new front until it passes one (railway/lrbg.ts)
  let lrbgAhead = false;
  const turnS = turnPosition(train!.cell, track!.id, frontKm!, dir);
  const behindOn = (list: RailObject[], km: number): RailObject | null => pickLrbg(list.map((g) => ({ item: g, s: (kmOf(g)! - km) * dir })), null)?.item ?? null;
  if (typeof input.lastBalise === 'string' && input.lastBalise) {
    lrbg = findObject(objects, input.lastBalise, 'baliseGroup')[0] ?? fail(`balise group "${input.lastBalise}" not found; balise groups: ${validIdsText(objects, ['baliseGroup'])}`);
  } else {
    const pick = pickLrbg(groups.map((g) => ({ item: g, s: (kmOf(g)! - frontKm!) * dir })), turnS);
    lrbg = pick?.item ?? null;
    lrbgAhead = pick?.ahead ?? false;
    // the rear track only for a train that did not change orientation on this track
    const rear = lrbg || turnS !== null ? null : rearJunction(objects, track!, dir);
    if (rear) {
      lrbg = behindOn(allGroups.filter((g) => trackOf(g).toUpperCase() === rear.track.id.toUpperCase()), rear.kmOther);
      if (lrbg) lrbgVia = rear.track.id;
    }
  }
  const accuracy = typeof input.locAccuracyM === 'number' ? input.locAccuracyM : 5;
  const odometry = typeof input.odometryPercent === 'number' ? input.odometryPercent : 5;
  // distance since the LRBG along the path: over the joining points when it lies on another track
  const sinceKm = (): number | null => {
    if (!lrbg || kmOf(lrbg) === null) return null;
    const own = trackOf(lrbg).toUpperCase() === track!.id.toUpperCase();
    if (own) return Math.abs(frontKm! - kmOf(lrbg)!);
    const other = findObject(objects, trackOf(lrbg), 'track')[0];
    const j = other ? findJunction(objects, other, track!) : null;
    if (!j) return Math.abs(frontKm! - kmOf(lrbg)!);
    lrbgVia ??= other!.id;
    return Math.abs(kmOf(lrbg)! - j.kmA) + Math.abs(frontKm! - j.kmB);
  };
  const sk = sinceKm();
  const since = sk !== null ? sk * 1000 : null;
  const showConfidence = input.confidence !== false && since !== null;
  const err = since !== null ? confidenceInterval(since, accuracy, odometry) : null;

  // ---- mode profile (P80 OS / SH / LS, P138 / P139 reversing area) and the mode ceilings
  const mode = typeof input.mode === 'string' ? input.mode : '';
  const profileIn = input.modeProfile && typeof input.modeProfile === 'object' ? (input.modeProfile as Record<string, unknown>) : null;
  const pmode = profileIn ? String(profileIn.mode ?? 'OS') : '';
  // RV: the reversing area of packet 138 (from the group that gives it) and packet 139 when not given
  const rvGroup = pmode === 'RV' ? (groups.find((g) => readEtcsData(g.cell).data?.packets.some((p) => p.nid === 138)) ?? null) : null;
  const rvStart = rvGroup ? packetValue([rvGroup], 138, 'D_STARTREVERSE') : null;
  const profileStartSig = profileIn && typeof profileIn.from === 'string' ? findObject(objects, profileIn.from, 'signal')[0] : undefined;
  let profileStartKm: number | null =
    profileIn && typeof profileIn.startKm === 'number' ? profileIn.startKm : profileStartSig ? kmOf(profileStartSig) : rvGroup && rvStart !== null ? kmOf(rvGroup)! + (dir * rvStart) / 1000 : null;
  const profileLengthM = profileIn && typeof profileIn.lengthM === 'number' ? profileIn.lengthM : ((rvGroup ? packetValue([rvGroup], 138, 'L_REVERSEAREA') : null) ?? 300);
  const national = input.nationalValues && typeof input.nationalValues === 'object' ? (input.nationalValues as Record<string, unknown>) : {};
  const profileCap = profileIn ? (typeof profileIn.speedKmh === 'number' ? profileIn.speedKmh : modeCeiling(allGroups, pmode, national)) : null;
  // the reversing area is information until RV is selected: V_REVERSE / D_REVERSE supervise RV only
  const profileInfoOnly = pmode === 'RV' && mode !== 'RV';
  const profileLimit = profileInfoOnly ? null : profileCap;
  // the train's own mode (SR / SH / RV / OS / LS) limits the whole chart
  const ownCap = mode ? modeCeiling(allGroups, mode, national) : null;

  // ---- movement authority (SvL = EoA + overlap)
  const routes = Array.isArray(input.routes) ? (input.routes as string[]) : [];
  const overlapM = overlapMetres(model, input.overlapM);
  let ma: { eoaKm: number; svlKm: number; eoaId: string; analysis: ReturnType<typeof analyseSpeedProfile> | null; entryKm: number } | null = null;
  const warnings: string[] = [];
  const signalsAhead = (): RailObject[] =>
    objects
      .filter((o) => o.kind.id === 'signal' && trackOf(o).toUpperCase() === track!.id.toUpperCase() && kmOf(o) !== null)
      .filter((o) => ((o.values.direction || readAttr(o.cell, 'rdDirection') || 'nominal') !== 'reverse' ? 1 : -1) === dir)
      .sort((x, y) => (kmOf(x)! - kmOf(y)!) * dir);
  const eoaInput = typeof input.eoa === 'string' ? input.eoa.trim() : '';
  if (routes.length > 0 || eoaInput) {
    const ahead = signalsAhead();
    // eoa "next": the next signal / marker board ahead of the front, facing the train (no route needed)
    const eoaSignal =
      eoaInput.toLowerCase() === 'next'
        ? (ahead.find((o) => (kmOf(o)! - frontKm!) * dir > 1e-6) ?? fail(`no signal ahead of ${train!.id} on ${track!.id} facing it`))
        : eoaInput
          ? (findObject(objects, eoaInput, 'signal')[0] ?? fail(`EoA signal "${eoaInput}" not found; signals: ${validIdsText(objects, ['signal'])}`))
          : null;
    const from = typeof input.from === 'string' && input.from ? input.from : eoaSignal ? [...ahead].reverse().find((o) => (kmOf(o)! - frontKm!) * dir <= 1e-6)?.id : undefined;
    const built = routes.length > 0 ? buildSpeedProfile(model, { routes }) : from ? buildSpeedProfile(model, { from, to: eoaSignal!.id }) : { profile: null, error: 'no signal in rear of the front' };
    if (built.profile) {
      const stored = readTrainParams(model);
      const params = stored ?? normalizeTrainParams({ preset: 'etcs' });
      const entry = findObject(objects, built.profile.from, 'signal')[0];
      const entryKm = entry ? kmOf(entry) : null;
      if (entryKm === null) fail(`the MA start signal ${built.profile.from} has no km`);
      // the MRSP under the mode ceilings: the train's own mode everywhere, a mode profile over its length
      let ssp = built.profile.ssp;
      if (ownCap !== null) ssp = capSteps(ssp, -1e9, 1e9, ownCap);
      if (profileLimit !== null && profileStartKm !== null) {
        const a = (profileStartKm - entryKm!) * dir * 1000;
        ssp = capSteps(ssp, a, a + profileLengthM, profileLimit);
      }
      const analysis = analyseSpeedProfile({ ...built.profile, ssp, svlM: built.profile.eoaM + overlapM }, params);
      const p = analysis.profile;
      if (entry && trackOf(entry).toUpperCase() !== track!.id.toUpperCase()) warnings.push(`the MA starts on another track than the train (${trackOf(entry)}): x positions are approximate`);
      const kmAtM = (m: number): number => entryKm! + (dir * m) / 1000;
      ma = { eoaKm: kmAtM(p.eoaM), svlKm: kmAtM(p.svlM), eoaId: p.to, analysis, entryKm: entryKm! };
    } else if (eoaSignal && kmOf(eoaSignal) !== null && trackOf(eoaSignal).toUpperCase() === track!.id.toUpperCase()) {
      // no path for a speed profile: the MA arrow and the EoA / SvL markers without the chart
      const eoaKm = kmOf(eoaSignal)!;
      ma = { eoaKm, svlKm: eoaKm + (dir * overlapM) / 1000, eoaId: eoaSignal.id, analysis: null, entryKm: frontKm! };
      warnings.push(`no speed profile to ${eoaSignal.id} (${built.error ?? 'no path'}): MA drawn without the chart`);
    } else {
      fail(`no movement authority: ${built.error ?? 'no path'}; routes: ${validIdsText(objects, ['route'])}; signals: ${validIdsText(objects, ['signal'])} (or eoa: "next")`);
    }
  }

  if (profileIn && profileStartKm === null) profileStartKm = ma ? ma.eoaKm : fail('modeProfile needs startKm or from (or an MA: it then starts at the EoA)');

  // ---- permitted speed at the front (the MA curve, else the mode ceilings) and overspeed
  const frontM = ma?.analysis ? (frontKm! - ma.entryKm) * dir * 1000 : null;
  const inProfile = profileStartKm !== null && ((frontKm! - profileStartKm) * dir * 1000 >= -1e-6) && ((frontKm! - profileStartKm) * dir * 1000 <= profileLengthM + 1e-6);
  let permitted: number | null = null;
  if (ma?.analysis && frontM !== null) {
    const samples = ma.analysis.braking.samples.filter((q) => typeof q.v.permitted === 'number');
    const at = samples.filter((q) => q.s <= frontM + 1e-6).pop() ?? samples[0];
    permitted = at ? at.v.permitted! : ma.analysis.braking.keyPoints.lineSpeedKmh;
  }
  for (const cap of [ownCap, inProfile ? profileLimit : null]) if (cap !== null) permitted = permitted === null ? cap : Math.min(permitted, cap);
  if (typeof input.permittedKmh === 'number') permitted = input.permittedKmh;
  const overspeed = typeof input.speedKmh === 'number' && permitted !== null && input.speedKmh > permitted + 0.5;
  if (overspeed) warnings.push(`overspeed: V ${Math.round(input.speedKmh as number)} km/h is above the permitted ${Math.round(permitted!)} km/h at the front${ownCap !== null || (inProfile && profileLimit !== null) ? ` (${inProfile && profileLimit !== null ? `${pmode} profile` : mode} ceiling)` : ''}: lower speedKmh, or show the intervention (SBI / EBI)`);

  // ---- borders and the visible km range
  const borders = bordersOnTrack(objects, track!.id);
  const kmLo = Math.min(scale!.kmStart, scale!.kmEnd);
  const kmHi = Math.max(scale!.kmStart, scale!.kmEnd);
  const inRange = (km: number): boolean => km >= kmLo - 1e-9 && km <= kmHi + 1e-9;

  // ---- level transition with its acknowledgement window (L_ACKLEVELTR of packet 41, else the announcement border)
  let levelTr: { km: number; ackFromKm: number | null; to: string; id: string } | null = null;
  const ltIn = input.levelTransition;
  if (ltIn !== undefined && ltIn !== false) {
    const lt = ltIn && typeof ltIn === 'object' ? (ltIn as Record<string, unknown>) : {};
    const levelBorders = borders.filter((bd) => (bd.type === 'level' || bd.type === 'ntc') && bd.direction === (nominal ? 'nominal' : 'reverse'));
    const bd =
      typeof lt.border === 'string'
        ? (borders.find((b) => b.id.toUpperCase() === String(lt.border).toUpperCase()) ?? fail(`levelTransition: border "${String(lt.border)}" not found on ${track!.id}; borders: ${borders.map((b) => b.id).join(', ') || 'none'}`))
        : typeof lt.km === 'number'
          ? null
          : (levelBorders.find((b) => (b.km - frontKm!) * dir > 1e-6) ?? levelBorders[levelBorders.length - 1] ?? fail(`levelTransition: no level border on ${track!.id} (give km or border)`));
    const km = typeof lt.km === 'number' ? lt.km : bd!.km;
    const ackM = typeof lt.ackM === 'number' ? lt.ackM : packetValue(groups, 41, 'L_ACKLEVELTR');
    const ann = borders.filter((b) => b.type === 'levelAnnouncement' && (km - b.km) * dir > 0).sort((a, b) => (b.km - a.km) * dir)[0];
    const ackFromKm = ackM !== null && ackM > 0 ? km - (dir * ackM) / 1000 : ann ? ann.km : null;
    const to = typeof lt.to === 'string' ? lt.to : (bd?.type === 'ntc' ? (bd.ntc ?? 'NTC') : (bd?.toLevel ?? ''));
    levelTr = { km, ackFromKm, to, id: bd?.id ?? '' };
  }

  // ---- drawing
  // border labels need a row above the position row
  const bottom = drawingBottom(model);
  const y0 = Math.max(bottom + 40, trackY + 60) + (borders.some((bd) => inRange(bd.km)) ? 16 : 0);
  const cells: OverlayItem[] = [];
  // texts get a priority for the de-collision (lower = stays where it is first)
  let prio = 5;
  let vOnly = false;
  // what the next cell shows (its id); set before each cell
  let role = 'item';
  const vertex = (label: string, x: number, y: number, w: number, h: number, style: string, isText = false): void => {
    const cell = new Cell(label, new Geometry(x, y, w, h), parseStyleString(style));
    cell.setVertex(true);
    cells.push({ cell, kind: isText ? 'text' : 'shape', role, ...(isText ? { prio, vOnly } : {}) });
  };
  const line = (pts: Pt[], style: string, label = '', pinned = false): void => {
    const geo = new Geometry();
    geo.relative = true;
    geo.setTerminalPoint(new Point(pts[0].x, pts[0].y), true);
    geo.setTerminalPoint(new Point(pts[pts.length - 1].x, pts[pts.length - 1].y), false);
    geo.points = pts.slice(1, -1).map((p) => new Point(p.x, p.y));
    const cell = new Cell(label, geo, parseStyleString(style));
    cell.setEdge(true);
    cells.push({ cell, kind: 'line', role, pts, ...(pinned ? { pinned } : {}) });
  };
  const text = (label: string, x: number, y: number, w: number, align: 'left' | 'center' | 'right' = 'left', color = C.text): void =>
    vertex(label, x, y, w, 12, `text;html=1;fontSize=8;align=${align};verticalAlign=middle;fontColor=${color};labelBackgroundColor=none;`, true);

  const frontX = xAt(frontKm!);
  // one row for the mode profile, one for the level transition window, then the DMI box
  const profileRow = y0 + 44;
  const levelRow = profileRow + (profileIn ? 20 : 0);
  const rows = { position: y0, ma: y0 + 28, profile: profileRow, level: levelRow, dmi: levelTr ? levelRow + 18 : profileIn ? profileRow + 18 : y0 + 50 };
  // position + confidence interval
  // the position text right of the front, else left of it, else a row up: never across the EoA / SvL markers
  const markers = [...(ma ? [xAt(ma.eoaKm), xAt(ma.svlKm)] : []), ...borders.filter((bd) => inRange(bd.km)).map((bd) => xAt(bd.km))];
  // candidates: the full text right / left of the front, then the short text (without the
  // parenthesis), then a row up (border labels sit higher still)
  const positionText = (label: string, left: number, right: number): void => {
    const short = label.replace(/\s*\(.*\)$/, '');
    const tiny = /±\d+ m/.exec(label)?.[0] ?? '';
    for (const t of [...new Set([label, short, tiny])].filter(Boolean)) {
      const w = Math.min(230, t.length * 8 * 0.55 + 4);
      const free = (x: number): boolean => x >= 4 && !markers.some((m) => m > x - 3 && m < x + w + 3);
      if (free(right + 6)) return text(t, right + 6, rows.position - 6, w, 'left', C.confidence);
      if (free(left - 6 - w)) return text(t, left - 6 - w, rows.position - 6, w, 'right', C.confidence);
    }
    text(label, Math.max(4, right + 6), rows.position - 22, Math.min(230, label.length * 8 * 0.55 + 4), 'left', C.confidence);
  };
  prio = 2;
  if (showConfidence && err !== null) {
    const lo = xAt(frontKm! - (dir * err) / 1000);
    const hi = xAt(frontKm! + (dir * err) / 1000);
    const xl = Math.min(lo, hi);
    role = 'confidence';
    vertex('', xl, rows.position - 3, Math.max(2, Math.abs(hi - lo)), 6, `rounded=0;html=1;fillColor=${C.confidence};strokeColor=${C.confidence};opacity=45;`);
    role = 'position-text';
    positionText(`${train!.id} front ${formatChainage(frontKm!)} ±${Math.round(err)} m (LRBG ${lrbg!.id}${lrbgVia ? ` on ${lrbgVia}` : ''}${lrbgAhead ? ' ahead' : ''}, ${Math.round(since!)} m)`, xl, xl + Math.abs(hi - lo));
  } else {
    role = 'position-text';
    positionText(`${train!.id} front ${formatChainage(frontKm!)}${lrbg ? '' : turnS !== null ? ' (position unknown: no balise group ahead after the change of orientation)' : ' (position unknown: no balise group passed)'}`, frontX, frontX);
  }
  role = 'front';
  line([{ x: frontX, y: rows.position - 9 }, { x: frontX, y: rows.position + 9 }], `endArrow=none;html=1;strokeColor=${C.confidence};strokeWidth=2;`);
  role = 'front-guide';
  // dotted guide from the train on the track down to its strip
  line([{ x: frontX, y: trackY + 4 }, { x: frontX, y: rows.position - 10 }], `endArrow=none;html=1;dashed=1;dashPattern=1 3;strokeColor=${C.confidence};strokeWidth=1;`, '', true);
  // MA
  if (ma) {
    const eoaX = xAt(ma.eoaKm);
    const svlX = xAt(ma.svlKm);
    role = 'ma-arrow';
    line([{ x: frontX, y: rows.ma }, { x: eoaX, y: rows.ma }], `endArrow=block;endFill=1;endSize=5;html=1;strokeColor=${C.ma};strokeWidth=2;`);
    // the arrow in the text points the way the MA does (decreasing x: ←)
    const maText = eoaX < frontX ? `EoA ${ma.eoaId} ${formatChainage(ma.eoaKm)} ← MA` : `MA → EoA ${ma.eoaId} ${formatChainage(ma.eoaKm)}`;
    // the text never goes beyond the SvL: inside the arrow when it fits, else ending at the SvL
    // (travel to the right) / starting at it (travel to the left), at worst over the train
    const maTextW = maText.length * 5.5 + 8;
    const lo = Math.min(frontX, eoaX);
    const fits = Math.abs(eoaX - frontX) - 8 >= maTextW;
    const maTextX = fits ? lo + 4 : dir > 0 ? Math.max(4, Math.min(lo + 4, svlX - maTextW)) : Math.max(4, svlX + 2, lo + 4);
    prio = 1;
    vOnly = true;
    role = 'ma-text';
    text(maText, maTextX, rows.ma - 13, maTextW, 'left', C.ma);
    vOnly = false;
    role = 'eoa';
    line([{ x: eoaX, y: rows.position - 10 }, { x: eoaX, y: rows.ma + 8 }], `endArrow=none;html=1;strokeColor=${C.eoa};strokeWidth=3;`);
    role = 'eoa-text';
    text('EoA', eoaX - 30, rows.ma + 8, 28, 'right', C.eoa);
    if (Math.abs(svlX - eoaX) > 1) {
      role = 'svl';
      line([{ x: svlX, y: rows.position - 10 }, { x: svlX, y: rows.ma + 8 }], `endArrow=none;html=1;dashed=1;strokeColor=${C.svl};strokeWidth=2;`);
      role = 'svl-text';
      text('SvL', svlX + 3, rows.ma + 8, 28, 'left', C.svl);
    }
  }
  // level / RBC / NTC borders of the track (Railway Script borders)
  prio = 1;
  const bordersShown: string[] = [];
  for (const bd of borders) {
    if (!inRange(bd.km)) continue;
    const x = xAt(bd.km);
    const announcement = bd.type === 'levelAnnouncement' || bd.type === 'rbcAnnouncement';
    role = `border-${bd.id}`;
    line([{ x, y: rows.position - 26 }, { x, y: rows.ma + 8 }], `endArrow=none;html=1;strokeColor=#546e7a;strokeWidth=1.5;dashed=1;dashPattern=${announcement ? '1 3' : '6 2 1 2'};`);
    role = `border-${bd.id}-text`;
    text(borderText(bd), x - 40, rows.position - 38, 80, 'center', '#546e7a');
    bordersShown.push(`${bd.id} ${borderText(bd)}`);
  }
  // other trains on the track (sleeping / non-leading / joining / the train ahead)
  prio = 3;
  const othersShown: string[] = [];
  for (const raw of Array.isArray(input.trains) ? (input.trains as Array<Record<string, unknown>>) : []) {
    const other = findObject(objects, String(raw.train ?? ''), 'train')[0];
    if (!other) {
      warnings.push(`train "${String(raw.train ?? '')}" not found`);
      continue;
    }
    const okm = typeof raw.frontKm === 'number' ? raw.frontKm : kmOf(other);
    if (okm === null || trackOf(other).toUpperCase() !== track!.id.toUpperCase() || !inRange(okm)) {
      warnings.push(`train ${other.id} is not on ${track!.id}: not shown`);
      continue;
    }
    const ox = xAt(okm);
    role = `train-${other.id}`;
    line([{ x: ox, y: rows.position - 7 }, { x: ox, y: rows.position + 7 }], 'endArrow=none;html=1;strokeColor=#78909c;strokeWidth=2;');
    const omode = typeof raw.mode === 'string' ? raw.mode : '';
    // the id once: a label that starts with it ("TR2 stands in TS2") does not repeat it
    const given = typeof raw.label === 'string' ? raw.label.trim() : '';
    const idRe = new RegExp(`^${other.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[\\s:–-]*`, 'i');
    const rest = given.replace(idRe, '');
    const olabel = `${other.id}${omode ? ` ${omode}` : ''}${rest ? ` – ${rest}` : ''}`;
    role = `train-${other.id}-text`;
    text(olabel, ox + 4, rows.position + 4, Math.min(200, olabel.length * 4.6 + 6), 'left', '#546e7a');
    othersShown.push(olabel);
  }
  // mode profile (P80: OS / SH / LS; RV: the reversing area of P138 / P139) with its acknowledgement window
  prio = 4;
  let profileShown: Record<string, unknown> | null = null;
  if (profileIn && profileStartKm !== null) {
    const startKm = profileStartKm;
    const lengthM = profileLengthM;
    const endKm = startKm + (dir * lengthM) / 1000;
    const color = PROFILE_COLORS[pmode] ?? '#ef6c00';
    const xs = xAt(startKm);
    const xe = xAt(endKm);
    role = 'profile';
    vertex('', Math.min(xs, xe), rows.profile - 3, Math.max(2, Math.abs(xe - xs)), 6, `rounded=0;html=1;fillColor=${color};strokeColor=${color};opacity=60;`);
    // RV: D_REVERSE, the most the train may run in reverse, from the front against the travel direction
    const maxRevM = pmode === 'RV' ? (typeof profileIn.maxDistanceM === 'number' ? profileIn.maxDistanceM : (rvGroup ? packetValue([rvGroup], 139, 'D_REVERSE') : null)) : null;
    const label =
      pmode === 'RV'
        ? `RV area (P138) ${Math.round(lengthM)} m${profileCap !== null ? `, V_REVERSE ${Math.round(profileCap)} km/h` : ''}${maxRevM !== null ? `, D_REVERSE ${Math.round(maxRevM)} m` : ''}${profileInfoOnly ? ' (in RV)' : ''}`
        : `${pmode} profile (P80) ${Math.round(lengthM)} m${profileCap !== null ? `, ${Math.round(profileCap)} km/h` : ''}`;
    role = 'profile-text';
    text(label, Math.min(xs, xe), rows.profile + 3, Math.min(230, label.length * 4.4 + 8), 'left', color);
    if (maxRevM !== null && maxRevM > 0 && !profileInfoOnly) {
      const xr = xAt(frontKm! - (dir * maxRevM) / 1000);
      role = 'profile-reverse';
      line([{ x: frontX, y: rows.profile + 1 }, { x: xr, y: rows.profile + 1 }], `endArrow=block;endFill=0;endSize=4;html=1;strokeColor=${color};strokeWidth=1;dashed=1;dashPattern=4 2;`);
    }
    const ackM = typeof profileIn.ackM === 'number' ? profileIn.ackM : 0;
    if (ackM > 0) {
      const xa = xAt(startKm - (dir * ackM) / 1000);
      role = 'profile-ack';
      vertex('', Math.min(xa, xs), rows.profile - 2, Math.max(2, Math.abs(xs - xa)), 4, `rounded=0;html=1;fillColor=none;strokeColor=${color};dashed=1;dashPattern=2 2;`);
      role = 'profile-ack-text';
      text('ack', Math.min(xa, xs), rows.profile - 13, 30, 'left', color);
    }
    profileShown = {
      mode: pmode,
      startKm: Math.round(startKm * 1e4) / 1e4,
      endKm: Math.round(endKm * 1e4) / 1e4,
      ...(profileCap !== null ? { ceilingKmh: Math.round(profileCap) } : {}),
      ...(profileInfoOnly ? { informationOnly: `ceiling and D_REVERSE apply in RV only (mode ${mode || 'not given'})` } : {}),
      ...(ackM > 0 ? { ackFromKm: Math.round((startKm - (dir * ackM) / 1000) * 1e4) / 1e4 } : {}),
      ...(maxRevM !== null ? { maxReverseM: Math.round(maxRevM), reverseLimitKm: Math.round((frontKm! - (dir * maxRevM) / 1000) * 1e4) / 1e4 } : {}),
    };
  }
  // level transition: the acknowledgement window in rear of the border (L_ACKLEVELTR), like the mode profile's
  let levelShown: Record<string, unknown> | null = null;
  if (levelTr) {
    const color = '#546e7a';
    const xb = xAt(levelTr.km);
    role = 'level';
    line([{ x: xb, y: rows.level - 6 }, { x: xb, y: rows.level + 6 }], `endArrow=none;html=1;strokeColor=${color};strokeWidth=2;`);
    const lv = levelTr.to ? (levelTr.to === 'NTC' || /[A-Za-z]/.test(levelTr.to) ? levelTr.to : `L${levelTr.to}`) : 'level';
    if (levelTr.ackFromKm !== null) {
      const xa = xAt(levelTr.ackFromKm);
      role = 'level-ack';
      vertex('', Math.min(xa, xb), rows.level - 2, Math.max(2, Math.abs(xb - xa)), 4, `rounded=0;html=1;fillColor=none;strokeColor=${color};dashed=1;dashPattern=2 2;`);
      const t = `ack ${lv} (${Math.round(Math.abs(levelTr.km - levelTr.ackFromKm) * 1000)} m)`;
      role = 'level-text';
      text(t, Math.min(xa, xb), rows.level + 3, t.length * 4.4 + 8, 'left', color);
    } else {
      role = 'level-text';
      text(`${lv} transition`, xb + 4, rows.level + 3, 70, 'left', color);
    }
    levelShown = { ...(levelTr.id ? { border: levelTr.id } : {}), km: Math.round(levelTr.km * 1e4) / 1e4, ...(levelTr.ackFromKm !== null ? { ackFromKm: Math.round(levelTr.ackFromKm * 1e4) / 1e4 } : {}), ...(levelTr.to ? { to: levelTr.to } : {}) };
  }
  // SR distance (D_NVSTFF, or the distance given with M2 / packet 13)
  prio = 3;
  let srShown: Record<string, unknown> | null = null;
  if (typeof input.srDistanceM === 'number' && input.srDistanceM > 0) {
    const srKm = frontKm! + (dir * input.srDistanceM) / 1000;
    const srX = xAt(srKm);
    const y = ma ? rows.ma + 8 : rows.ma;
    role = 'sr';
    line([{ x: frontX, y }, { x: srX, y }], 'endArrow=block;endFill=0;endSize=5;html=1;strokeColor=#ef6c00;strokeWidth=1.5;dashed=1;');
    role = 'sr-end';
    line([{ x: srX, y: y - 6 }, { x: srX, y: y + 6 }], 'endArrow=none;html=1;strokeColor=#ef6c00;strokeWidth=2;');
    const label = `SR distance ${Math.round(input.srDistanceM)} m`;
    role = 'sr-text';
    text(label, dir > 0 ? Math.max(4, srX - label.length * 5 - 8) : srX + 4, y - 13, label.length * 5 + 6, 'left', '#ef6c00');
    srShown = { endKm: Math.round(srKm * 1e4) / 1e4 };
  }
  // trip / override / stop / info markers
  const markersShown: string[] = [];
  for (const raw of Array.isArray(input.markers) ? (input.markers as Array<Record<string, unknown>>) : []) {
    const sig = typeof raw.at === 'string' ? findObject(objects, raw.at)[0] : undefined;
    const km = typeof raw.km === 'number' ? raw.km : sig ? kmOf(sig) : null;
    if (km === null || !inRange(km)) {
      warnings.push(`marker ${JSON.stringify(raw.label ?? raw.kind ?? '')}: no km on ${track!.id}`);
      continue;
    }
    const kind = typeof raw.kind === 'string' ? raw.kind : 'info';
    const color = MARKER_COLORS[kind] ?? MARKER_COLORS.info;
    const x = xAt(km);
    role = `marker-${markersShown.length + 1}`;
    line([{ x, y: rows.position - 12 }, { x, y: rows.ma + 10 }], `endArrow=none;html=1;strokeColor=${color};strokeWidth=2;${kind === 'override' ? 'dashed=1;' : ''}`);
    role = `marker-${markersShown.length + 1}-dot`;
    vertex('', x - 4, rows.position - 16, 8, 8, `${kind === 'trip' ? 'triangle;direction=south;' : 'ellipse;'}html=1;fillColor=${color};strokeColor=${color};`);
    const label = typeof raw.label === 'string' && raw.label ? raw.label : kind;
    role = `marker-${markersShown.length + 1}-text`;
    text(label, x + 6, rows.position - 18, Math.min(160, label.length * 4.6 + 6), 'left', color);
    markersShown.push(`${label} ${formatChainage(km)}`);
  }
  // radio session per RBC: open = the drawn radio link, closed = grey and faint, establishing = dotted
  const radioIn = Array.isArray(input.radio) ? (input.radio as Array<Record<string, unknown>>) : [];
  const radioEdits: Array<{ edge: Cell; session: string }> = [];
  for (const r of radioIn) {
    const rbcId = typeof r.rbc === 'string' ? r.rbc.trim().toUpperCase() : '';
    const session = String(r.session ?? 'open');
    const edges = (train!.cell.getEdges?.() ?? []).filter((e) => {
      if (styleOf(e)[RADIO_STYLE_KEY] !== '1') return false;
      if (!rbcId) return true;
      const other = e.getTerminal(true) === train!.cell ? e.getTerminal(false) : e.getTerminal(true);
      const o = other ? objects.find((x) => x.cell === other) : undefined;
      return !!o && o.id.toUpperCase() === rbcId;
    });
    if (edges.length === 0) warnings.push(`no radio link ${rbcId ? `from ${rbcId} ` : ''}to ${train!.id} (connect_cells preset radio)`);
    for (const edge of edges) radioEdits.push({ edge, session });
  }
  const radioLine = radioIn.map((r) => `${typeof r.rbc === 'string' && r.rbc ? r.rbc : 'RBC'}: session ${String(r.session ?? 'open')}`).join(' · ');

  // DMI-like box
  const trackLevel = trackLevelAt(borders, track!.id, frontKm!, nominal ? 'nominal' : 'reverse');
  const level = typeof input.level === 'string' ? input.level : (trackLevel ?? train!.values.etcsLevel ?? '');
  const v = typeof input.speedKmh === 'number' ? `V ${Math.round(input.speedKmh)} km/h` : '';
  const vp = permitted !== null ? `V perm ${Math.round(permitted)} km/h${overspeed ? ' – OVERSPEED' : ''}` : '';
  const lines = [
    `<b>${train!.id}</b>${mode ? ` · <b>${mode}</b> ${MODE_NAMES[mode] ?? ''}` : ''}${level ? ` · Level ${level}` : ''}`,
    [v, vp].filter(Boolean).join(' · '),
    typeof input.message === 'string' ? input.message : '',
    radioLine,
  ].filter(Boolean);
  const dmiW = 230;
  // wrapped lines (8 px font, about 0.55 em per character) decide the box height
  const perLine = Math.floor((dmiW - 12) / (8 * 0.55));
  const rowsOfText = lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.replace(/<[^>]+>/g, '').length / perLine)), 0);
  const dmiH = 12 + rowsOfText * 11;
  const dmiX = Math.max(4, frontX - dmiW / 2);
  role = 'dmi';
  vertex(lines.join('<br>'), dmiX, rows.dmi, dmiW, dmiH, `rounded=1;html=1;whiteSpace=wrap;fontSize=8;align=left;spacingLeft=6;fillColor=light-dark(#f5f9ff, #1c2733);strokeColor=${C.confidence};fontColor=${C.text};`);
  let chart: Record<string, unknown> | null = null;
  // speed-distance chart
  prio = 6;
  const chartLeft = ma?.analysis && frontM !== null ? ma.analysis.profile.svlM - frontM : Infinity;
  if (ma?.analysis && input.chart !== false && chartLeft < 1) warnings.push('the front is at or beyond the SvL: no speed-distance chart');
  if (ma && ma.analysis && input.chart !== false && chartLeft >= 1) {
    const top = rows.dmi + dmiH + 36;
    const h = 90;
    const samples = ma.analysis.braking.samples;
    const p = ma.analysis.profile;
    const xm = (m: number): number => xAt(ma!.entryKm + (dir * m) / 1000);
    // the curves start at the train front (the part of the MA already run is not drawn), so they follow
    // the train from step to step; a front before the MA start keeps the whole MA
    const fromM = frontM !== null ? Math.max(0, Math.min(frontM, p.svlM)) : 0;
    // the curves above the line speed (EBI / EBD start above it) stay inside the chart, not across its title
    const curveMax = Math.max(0, ...samples.flatMap((q) => Object.values(q.v).filter((x): x is number => typeof x === 'number' && Number.isFinite(x))));
    const vmax = Math.max(40, ...p.ssp.map((s) => s.value ?? 0), curveMax / 1.1) * 1.15;
    const ym = (kmh: number): number => top + h - (Math.max(0, kmh) / vmax) * h;
    const x0 = Math.min(xm(fromM), xm(p.svlM));
    const x1 = Math.max(xm(fromM), xm(p.svlM));
    role = 'chart';
    vertex('', x0, top, x1 - x0, h, 'rounded=0;html=1;fillColor=none;strokeColor=light-dark(#b0b0b0, #606060);');
    // a short MA gives a narrow chart: the legend then goes on its own row under the title
    const narrow = x1 - x0 < 260 + 230 + 10;
    role = 'chart-title';
    text(`v (km/h) – speed / distance, ${p.title} (simplified model)`, x0, top - (narrow ? 26 : 14), 260);
    role = 'chart-vmax';
    text(`${Math.round(vmax / 1.15)}`, x0 - 34, ym(vmax / 1.15) - 6, 30, 'right');
    const curve = (id: 'mrsp' | 'permitted' | 'sbi' | 'ebi' | 'ebd', color: string, dashed = false): number => {
      const pts = curveFrom(samples, id, fromM).map((q) => ({ x: xm(q.s), y: ym(q.v) }));
      const every = Math.max(1, Math.ceil(pts.length / 60));
      const thin = pts.filter((_, i) => i % every === 0 || i === pts.length - 1);
      role = `curve-${id}`;
      if (thin.length >= 2) line(thin, `endArrow=none;html=1;rounded=0;strokeColor=${color};strokeWidth=${id === 'mrsp' ? 1 : 1.5};${dashed ? 'dashed=1;' : ''}`);
      return thin.length;
    };
    // LS: no target information on the DMI; the chart shows the MRSP under the LS ceiling only
    const limited = mode === 'LS';
    const drawn = limited
      ? { mrsp: curve('mrsp', '#757575'), permitted: 0, sbi: 0, ebi: 0, ebd: 0 }
      : { mrsp: curve('mrsp', '#757575'), permitted: curve('permitted', '#2e7d32'), sbi: curve('sbi', '#f9a825', true), ebi: curve('ebi', '#ef6c00'), ebd: curve('ebd', '#d50000', true) };
    role = 'chart-ls-ceiling';
    if (limited && ownCap !== null) line([{ x: x0, y: ym(ownCap) }, { x: x1, y: ym(ownCap) }], `endArrow=none;html=1;strokeColor=${PROFILE_COLORS.LS};strokeWidth=1.5;dashed=1;dashPattern=6 3;`);
    const legend = limited ? `— MRSP  - - LS ceiling${ownCap !== null ? ` ${Math.round(ownCap)} km/h` : ''} (no target info)` : '— permitted  - - SBI  — EBI  - - EBD  — MRSP';
    role = 'chart-legend';
    text(legend, narrow ? x0 : x1 - 230, top - 14, 230, narrow ? 'left' : 'right');
    // the current speed at the front (on the chart's edge when the front is still before the MA start)
    role = 'chart-speed';
    if (typeof input.speedKmh === 'number') vertex('', Math.max(x0, Math.min(x1, frontX)) - 3, ym(input.speedKmh) - 3, 6, 6, `ellipse;html=1;fillColor=${C.confidence};strokeColor=${C.confidence};`);
    // x axis: km of the line under the chart (round steps)
    const kmA = ma.entryKm + (dir * fromM) / 1000;
    const kmB = ma.entryKm + (dir * p.svlM) / 1000;
    const step = kmTickStep(kmB - kmA, x1 - x0);
    const ticks: number[] = [];
    for (let i = Math.ceil((Math.min(kmA, kmB) - 1e-9) / step); i * step <= Math.max(kmA, kmB) + 1e-9; i++) ticks.push(Math.round(i * step * 1e4) / 1e4);
    for (const km of ticks) {
      const x = xAt(km);
      role = `chart-tick-${formatChainage(km)}`;
      line([{ x, y: top + h }, { x, y: top + h + 4 }], 'endArrow=none;html=1;strokeColor=light-dark(#b0b0b0, #606060);');
      role = `chart-tick-${formatChainage(km)}-text`;
      text(formatChainage(km), x - 24, top + h + 4, 48, 'center');
    }
    // the unit above the axis end, clear of the last tick label under it
    role = 'chart-unit';
    text('km', x1 + 4, top + h - 18, 20, 'left');
    chart = { curves: drawn, fromKm: Math.round(kmA * 1e4) / 1e4, vmaxKmh: Math.round(vmax / 1.15), kmTicks: ticks, svlM: Math.round(p.svlM), ...(limited ? { lsCeilingKmh: ownCap !== null ? Math.round(ownCap) : null, targetCurves: 'not shown in LS' } : {}) };
  }

  // texts that collide move to free rows (staggered); when that takes them up into the layout, the
  // whole strip moves down
  const decluttered = declutterOverlay(cells);
  let top = Infinity;
  for (const it of cells) {
    if (it.pinned) continue;
    if (it.kind === 'line') for (const q of it.pts ?? []) top = Math.min(top, q.y);
    else top = Math.min(top, it.kind === 'text' ? boxOfText(it).y : it.cell.getGeometry()!.y);
  }
  if (top < bottom + 12) shiftOverlay(cells, bottom + 12 - top);

  model.beginUpdate();
  try {
    const old = model.getCell(ETCS_OVERLAY_LAYER_ID);
    if (old) model.remove(old);
    const kept: Record<string, unknown> = { ...input };
    delete kept.clear;
    const layer = overlayLayer(model, kept);
    // stable ids: the next call (next scenario step) changes these cells instead of replacing them,
    // so the step comparison shows "changed" rather than dozens of added / removed cells
    const seen = new Map<string, number>();
    for (const { cell, role: r } of cells) {
      const n = (seen.get(r) ?? 0) + 1;
      seen.set(r, n);
      cell.setId(overlayCellId(n === 1 ? r : `${r}-${n}`));
      model.add(layer, cell);
    }
    for (const { edge, session } of radioEdits) {
      applyStyleToCells(graph, [edge], (style) => {
        if (session === 'closed' || session === 'none') {
          if (style.rdRadioStroke === undefined) style.rdRadioStroke = style.strokeColor === undefined ? 'default' : style.strokeColor;
          style.strokeColor = '#9e9e9e';
          style.opacity = 35;
        } else if (style.rdRadioStroke !== undefined) {
          style.strokeColor = style.rdRadioStroke === 'default' ? undefined : style.rdRadioStroke;
          style.opacity = undefined;
          style.rdRadioStroke = undefined;
        }
        if (session === 'establishing') style.dashPattern = '1 3';
        else if (style.dashPattern === '1 3') style.dashPattern = undefined;
      });
    }
  } finally {
    model.endUpdate();
  }
  const k = ma?.analysis?.braking.keyPoints;
  return ok(`ETCS state of ${train!.id}${mode ? ` (${mode}` : ''}${level ? `${mode ? ', ' : ' ('}L${level})` : mode ? ')' : ''}: front ${formatChainage(frontKm!)}${err !== null && showConfidence ? ` ±${Math.round(err)} m` : ''}${ma ? `, MA to ${ma.eoaId}` : ', no MA'}`, {
    train: train!.id,
    frontKm: r1(frontKm! * 1000) / 1000,
    ...(lrbg ? { lrbg: lrbg.id, sinceLrbgM: since !== null ? Math.round(since) : null, ...(lrbgVia ? { lrbgTrack: lrbgVia } : {}), ...(lrbgAhead ? { lrbgAhead: true } : {}) } : { lrbg: null }),
    ...(turnS !== null ? { orientationChanged: true } : {}),
    confidenceM: err !== null ? r1(err) : null,
    minSafeFrontKm: err !== null ? Math.round((frontKm! - (dir * err) / 1000) * 1e4) / 1e4 : null,
    maxSafeFrontKm: err !== null ? Math.round((frontKm! + (dir * err) / 1000) * 1e4) / 1e4 : null,
    ...(ma
      ? {
          ma: { eoa: ma.eoaId, eoaKm: Math.round(ma.eoaKm * 1e4) / 1e4, svlKm: Math.round(ma.svlKm * 1e4) / 1e4, overlapM: Math.round(overlapM), lengthM: Math.round(Math.abs(ma.eoaKm - frontKm!) * 1000), lineSpeedKmh: k ? r1(k.lineSpeedKmh) : null, ebiStartM: k ? r1(k.ebiM) : null, indicationM: k ? r1(k.indicationM) : null },
        }
      : {}),
    ...(mode ? { mode, modeName: MODE_NAMES[mode] ?? mode } : {}),
    ...(level ? { level } : {}),
    ...(chart ? { chart } : {}),
    ...(bordersShown.length ? { borders: bordersShown } : {}),
    ...(othersShown.length ? { otherTrains: othersShown } : {}),
    ...(profileShown ? { modeProfile: profileShown } : {}),
    ...(levelShown ? { levelTransition: levelShown } : {}),
    ...(permitted !== null ? { permittedKmh: r1(permitted) } : {}),
    ...(overspeed ? { overspeed: { speedKmh: input.speedKmh, permittedKmh: r1(permitted!) } } : {}),
    ...(decluttered > 0 ? { labelsMoved: decluttered } : {}),
    ...(srShown ? { srDistance: srShown } : {}),
    ...(markersShown.length ? { markers: markersShown } : {}),
    ...(radioEdits.length ? { radio: radioIn.map((r) => ({ rbc: r.rbc ?? null, session: r.session ?? 'open' })) } : {}),
    cells: cells.length,
    ...(warnings.length ? { warnings } : {}),
  });
}
