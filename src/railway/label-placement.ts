/**
 * @file label-placement.ts
 * @brief Label placement of generated schematics (Railway Script build): the IDs whose place is
 *        free to choose (track sections, axle counters, joints, balise groups, points, level
 *        crossings, buffer stops; signals keep theirs, away from the track, unless it is taken) move
 *        to the first candidate place that is clear of the symbols, the fixed labels (trains, RBCs,
 *        ...), the labels already placed and the track lines.
 *        Label boxes are the same estimates as the visual check (layout-lint.ts), so what it places
 *        clear, check_layout finds clear. Pure model code (no view): runs headless too.
 */
import type { Cell, GraphDataModel } from '@maxgraph/core';
import { Point } from '@maxgraph/core';
import type { Geometry } from '@maxgraph/core';
import type { KindId } from './catalogue';
import { absoluteBounds, edgePolyline } from './geometry';
import type { Pt } from './geometry';
import { MIN_LABEL_GAP, contains, displayedLabel, edgeLabelBox, labelCoversShape, lineHitsRect, lineOnLine, overlapArea, shrink, styleOf, vertexLabelBox } from './layout-lint';
import type { Rect } from './layout-lint';
import { getCellKind } from './object-data';

/** Style keys / edge label place of one candidate. */
interface Candidate {
  style?: Record<string, string>;
  /** Edges: relative x (-1..1) and offset. */
  x?: number;
  offset?: Pt;
}

const place = (labelPosition: string, verticalLabelPosition: string, align: string, verticalAlign: string, lift = 0): Record<string, string> => ({
  labelPosition,
  verticalLabelPosition,
  align,
  verticalAlign,
  spacingTop: verticalAlign === 'top' ? String(lift) : '0',
  spacingBottom: verticalAlign === 'bottom' ? String(lift) : '0',
  spacingLeft: '0',
  spacingRight: '0',
});
/** Lift of a raised label: clear of a balise group frame around the track (half height 12). */
const LIFT = 8;
/** Side spacing of a label pushed past a wider symbol on the same km (marker board half width 15 - axle counter half width 6 + 3). */
const FAR = 12;
const VERTEX_PLACES: Record<string, Record<string, string>> = {
  rightTop: place('right', 'top', 'left', 'bottom'),
  leftTop: place('left', 'top', 'right', 'bottom'),
  rightBottom: place('right', 'bottom', 'left', 'top'),
  leftBottom: place('left', 'bottom', 'right', 'top'),
  top: place('center', 'top', 'center', 'bottom'),
  bottom: place('center', 'bottom', 'center', 'top'),
  rightTopHigh: place('right', 'top', 'left', 'bottom', LIFT),
  leftTopHigh: place('left', 'top', 'right', 'bottom', LIFT),
  rightBottomLow: place('right', 'bottom', 'left', 'top', LIFT),
  leftBottomLow: place('left', 'bottom', 'right', 'top', LIFT),
  topHigh: place('center', 'top', 'center', 'bottom', LIFT),
  bottomLow: place('center', 'bottom', 'center', 'top', LIFT),
  right: place('right', 'middle', 'left', 'middle'),
  left: place('left', 'middle', 'right', 'middle'),
  // beside a wider symbol standing on the same km (an axle counter under a marker board of the other
  // direction): out past the symbol's side
  rightTopFar: { ...place('right', 'top', 'left', 'bottom'), spacingLeft: String(FAR) },
  leftTopFar: { ...place('left', 'top', 'right', 'bottom'), spacingRight: String(FAR) },
  rightBottomFar: { ...place('right', 'bottom', 'left', 'top'), spacingLeft: String(FAR) },
  leftBottomFar: { ...place('left', 'bottom', 'right', 'top'), spacingRight: String(FAR) },
};

/**
 * A train's ID and arrow: above its pictogram (the generated place), beside it, higher, below. The
 * pictogram stands on the track line (train-symbol.ts): a label below it clears the line and a
 * balise group frame (half height 12).
 */
const TRAIN_LIFT = 1;
const TRAIN_BELOW = 11;
const TRAIN_PLACES: Array<Record<string, string>> = [
  place('center', 'top', 'center', 'bottom', TRAIN_LIFT),
  place('right', 'top', 'left', 'bottom', TRAIN_LIFT),
  place('left', 'top', 'right', 'bottom', TRAIN_LIFT),
  place('center', 'top', 'center', 'bottom', TRAIN_LIFT + 14),
  place('center', 'bottom', 'center', 'top', TRAIN_BELOW),
  place('right', 'bottom', 'left', 'top', TRAIN_BELOW),
  place('left', 'bottom', 'right', 'top', TRAIN_BELOW),
  place('center', 'top', 'center', 'bottom', TRAIN_LIFT + 28),
];

