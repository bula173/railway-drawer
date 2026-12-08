/**
 * @file layout-lint.ts
 * @brief Visual quality checks of a drawing page from the model alone (no view, so it runs in the
 *        browser, in the headless MCP server and in unit tests): the things a reader notices on the
 *        picture that the data checks (validation.ts, rule-checks.ts) cannot see.
 *
 * Rules (all warnings; `rule` ids are stable):
 * - `symbol-overlap`: two symbols / shapes overlap (containment is allowed: a box around shapes,
 *   a balise group frame around its balises, text in a box; two trains coupled with rdCoupledTo are one consist);
 * - `label-overlap`: a label covers another label or another symbol, or two labels touch (closer than
 *   `MIN_LABEL_GAP` units);
 * - `label-on-track`: a label lies across a track / points line (unreadable on the thick line);
 * - `off-page`: a cell or its label at negative coordinates (outside the draw.io page / print);
 * - `not-on-track`: a railway object that belongs on a track (signal, balise, axle counter, joint,
 *   LEU, buffer stop, level crossing) is far from its track's line;
 * - `non-standard-size`: a railway symbol not in its standard box (symbol-sizes.ts; Arrange >
 *   Normalize Symbol Sizes fixes it);
 * - `edge-through-symbol`: a connector (not a track) runs through a shape that is not its end;
 * - `too-close`: two railway symbols on the same track closer than `minSpacing` drawing units
 *   (they read as one);
 * - `label-crossed`: a connector or a drawn line (not a track / points / section line, not a dotted
 *   leader "dashPattern=1 3") runs through a label that is not its own or its end shapes' (train IDs
 *   included: a radio link may not cross the ID of the train it ends at);
 * - `ma-label`: the ETCS on-board overlay (show_etcs_state, layer `rd-etcs-overlay`) writes its
 *   "MA → EoA …" / "EoA … ← MA" text beyond the SvL marker (the text belongs between the train front and the SvL).
 *
 * A train is drawn ON its track line: it may cover the balises, axle counters, joints, level
 * crossings and section / points labels under it (the occupied section shows the state).
 *
 * Label boxes are ESTIMATED (characters x font size, draw.io label position / align semantics):
 * the result is the same everywhere and needs no rendering; it errs on the generous side.
 */
import type { Cell, GraphDataModel } from '@maxgraph/core';
import type { KindId } from './catalogue';
import { absoluteBounds, edgePolyline, projectOnPolyline, trackPolyline } from './geometry';
import type { Pt } from './geometry';
import { getCellKind, isElementValue, readAttr } from './object-data';
import { ROUTES_LAYER_ID } from './route-store';
import { normalisedSize, symbolClassOf } from './symbol-sizes';

export type LayoutRule = 'symbol-overlap' | 'label-overlap' | 'label-on-track' | 'off-page' | 'not-on-track' | 'non-standard-size' | 'edge-through-symbol' | 'too-close' | 'label-crossed' | 'ma-label';

export const LAYOUT_RULES: readonly LayoutRule[] = ['symbol-overlap', 'label-overlap', 'label-on-track', 'off-page', 'not-on-track', 'non-standard-size', 'edge-through-symbol', 'too-close', 'label-crossed', 'ma-label'];

export interface LayoutIssue {
  rule: LayoutRule;
  message: string;
  /** Cell ids involved (railway object ids where the cell has one). */
  ids: string[];
  /** Where (drawing units, rounded). */
  at: { x: number; y: number };
}

export interface LayoutLintOptions {
  /** Most issues returned (default 200). */
  maxIssues?: number;
  /** too-close: minimum distance between railway symbols on one track (drawing units, default 6). */
  minSpacing?: number;
  /** Rules to skip. */
  skip?: readonly LayoutRule[];
}

