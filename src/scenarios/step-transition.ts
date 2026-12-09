/**
 * @file step-transition.ts
 * @brief The animated change from one scenario step to the next in the scenario view: the cells both
 *        steps have (matched by id) glide from their old geometry to the new one — a train runs to its new
 *        place, the ETCS overlay's front, MA arrow, EoA / SvL markers and texts follow it — and the braking
 *        curves of the overlay (`rd-etcs-overlay-curve-*`) are drawn between their old and new extent: the
 *        start follows the train front, a longer or new MA draws the curve on to the new EoA, a shorter one
 *        takes it back. Cells only in the new step appear at once.
 *
 * It only changes the scenario view's own model (a throw-away copy of the step: no undo, never saved) and
 * always ends on the step's exact geometry: `finish()` jumps to the end (the next step shown, the view
 * closed). Pure geometry maths are exported for tests.
 */
import { Point } from '@maxgraph/core';
import type { Cell, Geometry, Graph, GraphDataModel } from '@maxgraph/core';

export interface Pt {
  x: number;
  y: number;
}

/** The overlay's braking curve cells (etcs-overlay-tool.ts role `curve-<id>`). */
const CURVE_ID = /^rd-etcs-overlay-curve-/;
/** Overlay cells of drawings made before the ids named what a cell shows: the n-th cell may be another thing in the next step. */
const LEGACY_OVERLAY_ID = /^rd-etcs-overlay-\d+$/;
/** Most cells animated at once (a huge drawing changes at once instead). */
const MAX_ANIMATED = 400;

interface Before {
  geometry: Geometry;
  parentId: string | null;
}

/** The geometries of the model's cells by id, taken before the next step replaces them. */
export function captureGeometries(model: GraphDataModel): Map<string, Before> {
  const out = new Map<string, Before>();
  for (const [id, cell] of Object.entries(model.cells ?? {})) {
    const g = cell.getGeometry();
    if (g) out.set(id, { geometry: g.clone(), parentId: cell.getParent()?.getId() ?? null });
  }
  return out;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const lerpPt = (a: Pt, b: Pt, t: number): Pt => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });

/** The polyline of an edge geometry (source point, waypoints, target point); null without both ends. */
export function edgePoints(g: Geometry): Pt[] | null {
  const a = g.getTerminalPoint(true);
  const b = g.getTerminalPoint(false);
  if (!a || !b) return null;
  return [a, ...(g.points ?? []), b].map((p) => ({ x: p.x, y: p.y }));
}

function setEdgePoints(g: Geometry, pts: Pt[]): void {
  g.setTerminalPoint(new Point(pts[0].x, pts[0].y), true);
  g.setTerminalPoint(new Point(pts[pts.length - 1].x, pts[pts.length - 1].y), false);
  g.points = pts.slice(1, -1).map((p) => new Point(p.x, p.y));
}

/** `pts` (ordered along x, either way) cut to x in [lo, hi], the ends interpolated on the cut. */
export function clipPolyline(pts: readonly Pt[], lo: number, hi: number): Pt[] {
  if (pts.length === 0 || hi < lo) return [];
  const out: Pt[] = [];
  const at = (a: Pt, b: Pt, x: number): Pt => ({ x, y: b.x === a.x ? a.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x) });
  const inside = (p: Pt): boolean => p.x >= lo - 1e-9 && p.x <= hi + 1e-9;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0) {
      const q = pts[i - 1];
      // the segment crosses a cut: add the point on it (in the direction of travel)
      const cuts = [lo, hi].filter((x) => (q.x - x) * (p.x - x) < 0).sort((a, b) => (p.x >= q.x ? a - b : b - a));
      for (const x of cuts) out.push(at(q, p, x));
    }
    if (inside(p)) out.push({ ...p });
  }
  return out;
}

/**
 * The curve between its old and new form at time t (0..1): the extent moves from the old one to the new
 * one (start with the train front, end with the EoA); the shape is the new curve where the MA grew or
 * stayed, the old one where it shrank (it is taken back), the old curve's part in rear of the new start
 * (the bit the train runs over during the move). `before` null: a new curve, drawn from its start.
 */
export function curveAt(before: readonly Pt[] | null, after: readonly Pt[], t: number): Pt[] {
  if (after.length < 2) return [...after];
  const ext = (pts: readonly Pt[]): [number, number] => [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x))];
  const [nLo, nHi] = ext(after);
  const start = after[0].x;
  const old = before && before.length >= 2 ? before : null;
  const [oLo, oHi] = old ? ext(old) : [start, start];
  const lo = lerp(oLo, nLo, t);
  const hi = lerp(oHi, nHi, t);
  // the shape: the new curve, extended by the old one where it reaches beyond it
  const asc = after[after.length - 1].x >= after[0].x;
  const beyond = (p: Pt): boolean => p.x < nLo - 1e-9 || p.x > nHi + 1e-9;
  const merged = [...(old ? old.filter(beyond) : []), ...after].sort((a, b) => (asc ? a.x - b.x : b.x - a.x));
  return clipPolyline(merged, lo, hi);
}