function vertexCandidates(kind: KindId, current: Record<string, string>): Candidate[] {
  // a train: the generated place first (back there once it is free again), then the others
  if (kind === 'train') return TRAIN_PLACES.map((st) => ({ style: st }));
  const order: string[] =
    kind === 'signal'
      ? current.verticalLabelPosition === 'top'
        ? ['topHigh', 'right', 'left']
        : ['bottomLow', 'right', 'left']
      : kind === 'baliseGroup'
      ? ['bottom', 'top', 'rightBottom', 'leftBottom', 'rightTop', 'leftTop', 'bottomLow', 'topHigh']
      : kind === 'levelCrossing'
        ? ['rightTop', 'leftTop', 'rightBottom', 'leftBottom', 'rightTopHigh', 'leftTopHigh']
        : ['rightTop', 'leftTop', 'rightBottom', 'leftBottom', 'top', 'bottom', 'rightTopHigh', 'leftTopHigh', 'rightBottomLow', 'leftBottomLow', 'topHigh', 'bottomLow', 'rightTopFar', 'leftTopFar', 'rightBottomFar', 'leftBottomFar'];
  // the generated place first (it is the convention), then the others
  const out: Candidate[] = [{ style: {} }];
  for (const name of order) {
    const st = VERTEX_PLACES[name]!;
    if (Object.entries(st).every(([k, v]) => (current[k] ?? '') === v)) continue;
    out.push({ style: st });
  }
  return out;
}

function sectionCandidates(): Candidate[] {
  const out: Candidate[] = [];
  for (const dy of [0, 1]) {
    for (const x of [0, -0.4, 0.4, -0.7, 0.7]) {
      out.push({ x, offset: { x: 0, y: 0 }, style: { verticalAlign: dy === 0 ? 'bottom' : 'top' } });
    }
  }
  // further from the line: over the signal row
  for (const x of [0, -0.5, 0.5]) {
    out.push({ x, offset: { x: 0, y: -24 }, style: { verticalAlign: 'bottom' } });
    out.push({ x, offset: { x: 0, y: 24 }, style: { verticalAlign: 'top' } });
  }
  // a short section between two close detection points: beside it along the line, or above the signal labels
  for (const sx of [-22, 22, -36, 36]) {
    out.push({ x: 0, offset: { x: sx, y: 0 }, style: { verticalAlign: 'bottom' } });
    out.push({ x: 0, offset: { x: sx, y: 0 }, style: { verticalAlign: 'top' } });
  }
  out.push({ x: 0, offset: { x: 0, y: -38 }, style: { verticalAlign: 'bottom' } });
  out.push({ x: 0, offset: { x: 0, y: 38 }, style: { verticalAlign: 'top' } });
  return out;
}

function pointsCandidates(g: Geometry | null): Candidate[] {
  const ox = Number(g?.offset?.x) || 12;
  const oy = Number(g?.offset?.y) || -11;
  const sx = Math.sign(ox) || 1;
  const sy = Math.sign(oy) || -1;
  const out: Candidate[] = [];
  for (const [fx, fy] of [
    [1, 1],
    [2, 1],
    [-1, 1],
    [0, 1.4],
    [-2, 1],
    [1, 2],
    [-1, 2],
  ]) {
    out.push({ x: -1, offset: { x: sx * 12 * fx, y: sy * 11 * fy } });
  }
  return out;
}

const MOVABLE: ReadonlySet<KindId> = new Set(['signal', 'trackSection', 'axleCounter', 'insulatedJoint', 'baliseGroup', 'points', 'levelCrossing', 'bufferStop']);
const LINE_KINDS: ReadonlySet<KindId> = new Set(['track', 'points']);

interface Obstacle {
  cell: Cell;
  box: Rect;
}

function family(a: Cell, b: Cell): boolean {
  for (let c: Cell | null = a; c; c = c.getParent()) if (c === b) return true;
  for (let c: Cell | null = b; c; c = c.getParent()) if (c === a) return true;
  return false;
}

function withStyle(base: Record<string, string>, keys: Record<string, string> | undefined): Record<string, string> {
  return keys ? { ...base, ...keys } : base;
}

function writeStyle(model: GraphDataModel, cell: Cell, keys: Record<string, string>): void {
  const raw = cell.getStyle() as unknown;
  if (typeof raw === 'string') {
    let s = raw;
    for (const [k, v] of Object.entries(keys)) {
      const re = new RegExp(`(^|;)${k}=[^;]*`);
      s = re.test(s) ? s.replace(re, `$1${k}=${v}`) : `${s.replace(/;?$/, ';')}${k}=${v};`;
    }
    model.setStyle(cell, s as never);
  } else {
    model.setStyle(cell, { ...((raw as Record<string, unknown>) ?? {}), ...keys } as never);
  }
}