export interface LayoutLintResult {
  issues: LayoutIssue[];
  /** Issues per rule (before the maxIssues cut). */
  counts: Partial<Record<LayoutRule, number>>;
  total: number;
  /** What was looked at. */
  checked: { shapes: number; labels: number; lines: number };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Unit {
  cell: Cell;
  name: string;
  box: Rect;
  kind: KindId | null;
  /** Text-only cell (style `text`): treated as a label, not a symbol. */
  text: boolean;
  /** Cells this one may overlap (its own descendants / ancestors). */
  family: Set<Cell>;
}

interface Label {
  owner: Cell;
  name: string;
  box: Rect;
  text: string;
}

interface Line {
  cell: Cell;
  name: string;
  pts: Pt[];
  track: boolean;
}

/** Kinds drawn ON a track line (centred or beside it). */
const ON_TRACK: ReadonlySet<KindId> = new Set(['signal', 'balise', 'axleCounter', 'insulatedJoint', 'leu', 'bufferStop', 'levelCrossing']);
/**
 * Kinds a train runs over: a train is drawn ON its track line, so it covers the detection points,
 * balises and section labels under it (the occupied section shows the state); not a layout fault.
 */
const UNDER_TRAIN: ReadonlySet<KindId> = new Set(['balise', 'baliseGroup', 'axleCounter', 'insulatedJoint', 'levelCrossing', 'trackSection', 'points', 'track']);
/** A train and something it runs over. */
function trainOver(a: Cell, b: Cell): boolean {
  const ka = getCellKind(a);
  const kb = getCellKind(b);
  return (ka === 'train' && kb !== null && UNDER_TRAIN.has(kb)) || (kb === 'train' && ka !== null && UNDER_TRAIN.has(ka));
}
/** Two trains coupled into one consist (rdCoupledTo of either names the other): they touch on purpose. */
function coupled(a: Cell, b: Cell): boolean {
  if (getCellKind(a) !== 'train' || getCellKind(b) !== 'train') return false;
  const ia = readAttr(a, 'rdId').toUpperCase();
  const ib = readAttr(b, 'rdId').toUpperCase();
  return (!!ib && readAttr(a, 'rdCoupledTo').toUpperCase() === ib) || (!!ia && readAttr(b, 'rdCoupledTo').toUpperCase() === ia);
}
/** Least gap (drawing units) between two layout IDs, or an overlay text and a layout ID / overlay box. */
export const MIN_LABEL_GAP = 2;
/** In the ETCS on-board overlay layer. */
function inOverlay(cell: Cell): boolean {
  for (let c: Cell | null = cell; c; c = c.getParent()) if (String(c.getId()) === ETCS_OVERLAY_LAYER) return true;
  return false;
}
/** Labels the min-gap rule applies to: railway objects' IDs and overlay texts. */
function gapChecked(cell: Cell): boolean {
  return getCellKind(cell) !== null || inOverlay(cell);
}
/** Line-like railway kinds (their labels / lines are the track picture). */
const LINE_KINDS: ReadonlySet<KindId> = new Set(['track', 'points', 'trackSection', 'route']);

/** draw.io style keys of a cell (string or maxGraph CellStyle object). */
export function styleOf(cell: Cell): Record<string, string> {
  const raw = cell.getStyle() as unknown;
  const out: Record<string, string> = {};
  if (typeof raw === 'string') {
    for (const part of raw.split(';')) {
      if (!part) continue;
      const i = part.indexOf('=');
      if (i < 0) out[part.trim()] = '1';
      else out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (k === 'baseStyleNames' && Array.isArray(v)) for (const n of v) out[String(n)] = '1';
      else if (v !== undefined && v !== null) out[k] = String(v);
    }
  }
  return out;
}

/** The text a cell shows: its label with draw.io placeholders resolved, HTML stripped. */
export function displayedLabel(cell: Cell): string {
  const value = cell.getValue() as unknown;
  let label: string;
  if (isElementValue(value)) {
    label = value.getAttribute('label') ?? '';
    if (value.getAttribute('placeholders') === '1') label = label.replace(/%([A-Za-z0-9_]+)%/g, (_m, name: string) => value.getAttribute(name) ?? '');
  } else label = value === null || value === undefined ? '' : String(value);
  return label
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function textSize(text: string, fontSize: number): { w: number; h: number } {
  const lines = text.split('\n');
  const longest = Math.max(...lines.map((l) => l.length));
  return { w: longest * fontSize * 0.55, h: lines.length * fontSize * 1.2 };
}

/** Estimated label box of a vertex (draw.io labelPosition / verticalLabelPosition / align / verticalAlign). */
export function vertexLabelBox(b: Rect, style: Record<string, string>, text: string): Rect {
  const font = Number(style.fontSize) || 11;
  const t = textSize(text, font);
  const lp = style.labelPosition ?? 'center';
  const vlp = style.verticalLabelPosition ?? 'middle';
  const rx = lp === 'left' ? b.x - b.w : lp === 'right' ? b.x + b.w : b.x;
  const ry = vlp === 'top' ? b.y - b.h : vlp === 'bottom' ? b.y + b.h : b.y;
  const align = style.align ?? 'center';
  const valign = style.verticalAlign ?? 'middle';
  const pad = 2;
  // draw.io spacing keys move the text away from the side it is aligned to
  const sp = (k: string): number => Number(style[k]) || 0;
  const x = align === 'left' ? rx + pad + sp('spacingLeft') : align === 'right' ? rx + b.w - t.w - pad - sp('spacingRight') : rx + (b.w - t.w) / 2;
  const y = valign === 'top' ? ry + pad + sp('spacingTop') : valign === 'bottom' ? ry + b.h - t.h - pad - sp('spacingBottom') : ry + (b.h - t.h) / 2;
  return { x, y, w: t.w, h: t.h };
}

/** Point at `fraction` (0..1) of a polyline's length. */
function polylineAt(pts: Pt[], fraction: number): Pt {
  const lens = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  let rest = lens.reduce((a, b) => a + b, 0) * Math.max(0, Math.min(1, fraction));
  for (let i = 0; i < lens.length; i++) {
    if (rest <= lens[i] || i === lens.length - 1) {
      const f = lens[i] === 0 ? 0 : Math.min(1, rest / lens[i]);
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f };
    }
    rest -= lens[i];
  }
  return pts[0];
}

/** Where on an edge its label sits: draw.io relative geometry x (-1 source .. 1 target) and the offset point. */
export interface EdgeLabelPlace {
  x: number;
  offset: Pt;
}

/** Estimated label box of an edge (at its label position, verticalAlign moves it off the line). */
export function edgeLabelBox(pts: Pt[], style: Record<string, string>, text: string, place: EdgeLabelPlace = { x: 0, offset: { x: 0, y: 0 } }): Rect {
  const font = Number(style.fontSize) || 11;
  const t = textSize(text, font);
  const p = polylineAt(pts, (place.x + 1) / 2);
  const m = { x: p.x + place.offset.x, y: p.y + place.offset.y };
  const valign = style.verticalAlign ?? 'middle';
  const y = valign === 'bottom' ? m.y - t.h - 1 : valign === 'top' ? m.y + 1 : m.y - t.h / 2;
  return { x: m.x - t.w / 2, y, w: t.w, h: t.h };
}

function edgePlace(cell: Cell): EdgeLabelPlace {
  const g = cell.getGeometry();
  return { x: g?.relative ? Number(g.x) || 0 : 0, offset: { x: Number(g?.offset?.x) || 0, y: Number(g?.offset?.y) || 0 } };
}

/**
 * How much a label covers a shape (0 = not at all). A label written inside a bigger plain shape is
 * on purpose (text in a box, a note on a container); a railway symbol never hosts another object's
 * label, so a label inside a marker board or a balise group frame counts, and so does a label that
 * just touches one (the estimated boxes err by a pixel or two, the symbol strokes do not).
 */
export function labelCoversShape(label: Rect, shape: Rect, shapeKind: KindId | null): number {
  if (!shapeKind) return contains(shape, label) ? 0 : overlapArea(shrink(label, 0.5), shrink(shape, 0.5)) > 4 ? 1 : 0;
  return overlapArea(grow(label, 1.5), shape) > 0 ? 1 : 0;
}

function grow(r: Rect, by: number): Rect {
  return { x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by };
}

export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  // boxes that only touch (estimated label boxes are approximate) do not count
  return w > 2 && h > 2 ? w * h : 0;
}

