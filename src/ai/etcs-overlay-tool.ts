/**
 * @file etcs-overlay-tool.ts
 * @brief AI tool `show_etcs_state`: what the ETCS on-board "knows" at one moment, drawn as an
 *        overlay strip under the layout (own layer `rd-etcs-overlay`, so scenario steps capture it
 *        and the railway checks ignore it), x-aligned with the km of the train's track:
 *        - train position confidence: the estimated front with its confidence interval (min / max
 *          safe front end) = balise location accuracy + odometry error growing with the distance
 *          travelled since the last relevant balise group (LRBG; reset at each group passed);
 *        - movement authority: an arrow from the train front to the EoA, the EoA and SvL markers
 *          (src/railway/speed-profile: the routes of the MA);
 *        - a DMI-like box: train, mode, level, speed / permitted speed, an optional message;
 *        - optionally a speed-distance chart (MRSP, permitted, SBI, EBI, EBD of the simplified
 *          braking model) for the MA, aligned with the layout.
 *        Calling it again replaces the overlay; clear=true removes it. ONE undo step.
 */
import { Cell, Geometry, Point } from '@maxgraph/core';
import type { GraphDataModel } from '@maxgraph/core';
import { parseNumber } from '../railway/catalogue';
import { kmScaleOf, formatChainage } from '../railway/km';
import type { KmScale } from '../railway/km';
import type { Pt } from '../railway/geometry';
import { absoluteBounds } from '../railway/geometry';
import { analyseSpeedProfile } from '../railway/speed-profile/analysis';
import { normalizeTrainParams, readTrainParams } from '../railway/speed-profile/braking';
import { buildSpeedProfile } from '../railway/speed-profile/profile';
import { readAttr } from '../railway/object-data';
import { collectObjects } from '../railway/validation';
import type { RailObject } from '../railway/validation';
import { parseStyleString } from '../services/drawio-xml';
import { applyStyleToCells } from '../services/style-edit';
import { bordersOnTrack, trackLevelAt } from '../railway/borders';
import type { BorderInfo } from '../railway/borders';
import { readRuleSettings } from '../railway/rule-settings';
import { styleOf } from '../railway/layout-lint';
import { RADIO_STYLE_KEY } from './cell-tools';
import { fail, findObject, ok, validIdsText } from './tool-kit';
import type { Executor } from './tool-kit';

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

const PROFILE_COLORS: Record<string, string> = { OS: '#ef6c00', SH: '#6a1b9a', LS: '#00838f' };
const MARKER_COLORS: Record<string, string> = { trip: '#d50000', override: '#8e24aa', stop: '#b71c1c', info: '#607d8b' };

/** The overlap of the SvL: overlapM, else the rule settings' minimum overlap, else DEFAULT_OVERLAP_M. */
export function overlapMetres(model: GraphDataModel, input: unknown): number {
  if (typeof input === 'number' && input >= 0) return input;
  const min = Number(readRuleSettings(model)['overlap-length']?.params?.min);
  return Number.isFinite(min) && min > 0 ? min : DEFAULT_OVERLAP_M;
}