function animatable(before: Before, cell: Cell): boolean {
  const g = cell.getGeometry();
  if (!g || (cell.getParent()?.getId() ?? null) !== before.parentId) return false;
  const b = before.geometry;
  if (cell.isEdge()) {
    const p = edgePoints(b);
    const q = edgePoints(g);
    if (!p || !q) return false;
    if (CURVE_ID.test(String(cell.getId()))) return p.length !== q.length || p.some((pt, i) => pt.x !== q[i].x || pt.y !== q[i].y);
    return p.length === q.length && p.some((pt, i) => pt.x !== q[i].x || pt.y !== q[i].y);
  }
  return b.x !== g.x || b.y !== g.y || b.width !== g.width || b.height !== g.height;
}

interface Track {
  cell: Cell;
  final: Geometry;
  frame(t: number): Geometry;
}

/** What to move between the captured step and the model's (new) step; empty when nothing moves. */
export function planTransition(model: GraphDataModel, before: Map<string, Before>): Track[] {
  const tracks: Track[] = [];
  for (const [id, cell] of Object.entries(model.cells ?? {})) {
    const final = cell.getGeometry();
    if (!final) continue;
    if (LEGACY_OVERLAY_ID.test(id)) continue;
    const prev = before.get(id);
    const curve = cell.isEdge() && CURVE_ID.test(id);
    if (!prev) {
      // a new braking curve (a new MA) is drawn from the train front on
      const pts = curve ? edgePoints(final) : null;
      if (pts) tracks.push({ cell, final: final.clone(), frame: (t) => withPoints(final, curveAt(null, pts, t)) });
      continue;
    }
    if (!animatable(prev, cell)) continue;
    const b = prev.geometry;
    if (cell.isEdge()) {
      const p = edgePoints(b)!;
      const q = edgePoints(final)!;
      tracks.push({ cell, final: final.clone(), frame: curve ? (t) => withPoints(final, curveAt(p, q, t)) : (t) => withPoints(final, q.map((pt, i) => lerpPt(p[i], pt, t))) });
    } else {
      tracks.push({
        cell,
        final: final.clone(),
        frame: (t) => {
          const g = final.clone();
          g.x = lerp(b.x, final.x, t);
          g.y = lerp(b.y, final.y, t);
          g.width = lerp(b.width, final.width, t);
          g.height = lerp(b.height, final.height, t);
          return g;
        },
      });
    }
    if (tracks.length > MAX_ANIMATED) return [];
  }
  return tracks;
}

function withPoints(final: Geometry, pts: Pt[]): Geometry {
  const g = final.clone();
  // fewer than two points: a degenerate line at its start (invisible at t = 0)
  const line = pts.length >= 2 ? pts : pts.length === 1 ? [pts[0], pts[0]] : null;
  if (line) setEdgePoints(g, line);
  return g;
}

const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export interface StepTransition {
  /** How many cells move. */
  readonly cells: number;
  /** Settles when the transition ended (or was finished early). */
  readonly done: Promise<void>;
  /** Jumps to the end (the step's exact geometry). */
  finish(): void;
}

/**
 * Animates `graph` (already showing the new step) from the `before` geometries to its own, over
 * `durationMs`. Returns null when nothing moves.
 */
export function startTransition(graph: Graph, before: Map<string, Before>, durationMs: number): StepTransition | null {
  const model = graph.getDataModel();
  const tracks = planTransition(model, before);
  if (tracks.length === 0 || durationMs <= 0 || typeof requestAnimationFrame !== 'function') return null;
  let frame = 0;
  let finished = false;
  let resolve: () => void = () => undefined;
  const done = new Promise<void>((r) => (resolve = r));
  const apply = (t: number): void => {
    model.beginUpdate();
    try {
      for (const tr of tracks) if (model.contains(tr.cell)) model.setGeometry(tr.cell, t >= 1 ? tr.final.clone() : tr.frame(ease(t)));
    } finally {
      model.endUpdate();
    }
  };
  const finish = (): void => {
    if (finished) return;
    finished = true;
    if (frame) cancelAnimationFrame(frame);
    apply(1);
    resolve();
  };
  apply(0);
  const t0 = performance.now();
  const tick = (now: number): void => {
    if (finished) return;
    const t = Math.min(1, (now - t0) / durationMs);
    if (t >= 1) {
      finish();
      return;
    }
    apply(t);
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return { cells: tracks.length, done, finish };
}