export function contains(outer: Rect, inner: Rect, tol = 1): boolean {
  return inner.x >= outer.x - tol && inner.y >= outer.y - tol && inner.x + inner.w <= outer.x + outer.w + tol && inner.y + inner.h <= outer.y + outer.h + tol;
}

export function shrink(r: Rect, by: number): Rect {
  return { x: r.x + by, y: r.y + by, w: Math.max(0, r.w - 2 * by), h: Math.max(0, r.h - 2 * by) };
}

function segmentHitsRect(a: Pt, b: Pt, r: Rect): boolean {
  // Liang-Barsky clipping
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a.x - r.x) && clip(dx, r.x + r.w - a.x) && clip(-dy, a.y - r.y) && clip(dy, r.y + r.h - a.y) && t1 - t0 > 1e-9;
}

export function lineHitsRect(pts: Pt[], r: Rect): boolean {
  for (let i = 1; i < pts.length; i++) if (segmentHitsRect(pts[i - 1], pts[i], r)) return true;
  return false;
}

const r1 = (n: number): number => Math.round(n);

function nameOf(cell: Cell): string {
  const id = readAttr(cell, 'rdId');
  return id || String(cell.getId());
}

function isVisible(cell: Cell): boolean {
  for (let c: Cell | null = cell; c; c = c.getParent()) if (c.isVisible && !c.isVisible()) return false;
  return true;
}