/**
 * Moves the movable labels of `model` (generated cells of the given layer children) to clear
 * places. Changes go through the model (call inside an update, or on a scratch model). `only`:
 * just these cells move (e.g. the trains after a move: "TR1 ▶" off a border board's label), all
 * other labels stay as they are.
 */
export function placeLabels(model: GraphDataModel, only?: ReadonlySet<Cell>): number {
  const root = model.getRoot();
  if (!root) return 0;
  const cells: Cell[] = [];
  for (const layer of root.getChildren()) for (const c of layer.getChildren()) cells.push(c);
  const shapes: Obstacle[] = [];
  const fixedLabels: Obstacle[] = [];
  const lines: Array<{ cell: Cell; pts: Pt[] }> = [];
  const movable: Cell[] = [];
  for (const c of cells) {
    const kind = getCellKind(c);
    if (kind === 'route') continue;
    const style = styleOf(c);
    const text = displayedLabel(c);
    if (c.isEdge()) {
      const pts = edgePolyline(c);
      if (!pts || pts.length < 2) continue;
      if (kind && LINE_KINDS.has(kind)) lines.push({ cell: c, pts });
      if (text && kind && (only ? only.has(c) : MOVABLE.has(kind))) movable.push(c);
      else if (text) fixedLabels.push({ cell: c, box: edgeLabelBox(pts, style, text) });
      continue;
    }
    const b = absoluteBounds(c);
    if (!b) continue;
    const box = { x: b.x, y: b.y, w: b.width, h: b.height };
    if (box.w > 0 && box.h > 0 && !('text' in style)) shapes.push({ cell: c, box });
    if (!text) continue;
    if (kind && (only ? only.has(c) : MOVABLE.has(kind))) movable.push(c);
    else fixedLabels.push({ cell: c, box: vertexLabelBox(box, style, text) });
  }
  const placed: Obstacle[] = [];
  const x0 = (c: Cell): number => {
    if (c.isEdge()) return edgePolyline(c)?.[0]?.x ?? 0;
    return absoluteBounds(c)?.x ?? 0;
  };
  // signals first (their ID keeps its conventional place unless that is taken), then the symbols'
  // IDs along the line, then the section IDs (the freest to move: they go round the others)
  const rank = (c: Cell): number => (getCellKind(c) === 'signal' ? 0 : c.isEdge() ? 2 : 1);
  movable.sort((a, b) => rank(a) - rank(b) || x0(a) - x0(b));
  let moved = 0;
  for (const cell of movable) {
    const kind = getCellKind(cell)!;
    const style = styleOf(cell);
    const text = displayedLabel(cell);
    const g = cell.getGeometry();
    let pts: Pt[] | null = null;
    let own: Rect | null = null;
    let cands: Candidate[];
    if (cell.isEdge()) {
      pts = edgePolyline(cell);
      if (!pts) continue;
      cands = kind === 'points' ? pointsCandidates(g) : sectionCandidates();
      // the current place first
      cands.unshift({ x: g?.relative ? Number(g.x) || 0 : 0, offset: { x: Number(g?.offset?.x) || 0, y: Number(g?.offset?.y) || 0 }, style: {} });
    } else {
      const b = absoluteBounds(cell);
      if (!b) continue;
      own = { x: b.x, y: b.y, w: b.width, h: b.height };
      cands = vertexCandidates(kind, style);
    }
    const boxOf = (cand: Candidate): Rect => {
      const st = withStyle(style, cand.style);
      return cell.isEdge() ? edgeLabelBox(pts!, st, text, { x: cand.x ?? 0, offset: cand.offset ?? { x: 0, y: 0 } }) : vertexLabelBox(own!, st, text);
    };
    // only what lies near this cell's candidate places
    const boxes = cands.map(boxOf);
    const area = boxes.reduce((r, b) => ({ x0: Math.min(r.x0, b.x), y0: Math.min(r.y0, b.y), x1: Math.max(r.x1, b.x + b.w), y1: Math.max(r.y1, b.y + b.h) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    // (and what lies just beside them: the min gap between IDs)
    const m = MIN_LABEL_GAP + 2;
    const nearBox = (b: Rect): boolean => b.x < area.x1 + m && b.x + b.w > area.x0 - m && b.y < area.y1 + m && b.y + b.h > area.y0 - m;
    const nearShapes = shapes.filter((o) => o.cell !== cell && !family(o.cell, cell) && nearBox(o.box));
    const nearLabels = [...fixedLabels, ...placed].filter((o) => !family(o.cell, cell) && nearBox(o.box));
    const nearLines = lines.filter((l) => l.cell !== cell && l.pts.some((p, i) => i > 0 && Math.min(p.x, l.pts[i - 1].x) < area.x1 && Math.max(p.x, l.pts[i - 1].x) > area.x0) && !(kind === 'trackSection' && lineOnLine(cell, l.pts)));
    const score = (box: Rect): number => {
      let s = 0;
      const lb = shrink(box, 0.5);
      for (const o of nearShapes) {
        const k = getCellKind(o.cell);
        if (!k && contains(o.box, box)) continue;
        // a railway symbol never hosts another object's label (inside it or touching it counts)
        s += k ? overlapArea(lb, shrink(o.box, 0.5)) + (labelCoversShape(box, o.box, k) ? 50 : 0) : overlapArea(lb, shrink(o.box, 0.5));
      }
      for (const o of nearLabels) {
        const a = overlapArea(lb, shrink(o.box, 0.5));
        // touching IDs read as one word ("TSWW1"): a small cost, as check_layout's min gap
        s += a > 0 ? a : overlapArea(shrink(box, -(MIN_LABEL_GAP / 2 + 1)), shrink(o.box, -(MIN_LABEL_GAP / 2 + 1))) > 0 ? 5 : 0;
      }
      for (const l of nearLines) if (lineHitsRect(l.pts, shrink(box, 1))) s += 300;
      if (box.x < -0.5 || box.y < -0.5) s += 1000;
      return s;
    };
    let best = 0;
    let bestScore = Infinity;
    cands.forEach((_cand, i) => {
      const sc = score(boxes[i]) + i * 0.01;
      if (sc < bestScore - 1e-9) {
        bestScore = sc;
        best = i;
      }
    });
    const chosen = cands[best];
    // a train's candidates are absolute places: write the chosen one when it differs from the current
    const trainChange = kind === 'train' && Object.entries(chosen.style ?? {}).some(([k, v]) => (style[k] ?? (k.startsWith('spacing') ? '0' : '')) !== v);
    if (trainChange) {
      moved++;
      writeStyle(model, cell, chosen.style!);
    } else if (kind !== 'train' && best !== 0) {
      moved++;
      if (chosen.style && Object.keys(chosen.style).length) writeStyle(model, cell, chosen.style);
      if (cell.isEdge() && g) {
        const ng = g.clone();
        ng.x = chosen.x ?? 0;
        ng.offset = new Point(chosen.offset?.x ?? 0, chosen.offset?.y ?? 0);
        model.setGeometry(cell, ng);
      }
    }
    placed.push({ cell, box: boxes[best] });
  }
  return moved;
}

/**
 * The movable IDs (sections, axle counters, points...) whose label lies under one of `cells` (a
 * train that moved onto them) or in one of the boxes `also` (where a train stood: an ID it pushed
 * aside goes back to a clear place once the train has left): placeLabels moves them clear together
 * with the trains' own IDs.
 */
export function labelsCoveredBy(model: GraphDataModel, cells: readonly Cell[], also: readonly Rect[] = []): Set<Cell> {
  const out = new Set<Cell>();
  const boxes = [
    ...cells.flatMap((c) => {
      const b = absoluteBounds(c);
      return b ? [shrink({ x: b.x, y: b.y, w: b.width, h: b.height }, 0.5)] : [];
    }),
    ...also.map((b) => shrink(b, 0.5)),
  ];
  const root = model.getRoot();
  if (!root || boxes.length === 0) return out;
  for (const layer of root.getChildren()) {
    for (const c of layer.getChildren()) {
      const kind = getCellKind(c);
      const text = displayedLabel(c);
      if (!kind || !MOVABLE.has(kind) || !text || cells.includes(c)) continue;
      let box: Rect | null = null;
      if (c.isEdge()) {
        const pts = edgePolyline(c);
        const g = c.getGeometry();
        if (pts && pts.length >= 2) box = edgeLabelBox(pts, styleOf(c), text, { x: g?.relative ? Number(g.x) || 0 : 0, offset: { x: Number(g?.offset?.x) || 0, y: Number(g?.offset?.y) || 0 } });
      } else {
        const b = absoluteBounds(c);
        if (b) box = vertexLabelBox({ x: b.x, y: b.y, w: b.width, h: b.height }, styleOf(c), text);
      }
      if (box && boxes.some((t) => overlapArea(shrink(box!, 0.5), t) > 0)) out.add(c);
    }
  }
  return out;
}