/** Round km tick step for a span (at most about 8 ticks). */
export function kmTickStep(spanKm: number): number {
  for (const step of [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10]) if (Math.abs(spanKm) / step <= 8) return step;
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

function overlayLayer(model: GraphDataModel): Cell {
  const existing = model.getCell(ETCS_OVERLAY_LAYER_ID);
  if (existing && existing.getParent() === model.getRoot()) return existing;
  const layer = new Cell('ETCS overlay');
  layer.setId(ETCS_OVERLAY_LAYER_ID);
  model.add(model.getRoot()!, layer);
  return layer;
}

/** Lowest point of the drawing outside the overlay (where the strip starts). */
function drawingBottom(model: GraphDataModel): number {
  let bottom = 0;
  for (const cell of Object.values(model.cells ?? {})) {
    let layer: Cell | null = cell;
    while (layer && layer.getParent() !== model.getRoot()) layer = layer.getParent();
    if (!layer || layer.getId() === ETCS_OVERLAY_LAYER_ID || layer.getId() === 'rd-routes' || cell === layer) continue;
    const b = absoluteBounds(cell);
    if (b && b.y + b.height > bottom) bottom = b.y + b.height;
  }
  return bottom;
}

export const showEtcsState: Executor = async (target, input) => {
  const model = target.graph.getDataModel();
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
  const groups = objects.filter((o) => o.kind.id === 'baliseGroup' && trackOf(o).toUpperCase() === track!.id.toUpperCase() && kmOf(o) !== null);
  let lrbg: RailObject | null = null;
  if (typeof input.lastBalise === 'string' && input.lastBalise) {
    lrbg = findObject(objects, input.lastBalise, 'baliseGroup')[0] ?? fail(`balise group "${input.lastBalise}" not found; balise groups: ${validIdsText(objects, ['baliseGroup'])}`);
  } else {
    const behind = groups.filter((g) => (kmOf(g)! - frontKm!) * dir <= 1e-9).sort((a, b) => (kmOf(b)! - kmOf(a)!) * dir);
    lrbg = behind[0] ?? null;
  }
  const accuracy = typeof input.locAccuracyM === 'number' ? input.locAccuracyM : 5;
  const odometry = typeof input.odometryPercent === 'number' ? input.odometryPercent : 5;
  const since = lrbg && kmOf(lrbg) !== null ? Math.abs(frontKm! - kmOf(lrbg)!) * 1000 : null;
  const showConfidence = input.confidence !== false && since !== null;
  const err = since !== null ? confidenceInterval(since, accuracy, odometry) : null;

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
      const analysis = analyseSpeedProfile({ ...built.profile, svlM: built.profile.eoaM + overlapM }, params);
      const p = analysis.profile;
      const entry = findObject(objects, p.from, 'signal')[0];
      const entryKm = entry ? kmOf(entry) : null;
      if (entryKm === null) fail(`the MA start signal ${p.from} has no km`);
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

  // ---- borders and the visible km range
  const borders = bordersOnTrack(objects, track!.id);
  const kmLo = Math.min(scale!.kmStart, scale!.kmEnd);
  const kmHi = Math.max(scale!.kmStart, scale!.kmEnd);
  const inRange = (km: number): boolean => km >= kmLo - 1e-9 && km <= kmHi + 1e-9;

  // ---- drawing
  // border labels need a row above the position row
  const y0 = Math.max(drawingBottom(model) + 40, trackY + 60) + (borders.some((bd) => inRange(bd.km)) ? 16 : 0);
  const cells: Array<{ cell: Cell }> = [];
  const vertex = (label: string, x: number, y: number, w: number, h: number, style: string): void => {
    const cell = new Cell(label, new Geometry(x, y, w, h), parseStyleString(style));
    cell.setVertex(true);
    cells.push({ cell });
  };
  const line = (pts: Pt[], style: string, label = ''): void => {
    const geo = new Geometry();
    geo.relative = true;
    geo.setTerminalPoint(new Point(pts[0].x, pts[0].y), true);
    geo.setTerminalPoint(new Point(pts[pts.length - 1].x, pts[pts.length - 1].y), false);
    geo.points = pts.slice(1, -1).map((p) => new Point(p.x, p.y));
    const cell = new Cell(label, geo, parseStyleString(style));
    cell.setEdge(true);
    cells.push({ cell });
  };
  const text = (label: string, x: number, y: number, w: number, align: 'left' | 'center' | 'right' = 'left', color = C.text): void =>
    vertex(label, x, y, w, 12, `text;html=1;fontSize=8;align=${align};verticalAlign=middle;fontColor=${color};labelBackgroundColor=none;`);

  const frontX = xAt(frontKm!);
  const profileIn = input.modeProfile && typeof input.modeProfile === 'object' ? (input.modeProfile as Record<string, unknown>) : null;
  const rows = { position: y0, ma: y0 + 28, profile: y0 + 44, dmi: y0 + (profileIn ? 62 : 50) };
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
  if (showConfidence && err !== null) {
    const lo = xAt(frontKm! - (dir * err) / 1000);
    const hi = xAt(frontKm! + (dir * err) / 1000);
    const xl = Math.min(lo, hi);
    vertex('', xl, rows.position - 3, Math.max(2, Math.abs(hi - lo)), 6, `rounded=0;html=1;fillColor=${C.confidence};strokeColor=${C.confidence};opacity=45;`);
    positionText(`${train!.id} front ${formatChainage(frontKm!)} ±${Math.round(err)} m (LRBG ${lrbg!.id}, ${Math.round(since!)} m)`, xl, xl + Math.abs(hi - lo));
  } else {
    positionText(`${train!.id} front ${formatChainage(frontKm!)}${lrbg ? '' : ' (position unknown: no balise group passed)'}`, frontX, frontX);
  }
  line([{ x: frontX, y: rows.position - 9 }, { x: frontX, y: rows.position + 9 }], `endArrow=none;html=1;strokeColor=${C.confidence};strokeWidth=2;`);
  // dotted guide from the train on the track down to its strip
  line([{ x: frontX, y: trackY + 4 }, { x: frontX, y: rows.position - 10 }], `endArrow=none;html=1;dashed=1;dashPattern=1 3;strokeColor=${C.confidence};strokeWidth=1;`);
  // MA
  if (ma) {
    const eoaX = xAt(ma.eoaKm);
    const svlX = xAt(ma.svlKm);
    line([{ x: frontX, y: rows.ma }, { x: eoaX, y: rows.ma }], `endArrow=block;endFill=1;endSize=5;html=1;strokeColor=${C.ma};strokeWidth=2;`);
    const maText = `MA → EoA ${ma.eoaId} ${formatChainage(ma.eoaKm)}`;
    // the text never goes beyond the SvL: inside the arrow when it fits, else ending at the SvL
    // (travel to the right) / starting at it (travel to the left), at worst over the train
    const maTextW = maText.length * 5.5 + 8;
    const lo = Math.min(frontX, eoaX);
    const fits = Math.abs(eoaX - frontX) - 8 >= maTextW;
    const maTextX = fits ? lo + 4 : dir > 0 ? Math.max(4, Math.min(lo + 4, svlX - maTextW)) : Math.max(4, svlX + 2, lo + 4);
    text(maText, maTextX, rows.ma - 13, maTextW, 'left', C.ma);
    line([{ x: eoaX, y: rows.position - 10 }, { x: eoaX, y: rows.ma + 8 }], `endArrow=none;html=1;strokeColor=${C.eoa};strokeWidth=3;`);
    text('EoA', eoaX - 30, rows.ma + 8, 28, 'right', C.eoa);
    if (Math.abs(svlX - eoaX) > 1) {
      line([{ x: svlX, y: rows.position - 10 }, { x: svlX, y: rows.ma + 8 }], `endArrow=none;html=1;dashed=1;strokeColor=${C.svl};strokeWidth=2;`);
      text('SvL', svlX + 3, rows.ma + 8, 28, 'left', C.svl);
    }
  }
  // level / RBC / NTC borders of the track (Railway Script borders)
  const bordersShown: string[] = [];
  for (const bd of borders) {
    if (!inRange(bd.km)) continue;
    const x = xAt(bd.km);
    const announcement = bd.type === 'levelAnnouncement' || bd.type === 'rbcAnnouncement';
    line([{ x, y: rows.position - 26 }, { x, y: rows.ma + 8 }], `endArrow=none;html=1;strokeColor=#546e7a;strokeWidth=1.5;dashed=1;dashPattern=${announcement ? '1 3' : '6 2 1 2'};`);
    text(borderText(bd), x - 40, rows.position - 38, 80, 'center', '#546e7a');
    bordersShown.push(`${bd.id} ${borderText(bd)}`);
  }
  // other trains on the track (sleeping / non-leading / joining / the train ahead)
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
    line([{ x: ox, y: rows.position - 7 }, { x: ox, y: rows.position + 7 }], 'endArrow=none;html=1;strokeColor=#78909c;strokeWidth=2;');
    const omode = typeof raw.mode === 'string' ? raw.mode : '';
    const olabel = `${other.id}${omode ? ` ${omode}` : ''}${typeof raw.label === 'string' && raw.label ? ` – ${raw.label}` : ''}`;
    text(olabel, ox + 4, rows.position + 4, Math.min(200, olabel.length * 4.6 + 6), 'left', '#546e7a');
    othersShown.push(olabel);
  }
  // mode profile (P80: OS / SH / LS) with its acknowledgement window
  let profileShown: Record<string, unknown> | null = null;
  if (profileIn) {
    const pmode = String(profileIn.mode ?? 'OS');
    const startSig = typeof profileIn.from === 'string' ? findObject(objects, profileIn.from, 'signal')[0] : undefined;
    const startKm = typeof profileIn.startKm === 'number' ? profileIn.startKm : startSig ? kmOf(startSig) : ma ? ma.eoaKm : null;
    if (startKm === null) fail('modeProfile needs startKm or from (or an MA: it then starts at the EoA)');
    const lengthM = typeof profileIn.lengthM === 'number' ? profileIn.lengthM : 300;
    const endKm = startKm! + (dir * lengthM) / 1000;
    const color = PROFILE_COLORS[pmode] ?? '#ef6c00';
    const xs = xAt(startKm!);
    const xe = xAt(endKm);
    vertex('', Math.min(xs, xe), rows.profile - 3, Math.max(2, Math.abs(xe - xs)), 6, `rounded=0;html=1;fillColor=${color};strokeColor=${color};opacity=60;`);
    text(`${pmode} profile (P80) ${Math.round(lengthM)} m${typeof profileIn.speedKmh === 'number' ? `, ${Math.round(profileIn.speedKmh)} km/h` : ''}`, Math.min(xs, xe), rows.profile + 3, 170, 'left', color);
    const ackM = typeof profileIn.ackM === 'number' ? profileIn.ackM : 0;
    if (ackM > 0) {
      const xa = xAt(startKm! - (dir * ackM) / 1000);
      vertex('', Math.min(xa, xs), rows.profile - 2, Math.max(2, Math.abs(xs - xa)), 4, `rounded=0;html=1;fillColor=none;strokeColor=${color};dashed=1;dashPattern=2 2;`);
      text('ack', Math.min(xa, xs), rows.profile - 13, 30, 'left', color);
    }
    profileShown = { mode: pmode, startKm: Math.round(startKm! * 1e4) / 1e4, endKm: Math.round(endKm * 1e4) / 1e4, ...(ackM > 0 ? { ackFromKm: Math.round((startKm! - (dir * ackM) / 1000) * 1e4) / 1e4 } : {}) };
  }
  // SR distance (D_NVSTFF, or the distance given with M2 / packet 13)
  let srShown: Record<string, unknown> | null = null;
  if (typeof input.srDistanceM === 'number' && input.srDistanceM > 0) {
    const srKm = frontKm! + (dir * input.srDistanceM) / 1000;
    const srX = xAt(srKm);
    const y = ma ? rows.ma + 8 : rows.ma;
    line([{ x: frontX, y }, { x: srX, y }], 'endArrow=block;endFill=0;endSize=5;html=1;strokeColor=#ef6c00;strokeWidth=1.5;dashed=1;');
    line([{ x: srX, y: y - 6 }, { x: srX, y: y + 6 }], 'endArrow=none;html=1;strokeColor=#ef6c00;strokeWidth=2;');
    const label = `SR distance ${Math.round(input.srDistanceM)} m`;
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
    line([{ x, y: rows.position - 12 }, { x, y: rows.ma + 10 }], `endArrow=none;html=1;strokeColor=${color};strokeWidth=2;${kind === 'override' ? 'dashed=1;' : ''}`);
    vertex('', x - 4, rows.position - 16, 8, 8, `${kind === 'trip' ? 'triangle;direction=south;' : 'ellipse;'}html=1;fillColor=${color};strokeColor=${color};`);
    const label = typeof raw.label === 'string' && raw.label ? raw.label : kind;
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
  const mode = typeof input.mode === 'string' ? input.mode : '';
  const trackLevel = trackLevelAt(borders, track!.id, frontKm!, nominal ? 'nominal' : 'reverse');
  const level = typeof input.level === 'string' ? input.level : (trackLevel ?? train!.values.etcsLevel ?? '');
  const v = typeof input.speedKmh === 'number' ? `V ${Math.round(input.speedKmh)} km/h` : '';
  const vp = typeof input.permittedKmh === 'number' ? `V perm ${Math.round(input.permittedKmh)} km/h` : ma?.analysis ? `V perm ${Math.round(ma.analysis.braking.keyPoints.lineSpeedKmh)} km/h` : '';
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
  vertex(lines.join('<br>'), dmiX, rows.dmi, dmiW, dmiH, `rounded=1;html=1;whiteSpace=wrap;fontSize=8;align=left;spacingLeft=6;fillColor=light-dark(#f5f9ff, #1c2733);strokeColor=${C.confidence};fontColor=${C.text};`);
  let chart: Record<string, unknown> | null = null;
  // speed-distance chart
  if (ma && ma.analysis && input.chart !== false) {
    const top = rows.dmi + dmiH + 36;
    const h = 90;
    const samples = ma.analysis.braking.samples;
    const p = ma.analysis.profile;
    const xm = (m: number): number => xAt(ma!.entryKm + (dir * m) / 1000);
    // the curves above the line speed (EBI / EBD start above it) stay inside the chart, not across its title
    const curveMax = Math.max(0, ...samples.flatMap((q) => Object.values(q.v).filter((x): x is number => typeof x === 'number' && Number.isFinite(x))));
    const vmax = Math.max(40, ...p.ssp.map((s) => s.value ?? 0), curveMax / 1.1) * 1.15;
    const ym = (kmh: number): number => top + h - (Math.max(0, kmh) / vmax) * h;
    const x0 = Math.min(xm(0), xm(p.svlM));
    const x1 = Math.max(xm(0), xm(p.svlM));
    vertex('', x0, top, x1 - x0, h, 'rounded=0;html=1;fillColor=none;strokeColor=light-dark(#b0b0b0, #606060);');
    // a short MA gives a narrow chart: the legend then goes on its own row under the title
    const narrow = x1 - x0 < 260 + 230 + 10;
    text(`v (km/h) – speed / distance, ${p.title} (simplified model)`, x0, top - (narrow ? 26 : 14), 260);
    text(`${Math.round(vmax / 1.15)}`, x0 - 34, ym(vmax / 1.15) - 6, 30, 'right');
    const curve = (id: 'mrsp' | 'permitted' | 'sbi' | 'ebi' | 'ebd', color: string, dashed = false): number => {
      const pts = samples.filter((q) => q.v[id] !== null && q.v[id] !== undefined).map((q) => ({ x: xm(q.s), y: ym(q.v[id]!) }));
      const every = Math.max(1, Math.ceil(pts.length / 60));
      const thin = pts.filter((_, i) => i % every === 0 || i === pts.length - 1);
      if (thin.length >= 2) line(thin, `endArrow=none;html=1;rounded=0;strokeColor=${color};strokeWidth=${id === 'mrsp' ? 1 : 1.5};${dashed ? 'dashed=1;' : ''}`);
      return thin.length;
    };
    const drawn = { mrsp: curve('mrsp', '#757575'), permitted: curve('permitted', '#2e7d32'), sbi: curve('sbi', '#f9a825', true), ebi: curve('ebi', '#ef6c00'), ebd: curve('ebd', '#d50000', true) };
    text('— permitted  - - SBI  — EBI  - - EBD  — MRSP', narrow ? x0 : x1 - 230, top - 14, 230, narrow ? 'left' : 'right');
    // the current speed at the front (on the chart's edge when the front is still before the MA start)
    if (typeof input.speedKmh === 'number') vertex('', Math.max(x0, Math.min(x1, frontX)) - 3, ym(input.speedKmh) - 3, 6, 6, `ellipse;html=1;fillColor=${C.confidence};strokeColor=${C.confidence};`);
    // x axis: km of the line under the chart (round steps)
    const kmA = ma.entryKm;
    const kmB = ma.entryKm + (dir * p.svlM) / 1000;
    const step = kmTickStep(kmB - kmA);
    const ticks: number[] = [];
    for (let i = Math.ceil((Math.min(kmA, kmB) - 1e-9) / step); i * step <= Math.max(kmA, kmB) + 1e-9; i++) ticks.push(Math.round(i * step * 1e4) / 1e4);
    for (const km of ticks) {
      const x = xAt(km);
      line([{ x, y: top + h }, { x, y: top + h + 4 }], 'endArrow=none;html=1;strokeColor=light-dark(#b0b0b0, #606060);');
      text(formatChainage(km), x - 24, top + h + 4, 48, 'center');
    }
    text('km', x1 + 4, top + h - 6, 20, 'left');
    chart = { curves: drawn, vmaxKmh: Math.round(vmax / 1.15), kmTicks: ticks, svlM: Math.round(p.svlM) };
  }

  model.beginUpdate();
  try {
    const old = model.getCell(ETCS_OVERLAY_LAYER_ID);
    if (old) model.remove(old);
    const layer = overlayLayer(model);
    // stable ids: the next call (next scenario step) changes these cells instead of replacing them,
    // so the step comparison shows "changed" rather than dozens of added / removed cells
    cells.forEach(({ cell }, i) => {
      cell.setId(`${ETCS_OVERLAY_LAYER_ID}-${i + 1}`);
      model.add(layer, cell);
    });
    for (const { edge, session } of radioEdits) {
      applyStyleToCells(target.graph, [edge], (style) => {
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
    ...(lrbg ? { lrbg: lrbg.id, sinceLrbgM: since !== null ? Math.round(since) : null } : { lrbg: null }),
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
    ...(srShown ? { srDistance: srShown } : {}),
    ...(markersShown.length ? { markers: markersShown } : {}),
    ...(radioEdits.length ? { radio: radioIn.map((r) => ({ rbc: r.rbc ?? null, session: r.session ?? 'open' })) } : {}),
    cells: cells.length,
    ...(warnings.length ? { warnings } : {}),
  });
};