/** Visual quality checks of the cells under `page` (default: the model root, i.e. the shown page). */
export function lintLayout(model: GraphDataModel, opts: LayoutLintOptions = {}): LayoutLintResult {
  const root = model.getRoot();
  const skip = new Set(opts.skip ?? []);
  const minSpacing = opts.minSpacing ?? 6;
  const units: Unit[] = [];
  const labels: Label[] = [];
  const lines: Line[] = [];
  if (!root) return { issues: [], counts: {}, total: 0, checked: { shapes: 0, labels: 0, lines: 0 } };

  const visit = (cell: Cell, family: Set<Cell>): void => {
    for (const child of cell.getChildren ? cell.getChildren() : []) {
      if (!isVisible(child)) continue;
      const style = styleOf(child);
      const kind = getCellKind(child);
      const text = displayedLabel(child);
      if (child.isEdge()) {
        const pts = edgePolyline(child);
        if (!pts || pts.length < 2) continue;
        const isTrack = kind !== null && LINE_KINDS.has(kind);
        lines.push({ cell: child, name: nameOf(child), pts, track: isTrack && kind !== 'route' });
        if (text && style.noLabel !== '1') labels.push({ owner: child, name: nameOf(child), box: edgeLabelBox(pts, style, text, edgePlace(child)), text });
        continue;
      }
      if (!child.isVertex()) continue;
      const b = absoluteBounds(child);
      if (!b) continue;
      const box = { x: b.x, y: b.y, w: b.width, h: b.height };
      // invisible helpers (PlantUML message / lifeline anchors: opacity=0, no text) are not drawn
      if (style.opacity === '0' && !text) continue;
      const isText = 'text' in style || style.shape === 'text';
      const isGroup = 'group' in style;
      const own = new Set(family);
      own.add(child);
      if (kind || !isGroup) {
        if (box.w > 0 && box.h > 0 && !(isText && !text)) units.push({ cell: child, name: nameOf(child), box, kind, text: isText, family: own });
      }
      if (text && style.noLabel !== '1') labels.push({ owner: child, name: nameOf(child), box: isText ? textBoxInside(box, style, text) : vertexLabelBox(box, style, text), text });
      // a railway symbol is one picture: its lamps / masts are not checked against each other
      if (!kind) visit(child, own);
      else for (const d of descendants(child)) own.add(d);
    }
  };
  for (const layer of root.getChildren()) {
    if (String(layer.getId()) === ROUTES_LAYER_ID || !isVisible(layer)) continue;
    visit(layer, new Set([layer]));
  }

  const issues: LayoutIssue[] = [];
  const counts: Partial<Record<LayoutRule, number>> = {};
  const seen = new Set<string>();
  const add = (rule: LayoutRule, message: string, cells: Cell[], at: Pt): void => {
    if (skip.has(rule)) return;
    const key = `${rule}|${cells.map((c) => String(c.getId())).sort().join(',')}`;
    if (seen.has(key)) return;
    seen.add(key);
    counts[rule] = (counts[rule] ?? 0) + 1;
    issues.push({ rule, message, ids: cells.map(nameOf), at: { x: r1(at.x), y: r1(at.y) } });
  };
  const related = (a: Cell, b: Cell): boolean => {
    for (let c: Cell | null = a; c; c = c.getParent()) if (c === b) return true;
    for (let c: Cell | null = b; c; c = c.getParent()) if (c === a) return true;
    return false;
  };
  const centre = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  const desc = (u: { name: string; kind?: KindId | null }): string => (u.kind ? `${u.kind} ${u.name}` : `shape ${u.name}`);

  // symbol-overlap
  const shapes = units.filter((u) => !u.text);
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const a = shapes[i];
      const b = shapes[j];
      if (related(a.cell, b.cell) || a.family.has(b.cell) || b.family.has(a.cell) || trainOver(a.cell, b.cell) || coupled(a.cell, b.cell)) continue;
      if (contains(a.box, b.box) || contains(b.box, a.box)) continue;
      const area = overlapArea(shrink(a.box, 1), shrink(b.box, 1));
      if (area <= 4) continue;
      add('symbol-overlap', `${desc(a)} and ${desc(b)} overlap`, [a.cell, b.cell], centre(a.box));
    }
  }

  // label-overlap (labels with labels, labels with other symbols)
  for (let i = 0; i < labels.length; i++) {
    const a = labels[i];
    const ab = shrink(a.box, 0.5);
    for (let j = i + 1; j < labels.length; j++) {
      const b = labels[j];
      // a train's ID over the ID of something it runs over is a collision (the train body over it is not)
      if (related(a.owner, b.owner) || coupled(a.owner, b.owner)) continue;
      if (overlapArea(ab, shrink(b.box, 0.5)) > 2) add('label-overlap', `label "${clip(a.text)}" (${a.name}) overlaps label "${clip(b.text)}" (${b.name})`, [a.owner, b.owner], centre(a.box));
      // min gap: IDs of the layout (section / axle counter / points / signal) and the overlay texts
      // must not touch either (they read as one word: "AC0TS0")
      else if (gapChecked(a.owner) && gapChecked(b.owner) && overlapArea(grow(a.box, MIN_LABEL_GAP / 2 + 1), grow(b.box, MIN_LABEL_GAP / 2 + 1)) > 0) add('label-overlap', `label "${clip(a.text)}" (${a.name}) touches label "${clip(b.text)}" (${b.name}): keep ${MIN_LABEL_GAP} units between them`, [a.owner, b.owner], centre(a.box));
    }
    for (const u of shapes) {
      if (related(a.owner, u.cell) || trainOver(a.owner, u.cell)) continue;
      if (labelCoversShape(a.box, u.box, u.kind) > 0) add('label-overlap', `label "${clip(a.text)}" (${a.name}) covers ${desc(u)}`, [a.owner, u.cell], centre(a.box));
      // an overlay text right against an overlay box (the DMI box, the chart frame)
      else if (inOverlay(a.owner) && inOverlay(u.cell) && !contains(u.box, a.box) && overlapArea(grow(a.box, MIN_LABEL_GAP + 2), u.box) > 0) add('label-overlap', `label "${clip(a.text)}" (${a.name}) touches ${desc(u)}`, [a.owner, u.cell], centre(a.box));
    }
  }

  // label-on-track
  const trackLines = lines.filter((l) => l.track);
  for (const l of labels) {
    for (const t of trackLines) {
      if (t.cell === l.owner || related(t.cell, l.owner) || getCellKind(l.owner) === 'train') continue;
      // a section label belongs above its own line, which lies on the track: the section line's own track is fine
      if (getCellKind(l.owner) === 'trackSection' && lineOnLine(l.owner, t.pts)) continue;
      if (lineHitsRect(t.pts, shrink(l.box, 1))) add('label-on-track', `label "${clip(l.text)}" (${l.name}) lies across ${getCellKind(t.cell) ?? 'line'} ${t.name}`, [l.owner, t.cell], centre(l.box));
    }
  }

  // off-page
  for (const u of units) if (u.box.x < -0.5 || u.box.y < -0.5) add('off-page', `${desc(u)} is outside the page (x ${r1(u.box.x)}, y ${r1(u.box.y)}): move the drawing to positive coordinates`, [u.cell], centre(u.box));
  for (const l of labels) if (l.box.x < -0.5 || l.box.y < -0.5) add('off-page', `label "${clip(l.text)}" (${l.name}) is outside the page`, [l.owner], centre(l.box));

  // not-on-track, too-close, non-standard-size
  const tracks = new Map<string, Pt[]>();
  for (const c of allCellsOf(root)) {
    if (getCellKind(c) !== 'track') continue;
    const id = readAttr(c, 'rdId');
    const pts = trackPolyline(c);
    if (id && pts) tracks.set(id.toUpperCase(), pts);
  }
  const byTrack = new Map<string, Array<{ u: Unit; along: number }>>();
  for (const u of shapes) {
    if (!u.kind) continue;
    const cls = symbolClassOf(u.kind, readAttr(u.cell, 'rdSignalType'));
    if (cls && cls !== 'train') {
      const want = normalisedSize(cls, { w: u.box.w, h: u.box.h });
      if (Math.abs(want.w - u.box.w) > 0.6 || Math.abs(want.h - u.box.h) > 0.6) {
        add('non-standard-size', `${desc(u)} is ${r1(u.box.w)}×${r1(u.box.h)}, the standard ${cls} box is ${want.w}×${want.h} (Arrange > Normalize Symbol Sizes)`, [u.cell], centre(u.box));
      }
    }
    if (!ON_TRACK.has(u.kind)) continue;
    const trackId = readAttr(u.cell, 'rdTrackId').toUpperCase();
    const line = trackId ? tracks.get(trackId) : undefined;
    if (!line) continue;
    const c = centre(u.box);
    const p = projectOnPolyline(c, line);
    // beside the track: within the symbol's own size plus a little
    const reach = Math.max(u.box.w, u.box.h) / 2 + 12;
    if (p.distance > reach) add('not-on-track', `${desc(u)} is ${r1(p.distance)} units away from its track ${trackId}`, [u.cell], c);
    else {
      const list = byTrack.get(trackId) ?? [];
      list.push({ u, along: p.along });
      byTrack.set(trackId, list);
    }
  }
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.along - b.along);
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      if (a.u.kind !== b.u.kind) continue;
      if (b.along - a.along < minSpacing && readAttr(a.u.cell, 'rdDirection') === readAttr(b.u.cell, 'rdDirection')) {
        add('too-close', `${desc(a.u)} and ${desc(b.u)} are only ${r1(b.along - a.along)} units apart on the track`, [a.u.cell, b.u.cell], centre(b.u.box));
      }
    }
  }

  // edge-through-symbol
  for (const l of lines) {
    // connectors only (an edge attached to a shape); free lines are drawing (overlay strokes, leaders)
    if (l.track || getCellKind(l.cell) || (!l.cell.getTerminal(true) && !l.cell.getTerminal(false))) continue;
    const ends = new Set<Cell>();
    for (const end of [l.cell.getTerminal(true), l.cell.getTerminal(false)]) for (let c: Cell | null = end; c; c = c.getParent()) ends.add(c);
    const a = l.pts[0];
    const z = l.pts[l.pts.length - 1];
    const trainEnd = [l.cell.getTerminal(true), l.cell.getTerminal(false)].find((t) => t && getCellKind(t) === 'train') ?? null;
    const endBoxes = shapes.filter((u) => u.cell === l.cell.getTerminal(true) || u.cell === l.cell.getTerminal(false)).map((u) => u.box);
    for (const u of shapes) {
      // a coupled vehicle is part of the end train's body (one consist)
      if (ends.has(u.cell) || related(u.cell, l.cell) || (trainEnd && coupled(u.cell, trainEnd))) continue;
      // a connector reaching its end shape crosses what that shape lies on (a train over a balise group)
      if (endBoxes.some((e) => overlapArea(e, u.box) > 0)) continue;
      const inner = shrink(u.box, 2);
      // a link to a train on its track line meets the track symbols next to the train just before its end
      if (trainEnd && u.kind && UNDER_TRAIN.has(u.kind) && !lineHitsRect(trimEnd(l.pts, trainEnd, 30), inner)) continue;
      // an end point inside the shape is a loose end drawn onto it, not a crossing
      if (inside(a, inner) || inside(z, inner)) continue;
      if (lineHitsRect(l.pts, inner)) add('edge-through-symbol', `connector ${l.name} runs through ${desc(u)}`, [l.cell, u.cell], centre(u.box));
    }
  }

  // label-crossed
  for (const l of lines) {
    if (l.track || getCellKind(l.cell) || styleOf(l.cell).dashPattern === '1 3') continue;
    const ends = [l.cell.getTerminal(true), l.cell.getTerminal(false)].filter((c): c is Cell => !!c);
    const toTrain = ends.find((e) => getCellKind(e) === 'train');
    // a link coming down onto a train ends on the train's top edge: only that last bit (inside the
    // train's own picture) may touch the IDs written just above the track; a drop through a section /
    // axle counter ID next to the train is a crossing (radioWaypoints picks a free drop point)
    const nearTrain = toTrain ? clipAtTrain(l.pts, [toTrain, ...shapes.filter((u) => coupled(u.cell, toTrain)).map((u) => u.cell)]) : null;
    for (const lab of labels) {
      // a train's ID ("TR1 ▶") counts too, also the one of the train the link comes down onto
      const trainLabel = getCellKind(lab.owner) === 'train';
      if (lab.owner === l.cell || related(lab.owner, l.cell) || (!trainLabel && ends.some((e) => related(e, lab.owner)))) continue;
      // one composed diagram (a UML group: lifelines cross the message texts by design)
      const top = topOf(l.cell);
      if (top !== l.cell && top === topOf(lab.owner)) continue;
      // the part of the link inside the train's own picture is its end, not a crossing
      const pts = nearTrain ?? l.pts;
      if (lineHitsRect(pts, shrink(lab.box, 1))) add('label-crossed', `${l.cell.getTerminal(true) || l.cell.getTerminal(false) ? 'connector' : 'line'} ${l.name} runs through label "${clip(lab.text)}" (${lab.name})`, [l.cell, lab.owner], centre(lab.box));
    }
  }

  // ma-label (ETCS overlay)
  for (const issue of maLabelIssues(root)) add('ma-label', issue.message, issue.cells, issue.at);

  const max = opts.maxIssues ?? 200;
  return { issues: issues.slice(0, max), counts, total: issues.length, checked: { shapes: shapes.length, labels: labels.length, lines: lines.length } };
}

