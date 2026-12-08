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

  // ---- movement authority
  const routes = Array.isArray(input.routes) ? (input.routes as string[]) : [];
  let ma: { eoaKm: number; svlKm: number; eoaId: string; analysis: ReturnType<typeof analyseSpeedProfile>; entryKm: number } | null = null;
  const warnings: string[] = [];
  if (routes.length > 0 || (typeof input.eoa === 'string' && input.eoa)) {
    const from = typeof input.from === 'string' && input.from ? input.from : undefined;
    const built = buildSpeedProfile(model, routes.length > 0 ? { routes } : { from, to: String(input.eoa) });
    if (!built.profile) fail(`no movement authority: ${built.error ?? 'no path'}; routes: ${validIdsText(objects, ['route'])}; signals: ${validIdsText(objects, ['signal'])}`);
    const stored = readTrainParams(model);
    const params = stored ?? normalizeTrainParams({ preset: 'etcs' });
    const analysis = analyseSpeedProfile(built.profile!, params);
    const p = analysis.profile;
    const entry = findObject(objects, p.from, 'signal')[0];
    const entryKm = entry ? kmOf(entry) : null;
    if (entryKm === null) fail(`the MA start signal ${p.from} has no km`);
    if (entry && trackOf(entry).toUpperCase() !== track!.id.toUpperCase()) warnings.push(`the MA starts on another track than the train (${trackOf(entry)}): x positions are approximate`);
    const kmAtM = (m: number): number => entryKm! + (dir * m) / 1000;
    ma = { eoaKm: kmAtM(p.eoaM), svlKm: kmAtM(p.svlM), eoaId: p.to, analysis, entryKm: entryKm! };
  }

  // ---- drawing
  const y0 = Math.max(drawingBottom(model) + 40, trackY + 60);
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
  const rows = { position: y0, ma: y0 + 28, dmi: y0 + 50 };
  // position + confidence interval
  // the position text right of the front, else left of it, else a row up: never across the EoA / SvL markers
  const markers = ma ? [xAt(ma.eoaKm), xAt(ma.svlKm)] : [];
  const positionText = (label: string, left: number, right: number): void => {
    const w = Math.min(230, label.length * 8 * 0.55 + 4);
    const free = (x: number): boolean => x >= 4 && !markers.some((m) => m > x - 3 && m < x + w + 3);
    if (free(right + 6)) text(label, right + 6, rows.position - 6, w, 'left', C.confidence);
    else if (free(left - 6 - w)) text(label, left - 6 - w, rows.position - 6, w, 'right', C.confidence);
    else text(label, Math.max(4, right + 6), rows.position - 22, w, 'left', C.confidence);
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
    // a short MA: the text goes beyond the EoA / SvL markers instead of across them
    const maTextW = maText.length * 5.5 + 8;
    const maTextX = Math.abs(eoaX - frontX) - 8 >= maTextW ? Math.min(frontX, eoaX) + 4 : Math.max(frontX, eoaX, svlX) + 6;
    text(maText, maTextX, rows.ma - 13, 200, 'left', C.ma);
    line([{ x: eoaX, y: rows.position - 10 }, { x: eoaX, y: rows.ma + 8 }], `endArrow=none;html=1;strokeColor=${C.eoa};strokeWidth=3;`);
    text('EoA', eoaX - 30, rows.ma + 8, 28, 'right', C.eoa);
    if (Math.abs(svlX - eoaX) > 1) {
      line([{ x: svlX, y: rows.position - 10 }, { x: svlX, y: rows.ma + 8 }], `endArrow=none;html=1;dashed=1;strokeColor=${C.svl};strokeWidth=2;`);
      text('SvL', svlX + 3, rows.ma + 8, 28, 'left', C.svl);
    }
  }
  // DMI-like box
  const mode = typeof input.mode === 'string' ? input.mode : '';
  const level = typeof input.level === 'string' ? input.level : (train!.values.etcsLevel ?? '');
  const v = typeof input.speedKmh === 'number' ? `V ${Math.round(input.speedKmh)} km/h` : '';
  const vp = typeof input.permittedKmh === 'number' ? `V perm ${Math.round(input.permittedKmh)} km/h` : ma ? `V perm ${Math.round(ma.analysis.braking.keyPoints.lineSpeedKmh)} km/h` : '';
  const lines = [
    `<b>${train!.id}</b>${mode ? ` · <b>${mode}</b> ${MODE_NAMES[mode] ?? ''}` : ''}${level ? ` · Level ${level}` : ''}`,
    [v, vp].filter(Boolean).join(' · '),
    typeof input.message === 'string' ? input.message : '',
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
  if (ma && input.chart !== false) {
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
    chart = { curves: drawn, vmaxKmh: Math.round(vmax / 1.15) };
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
  } finally {
    model.endUpdate();
  }
  const k = ma?.analysis.braking.keyPoints;
  return ok(`ETCS state of ${train!.id}${mode ? ` (${mode}` : ''}${level ? `${mode ? ', ' : ' ('}L${level})` : mode ? ')' : ''}: front ${formatChainage(frontKm!)}${err !== null && showConfidence ? ` ±${Math.round(err)} m` : ''}${ma ? `, MA to ${ma.eoaId}` : ', no MA'}`, {
    train: train!.id,
    frontKm: r1(frontKm! * 1000) / 1000,
    ...(lrbg ? { lrbg: lrbg.id, sinceLrbgM: since !== null ? Math.round(since) : null } : { lrbg: null }),
    confidenceM: err !== null ? r1(err) : null,
    minSafeFrontKm: err !== null ? Math.round((frontKm! - (dir * err) / 1000) * 1e4) / 1e4 : null,
    maxSafeFrontKm: err !== null ? Math.round((frontKm! + (dir * err) / 1000) * 1e4) / 1e4 : null,
    ...(ma
      ? {
          ma: { eoa: ma.eoaId, eoaKm: Math.round(ma.eoaKm * 1e4) / 1e4, svlKm: Math.round(ma.svlKm * 1e4) / 1e4, lengthM: Math.round(Math.abs(ma.eoaKm - frontKm!) * 1000), lineSpeedKmh: k ? r1(k.lineSpeedKmh) : null, ebiStartM: k ? r1(k.ebiM) : null, indicationM: k ? r1(k.indicationM) : null },
        }
      : {}),
    ...(mode ? { mode, modeName: MODE_NAMES[mode] ?? mode } : {}),
    ...(level ? { level } : {}),
    ...(chart ? { chart } : {}),
    cells: cells.length,
    ...(warnings.length ? { warnings } : {}),
  });
};