/** Layer of the ETCS on-board overlay (src/ai/etcs-overlay-tool.ts ETCS_OVERLAY_LAYER_ID). */
export const ETCS_OVERLAY_LAYER = 'rd-etcs-overlay';

/**
 * The overlay's MA text must stay between the train front and the SvL marker: the MA arrow (the
 * edge with a block end arrow) gives the travel direction, the "SvL" text (else the "EoA" text) the
 * limit. Overlays drawn before an SvL existed (no MA) have nothing to check.
 */
function maLabelIssues(root: Cell): Array<{ message: string; cells: Cell[]; at: Pt }> {
  const layer = root.getChildren().find((l) => String(l.getId()) === ETCS_OVERLAY_LAYER);
  if (!layer) return [];
  const kids = layer.getChildren();
  const texts = kids.filter((c) => c.isVertex()).map((c) => ({ cell: c, text: displayedLabel(c), b: absoluteBounds(c) }));
  const ma = texts.find((t) => /^MA\s*(→|->)|(←|<-)\s*MA$/.test(t.text));
  const arrow = kids.find((c) => c.isEdge() && styleOf(c).endArrow === 'block');
  const pts = arrow ? edgePolyline(arrow) : null;
  if (!ma?.b || !pts || pts.length < 2) return [];
  const dir = Math.sign(pts[pts.length - 1].x - pts[0].x) || 1;
  const svl = texts.find((t) => t.text === 'SvL');
  const eoa = texts.find((t) => t.text === 'EoA');
  // SvL text: 3 units right of its marker; EoA text: right-aligned, ending 2 units before its marker
  const limit = svl?.b ? svl.b.x - 3 : eoa?.b ? eoa.b.x + eoa.b.width + 2 : null;
  if (limit === null) return [];
  const box = textBoxInside({ x: ma.b.x, y: ma.b.y, w: ma.b.width, h: ma.b.height }, styleOf(ma.cell), ma.text);
  const beyond = dir > 0 ? box.x + box.w - limit : limit - box.x;
  if (beyond <= 2) return [];
  return [{ message: `ETCS overlay: the text "${clip(ma.text)}" reaches ${Math.round(beyond)} units beyond the ${svl ? 'SvL' : 'EoA'} marker (write it between the train front and the SvL)`, cells: [ma.cell], at: { x: box.x + box.w / 2, y: box.y + box.h / 2 } }];
}

/** A link to a train up to where it meets the body of the train (or its consist; the far end kept). */
function clipAtTrain(pts: Pt[], consist: Cell[]): Pt[] {
  const b = absoluteBounds(consist[0]);
  if (!b) return pts;
  const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  // the consist's body (the train and the vehicles coupled to it)
  let box = { x: b.x, y: b.y, w: b.width, h: b.height };
  for (const v of consist.slice(1)) {
    const vb = absoluteBounds(v);
    if (!vb) continue;
    const x = Math.min(box.x, vb.x);
    const y = Math.min(box.y, vb.y);
    box = { x, y, w: Math.max(box.x + box.w, vb.x + vb.width) - x, h: Math.max(box.y + box.h, vb.y + vb.height) - y };
  }
  const line = Math.hypot(pts[0].x - c.x, pts[0].y - c.y) < Math.hypot(pts[pts.length - 1].x - c.x, pts[pts.length - 1].y - c.y) ? [...pts].reverse() : pts;
  const out = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const z = line[i];
    if (!segmentHitsRect(a, z, box)) {
      out.push(z);
      continue;
    }
    // first point of the segment inside the box (bisection on the segment)
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 20; k++) {
      const m = (lo + hi) / 2;
      if (segmentHitsRect(a, { x: a.x + (z.x - a.x) * m, y: a.y + (z.y - a.y) * m }, box)) hi = m;
      else lo = m;
    }
    out.push({ x: a.x + (z.x - a.x) * lo, y: a.y + (z.y - a.y) * lo });
    break;
  }
  return out.length > 1 ? out : [line[0], line[0]];
}

/** The polyline without its last `by` units at the end attached to `end` (the other end kept). */
function trimEnd(pts: Pt[], end: Cell, by: number): Pt[] {
  const b = absoluteBounds(end);
  const c = b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : pts[pts.length - 1];
  const atStart = Math.hypot(pts[0].x - c.x, pts[0].y - c.y) < Math.hypot(pts[pts.length - 1].x - c.x, pts[pts.length - 1].y - c.y);
  const line = atStart ? [...pts].reverse() : pts;
  const out = [line[0]];
  let rest = line.slice(1).reduce((a, p, i) => a + Math.hypot(p.x - line[i].x, p.y - line[i].y), 0) - by;
  for (let i = 1; i < line.length && rest > 0; i++) {
    const len = Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
    if (len >= rest) {
      const f = rest / (len || 1);
      out.push({ x: line[i - 1].x + (line[i].x - line[i - 1].x) * f, y: line[i - 1].y + (line[i].y - line[i - 1].y) * f });
      break;
    }
    out.push(line[i]);
    rest -= len;
  }
  return out.length > 1 ? out : [line[0], line[0]];
}

/** The ancestor of `cell` directly under its layer (the cell itself for a top cell). */
function topOf(cell: Cell): Cell {
  let c = cell;
  while (c.getParent()?.getParent()?.getParent()) c = c.getParent()!;
  return c;
}

function inside(p: Pt, r: Rect): boolean {
  return p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
}

export function textBoxInside(box: Rect, style: Record<string, string>, text: string): Rect {
  // a text shape: the text in its own box (align / verticalAlign inside the box)
  const t = vertexLabelBox(box, { ...style, labelPosition: 'center', verticalLabelPosition: 'middle' }, text);
  return { x: Math.max(box.x, t.x), y: Math.max(box.y, t.y), w: Math.min(box.w, t.w), h: Math.min(box.h, t.h) };
}

export function lineOnLine(cell: Cell, track: Pt[]): boolean {
  const pts = edgePolyline(cell);
  if (!pts) return false;
  return pts.every((p) => projectOnPolyline(p, track).distance < 3);
}

function descendants(cell: Cell): Cell[] {
  const out: Cell[] = [];
  const stack = [...(cell.getChildren ? cell.getChildren() : [])];
  while (stack.length) {
    const c = stack.pop()!;
    out.push(c);
    stack.push(...(c.getChildren ? c.getChildren() : []));
  }
  return out;
}

function allCellsOf(root: Cell): Cell[] {
  return descendants(root);
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ');
  return one.length > 30 ? `${one.slice(0, 29)}…` : one;
}
