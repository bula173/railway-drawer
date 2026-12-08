/**
 * @file cell-tools.ts
 * @brief Cell-level AI tools for diagrams built from the palette's ready-made elements (block
 *        diagrams, legends, boards, platforms, title blocks, annotations of a railway layout):
 *        add_shapes (library shapes by id / title / search words, placed by x/y or relative to
 *        another cell, railway symbols in the standard size), connect_cells (connector presets,
 *        ports), update_cells (label, position, size, style keys, data attributes) and
 *        arrange_cells (group, ungroup, align, distribute, row / column / grid, front / back).
 *        Each call is ONE undoable edit and returns the ids it created or changed.
 */
import { Point } from '@maxgraph/core';
import type { Cell, CellStyle, Graph } from '@maxgraph/core';
import type { PaletteEntry } from '../drawio-shapes/palettes';
import { parseDrawioStyle, parseStyleString } from '../format/drawio-xml';
import { absoluteBounds, edgePolyline } from '../railway/geometry';
import type { Box, Pt } from '../railway/geometry';
import { getCellKind, readAttr } from '../railway/object-data';
import { normalizeSymbolSizes } from '../railway/normalize-sizes';
import { ROUTES_LAYER_ID } from '../railway/route-store';
import { displayedLabel, edgeLabelBox, styleOf, vertexLabelBox } from '../railway/layout-lint';
import { collectObjects } from '../railway/validation';
import type { RailObject } from '../railway/validation';
import { prepareLibraryCells, resolveLibraryShape } from './library-tools';
import { fail, findObject, ok } from './tool-kit';
import type { Executor, Input } from './tool-kit';

/** Default gap between shapes placed relative to each other (drawing units). */
export const DEFAULT_GAP = 40;

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** Style key marking a radio link (preset radio): applyMoves (step-actions.ts) re-routes it to the moved train. */
export const RADIO_STYLE_KEY = 'rdRadio';

/**
 * Waypoints of a radio link from `source` (the RBC) to `target` (the train): down from the RBC,
 * across above the layout at the height where the fewest shapes are in the way (km posts, boards,
 * labels standing above the track), then down onto the train; a straight line to a train far along
 * the line would run along the track through its symbols.
 */
export function radioWaypoints(source: Cell, target: Cell): Pt[] | null {
  const s = absoluteBounds(source);
  const t = absoluteBounds(target);
  if (!s || !t) return null;
  const sx = r1(s.x + s.width / 2);
  const tx = r1(t.x + t.width / 2);
  const yMin = s.y + s.height + 6;
  const yMax = t.y - 6;
  // obstacles: the other vertices of the page (and their text), not the link's own ends
  const root = (() => {
    let c: Cell | null = source;
    while (c?.getParent()?.getParent()) c = c.getParent();
    return c?.getParent() ?? null;
  })();
  const boxes: Box[] = [];
  /** Text boxes (IDs): the drop must not cross them down to the train's top edge. */
  const texts = new Set<Box>();
  const ends = new Set<Cell>([source, target]);
  const walk = (cell: Cell): void => {
    for (const c of cell.getChildren?.() ?? []) {
      if (ends.has(c)) continue;
      if (c.isVertex()) {
        const b = absoluteBounds(c);
        if (b && b.width > 0 && b.height > 0) {
          boxes.push({ x: b.x, y: b.y, width: b.width, height: b.height } as Box);
          const text = displayedLabel(c);
          if (text) {
            const l = vertexLabelBox({ x: b.x, y: b.y, w: b.width, h: b.height }, styleOf(c), text);
            const lb = { x: l.x, y: l.y, width: l.w, height: l.h } as Box;
            boxes.push(lb);
            texts.add(lb);
          }
        }
        if (!getCellKind(c)) walk(c);
      } else if (c.isEdge()) {
        // edge text (track section IDs above the track)
        const text = displayedLabel(c);
        const pts = text ? edgePolyline(c) : null;
        if (text && pts) {
          const g = c.getGeometry();
          const l = edgeLabelBox(pts, styleOf(c), text, { x: g?.relative ? Number(g.x) || 0 : 0, offset: { x: Number(g?.offset?.x) || 0, y: Number(g?.offset?.y) || 0 } });
          const lb = { x: l.x, y: l.y, width: l.w, height: l.h } as Box;
          boxes.push(lb);
          texts.add(lb);
        }
      }
    }
  };
  if (root) for (const layer of root.getChildren?.() ?? []) if (layer.getId() !== ROUTES_LAYER_ID) walk(layer);
  // the train's own ID above its body: the drop comes down beside it, not through it
  const ownText = displayedLabel(target);
  let own: Box | null = null;
  if (ownText) {
    const l = vertexLabelBox({ x: t.x, y: t.y, w: t.width, h: t.height }, styleOf(target), ownText);
    if (l.y + l.h <= t.y + 1) own = { x: l.x - 2, y: l.y - 2, width: l.w + 4, height: l.h + 4 } as Box;
  }
  // other radio links to the same train (a second RBC: RBC-RBC handover): their lane and drop are taken
  const taken = { lanes: [] as number[], drops: [] as number[] };
  for (const edge of target.getEdges?.() ?? []) {
    if (styleOf(edge)[RADIO_STYLE_KEY] !== '1') continue;
    const other = edge.getTerminal(true) === target ? edge.getTerminal(false) : edge.getTerminal(true);
    if (!other || other === source) continue;
    const pts = edge.getGeometry()?.points ?? [];
    if (pts.length < 2) continue;
    const fromTrain = edge.getTerminal(true) === target;
    const drop = fromTrain ? pts[0] : pts[pts.length - 1];
    taken.lanes.push(Number(drop.y));
    taken.drops.push(Number(drop.x));
  }
  const hits = (y: number, dx: number): number => {
    const x0 = Math.min(sx, dx);
    const x1 = Math.max(sx, dx);
    const crossed = (b: Box): boolean => {
      const horizontal = b.y < y && b.y + b.height > y && b.x < x1 && b.x + b.width > x0;
      // the drop runs on down to the train's top edge (an ID just above it counts; a frame round the track does not)
      const down = b.x < dx && b.x + b.width > dx && b.y + b.height > y && b.y < (texts.has(b) ? t.y - 1 : yMax);
      const up = b.x < sx && b.x + b.width > sx && b.y < y && b.y + b.height > yMin;
      return horizontal || down || up;
    };
    let n = boxes.filter(crossed).length;
    // through the train's own ID: worse than anything else in the way
    if (own && crossed(own)) n += 3;
    // a lane or a drop of another RBC's link: the two links would read as one line
    if (taken.lanes.some((l) => Math.abs(l - y) < 8)) n += 2;
    if (taken.drops.some((d) => Math.abs(d - dx) < 8)) n += 2;
    return n;
  };
  // the drop onto the train: its centre, else another point of its body clear of the IDs above it
  // (out to 2 units from its ends: a short loco has room only there beside its ID); a consist (the
  // vehicles coupled to it, rdCoupledTo) is one body: the drop may land on a coupled vehicle
  let lo = t.x;
  let hi = t.x + t.width;
  for (const v of consistCells(target)) {
    const vb = absoluteBounds(v);
    if (vb && Math.abs(vb.y - t.y) < t.height) {
      lo = Math.min(lo, vb.x);
      hi = Math.max(hi, vb.x + vb.width);
    }
  }
  const reach = Math.max(0, Math.max(tx - lo, hi - tx) - 2);
  const inBody = [0, ...Array.from({ length: Math.floor(reach / 1.5) }, (_, i) => [(i + 1) * 1.5, -(i + 1) * 1.5]).flat()].filter((d) => tx + d >= lo + 2 && tx + d <= hi - 2).map((d) => r1(tx + d));
  // last resort, an ID as wide as the body: just beyond an end, then onto the train's end
  const drops = [...inBody, ...[3, 5, 7].flatMap((d) => [r1(hi + d), r1(lo - d)])];
  let best = { y: yMin, x: tx };
  let bestHits = Infinity;
  for (const dx of drops) {
    for (let y = yMin; y <= Math.max(yMin, yMax); y += 3) {
      const h = hits(y, dx);
      if (h < bestHits) {
        bestHits = h;
        best = { y, x: dx };
      }
    }
    if (bestHits === 0) break;
  }
  const y = r1(Math.min(best.y, Math.max(yMin, yMax)));
  // straight down onto the train's top edge (a drop beside the centre would otherwise run on to the
  // centre at a slant, through the ID)
  const bottom = r1(t.y - 1);
  return [{ x: sx, y }, { x: best.x, y }, ...(best.x !== tx && bottom > y ? [{ x: best.x, y: bottom }] : [])];
}

/** The trains coupled with `train` (rdCoupledTo either way, transitively), without `train`. */
export function consistCells(train: Cell): Cell[] {
  const parent = train.getParent();
  const trains = (parent?.getChildren?.() ?? []).filter((c) => getCellKind(c) === 'train');
  const id = (c: Cell): string => readAttr(c, 'rdId').toUpperCase();
  const to = (c: Cell): string => readAttr(c, 'rdCoupledTo').trim().toUpperCase();
  const seen = new Set<Cell>([train]);
  const queue = [train];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const c of trains) {
      if (seen.has(c) || !id(c)) continue;
      if (to(c) === id(cur) || to(cur) === id(c)) {
        seen.add(c);
        queue.push(c);
      }
    }
  }
  seen.delete(train);
  return [...seen];
}

/** Connector presets of connect_cells / add_shapes edges (draw.io styles). */
export const CONNECTOR_PRESETS: Readonly<Record<string, string>> = {
  connector: 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;',
  orthogonal: 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;',
  rounded: 'edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;',
  straight: 'endArrow=classic;html=1;rounded=0;',
  curved: 'curved=1;endArrow=classic;html=1;',
  dashed: 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;dashed=1;',
  line: 'endArrow=none;html=1;rounded=0;',
  bidirectional: 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;startArrow=classic;endArrow=classic;',
  // a drawn track line (Track layout library look); railway topology belongs in the Railway Script
  track: 'endArrow=none;html=1;rounded=0;strokeColor=#000000;strokeWidth=6;',
  // RBC -> train radio link: waypoints (radioWaypoints) keep it above the layout, then straight down
  radio: `endArrow=none;html=1;rounded=0;dashed=1;${RADIO_STYLE_KEY}=1;`,
  'uml-message': 'html=1;verticalAlign=bottom;endArrow=block;endFill=1;',
  'uml-return': 'html=1;verticalAlign=bottom;endArrow=open;dashed=1;endSize=8;',
  'uml-async': 'html=1;verticalAlign=bottom;endArrow=open;endSize=8;',
  'uml-association': 'endArrow=none;html=1;',
  'uml-dependency': 'endArrow=open;endSize=12;dashed=1;html=1;',
  'uml-inheritance': 'endArrow=block;endSize=16;endFill=0;html=1;',
  'uml-realization': 'endArrow=block;endSize=16;endFill=0;dashed=1;html=1;',
  'uml-composition': 'endArrow=none;startArrow=diamondThin;startFill=1;startSize=14;html=1;',
  'uml-aggregation': 'endArrow=none;startArrow=diamondThin;startFill=0;startSize=14;html=1;',
};
export const CONNECTOR_PRESET_NAMES = Object.keys(CONNECTOR_PRESETS);

const SIDES: Readonly<Record<string, [number, number]>> = { left: [0, 0.5], right: [1, 0.5], top: [0.5, 0], bottom: [0.5, 1], center: [0.5, 0.5] };

/** Port of a connection end: a side name or "x,y" fractions of the box. */
function portStyle(port: unknown, end: 'exit' | 'entry'): string {
  if (typeof port !== 'string' || !port.trim()) return '';
  const p = port.trim().toLowerCase();
  const side = SIDES[p];
  const m = /^(-?[\d.]+)\s*,\s*(-?[\d.]+)$/.exec(p);
  const xy = side ?? (m ? [Number(m[1]), Number(m[2])] : null);
  if (!xy || !xy.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) fail(`port "${port}": use left|right|top|bottom|center or "x,y" fractions 0..1`);
  return `${end}X=${xy![0]};${end}Y=${xy![1]};${end}Dx=0;${end}Dy=0;${end}Perimeter=${p === 'center' ? 0 : 1};`;
}

function mergeStyle(base: string, extra: string): string {
  const b = base.trim();
  const e = extra.trim();
  if (!e) return b;
  return `${b}${b && !b.endsWith(';') ? ';' : ''}${e}${e.endsWith(';') ? '' : ';'}`;
}

/**
 * The palette's cell factory (src/ui/drawio-palette/entry-cells.ts), passed in by tools.ts so this
 * feature module does not import the UI shell.
 */
export interface PaletteCells {
  createCellsForEntry(entry: PaletteEntry): Cell[];
  cloneWithTerminals(graph: Graph, cells: Cell[]): Cell[];
}

/** Cells of a palette entry (single vertex entries take label / style / size). */
function cellsForEntry({ createCellsForEntry }: PaletteCells, entry: PaletteEntry, label: string | undefined, extraStyle: string | undefined, width?: number, height?: number): Cell[] {
  if (entry.kind === 'vertex' && !!entry.style) {
    const style = mergeStyle(entry.style ?? '', extraStyle ?? '');
    return createCellsForEntry({ ...entry, style, value: label ?? entry.value, width: width ?? entry.width, height: height ?? entry.height });
  }
  const cells = createCellsForEntry(entry);
  if (cells.length === 1 && label !== undefined && typeof cells[0].getValue() !== 'object') cells[0].setValue(label);
  return cells;
}

/** Cells by local key (this call), cell id or railway object id. */
class CellRefs {
  private objects: RailObject[] | null = null;
  readonly local = new Map<string, Cell>();
  constructor(private readonly graph: Graph) {}

  resolve(ref: string): Cell | null {
    const local = this.local.get(ref);
    if (local) return local;
    const model = this.graph.getDataModel();
    const cell = model.getCell(ref);
    const layers = new Set((model.getRoot()?.children ?? []).map((l) => l.getId()));
    if (cell && cell !== model.getRoot() && !layers.has(cell.getId())) return cell;
    this.objects ??= collectObjects(model);
    return findObject(this.objects, ref)[0]?.cell ?? null;
  }

  require(ref: unknown, what: string): Cell {
    const text = String(ref ?? '');
    return this.resolve(text) ?? fail(`${what}: no cell or railway object "${text}" (ids from get_drawing or earlier results)`);
  }
}

function boundsOf(graph: Graph, cells: Cell[]): Box | null {
  let out: Box | null = null;
  for (const c of cells) {
    const b = absoluteBounds(c) ?? (() => {
      const r = graph.getBoundingBoxFromGeometry([c], true);
      return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
    })();
    if (!b) continue;
    if (!out) out = { ...b };
    else {
      const x = Math.min(out.x, b.x);
      const y = Math.min(out.y, b.y);
      out = { x, y, width: Math.max(out.x + out.width, b.x + b.width) - x, height: Math.max(out.y + out.height, b.y + b.height) - y };
    }
  }
  return out;
}

/** Bounds of the drawn content (every layer except routes), or null for an empty drawing. */
export function contentBounds(graph: Graph): Box | null {
  const model = graph.getDataModel();
  const cells = (model.getRoot()?.children ?? []).filter((l) => l.getId() !== ROUTES_LAYER_ID).flatMap((l) => [...(l.children ?? [])]);
  return cells.length ? boundsOf(graph, cells) : null;
}

function moveCells(graph: Graph, cells: Cell[], dx: number, dy: number): void {
  if (!dx && !dy) return;
  const model = graph.getDataModel();
  for (const c of cells) {
    const geo = c.getGeometry();
    if (!geo) continue;
    const next = geo.clone();
    next.translate(dx, dy);
    model.setGeometry(c, next);
  }
}

type Placement = { rightOf?: string; leftOf?: string; above?: string; below?: string; gap?: number; park?: boolean };

/** Kinds drawn on / beside a track line: a box placed "below" one lands under the track (the ETCS strip goes there). */
const TRACK_BOUND = new Set(['signal', 'balise', 'baliseGroup', 'axleCounter', 'insulatedJoint', 'points', 'trackSection', 'track', 'levelCrossing', 'bufferStop', 'border', 'train']);

/**
 * The parking row above the layout (where the Railway Script parks the RBCs): right of the last RBC
 * on that row, else centred over the tracks; the first free place along the row. For control boxes
 * (Interlocking, LEU, a second RBC) on any line, with or without an RBC: never under the track or in
 * the show_etcs_state strip.
 */
function parkPlacement(graph: Graph, own: Cell[], w: number, h: number, gap: number): { x: number; y: number } {
  const mine = new Set<Cell>(own);
  const others: Box[] = [];
  const rbcs: Box[] = [];
  const tracks: Box[] = [];
  for (const c of graph.getDefaultParent().getChildren?.() ?? []) {
    if (mine.has(c)) continue;
    const b = absoluteBounds(c);
    if (!b) continue;
    const box = { x: b.x, y: b.y, width: b.width, height: b.height } as Box;
    const kind = getCellKind(c);
    if (kind === 'track') tracks.push(box);
    if (!c.isVertex() || b.width <= 0 || b.height <= 0) continue;
    others.push(box);
    if (kind === 'rbc') rbcs.push(box);
  }
  const top = tracks.length ? Math.min(...tracks.map((t) => t.y)) : 120;
  const left = tracks.length ? Math.min(...tracks.map((t) => t.x)) : 40;
  const right = tracks.length ? Math.max(...tracks.map((t) => t.x + t.width)) : left + 400;
  const cy = rbcs.length ? rbcs[0].y + rbcs[0].height / 2 : Math.max(h / 2 + 4, top - 90);
  const y = Math.max(2, cy - h / 2);
  const start = rbcs.length ? Math.max(...rbcs.map((r) => r.x + r.width)) + gap : (left + right) / 2 - w / 2;
  const free = (x: number): boolean => x >= 0 && !others.some((o) => o.x < x + w + 10 && o.x + o.width > x - 10 && o.y < y + h + 6 && o.y + o.height > y - 6);
  for (let i = 0; i < 40; i++) {
    for (const x of i === 0 ? [start] : [start + i * (w / 2 + 10), start - i * (w / 2 + 10)]) if (free(x)) return { x: Math.round(x), y: Math.round(y) };
  }
  return { x: Math.round(Math.max(0, start)), y: Math.round(y) };
}

/** Top-left for a box of `w`×`h` placed relative to `ref` (centred on the other axis). */
function placeRelative(ref: Box, place: Placement, w: number, h: number): { x: number; y: number } {
  const gap = typeof place.gap === 'number' ? place.gap : DEFAULT_GAP;
  if (place.rightOf) return { x: ref.x + ref.width + gap, y: ref.y + ref.height / 2 - h / 2 };
  if (place.leftOf) return { x: ref.x - gap - w, y: ref.y + ref.height / 2 - h / 2 };
  if (place.above) return { x: ref.x + ref.width / 2 - w / 2, y: ref.y - gap - h };
  return { x: ref.x + ref.width / 2 - w / 2, y: ref.y + ref.height + gap };
}

const PLACE_SIDES = ['rightOf', 'leftOf', 'below', 'above'] as const;
const OPPOSITE: Record<(typeof PLACE_SIDES)[number], (typeof PLACE_SIDES)[number]> = { rightOf: 'leftOf', leftOf: 'rightOf', above: 'below', below: 'above' };

/**
 * A relative place whose box AND the straight corridor from the reference to it are free of other
 * shapes (a connector ref -> new shape would otherwise run through them, e.g. an interlocking placed
 * right of RBC1 behind RBC2): the asked side, else the opposite one, below, above (off-page sides
 * skipped); when every side is taken, the asked one with a note.
 */
function freePlacement(graph: Graph, ref: Cell, own: Cell[], refBox: Box, place: Placement, w: number, h: number): { at: { x: number; y: number }; note?: string } {
  const asked = PLACE_SIDES.find((k) => place[k]) ?? 'below';
  const mine = new Set<Cell>([ref, ...own]);
  const others: Box[] = [];
  const rbcs: Box[] = [];
  for (const c of graph.getDefaultParent().getChildren?.() ?? []) {
    if (!c.isVertex() || mine.has(c)) continue;
    const b = absoluteBounds(c);
    if (b && b.width > 0 && b.height > 0) others.push({ x: b.x, y: b.y, width: b.width, height: b.height } as Box);
    if (b && getCellKind(c) === 'rbc') rbcs.push({ x: b.x, y: b.y, width: b.width, height: b.height } as Box);
  }
  const hit = (r: { x: number; y: number; w: number; h: number }): Box | undefined => others.find((o) => o.x < r.x + r.w && o.x + o.width > r.x && o.y < r.y + r.h && o.y + o.height > r.y);
  const tryAt = (side: (typeof PLACE_SIDES)[number]): { x: number; y: number } | null => {
    const at = placeRelative(refBox, { [side]: 'ref', gap: place.gap }, w, h);
    if (at.x < 0 || at.y < 0) return null;
    const corridor = side === 'rightOf' || side === 'leftOf' ? { x: side === 'rightOf' ? refBox.x + refBox.width : at.x, y: at.y, w: side === 'rightOf' ? at.x + w - refBox.x - refBox.width : refBox.x - at.x, h } : { x: at.x, y: side === 'below' ? refBox.y + refBox.height : at.y, w, h: side === 'below' ? at.y + h - refBox.y - refBox.height : refBox.y - at.y };
    if (hit(corridor)) return null;
    // another RBC further along the same row (two RBCs: the NRBC link runs between them): a shape
    // put in between would sit on that link
    const row = (o: Box): boolean => o.y < at.y + h && o.y + o.height > at.y;
    if (side === 'rightOf' && rbcs.some((o) => row(o) && o.x >= at.x + w)) return null;
    if (side === 'leftOf' && rbcs.some((o) => row(o) && o.x + o.width <= at.x)) return null;
    return at;
  };
  // never "below" a railway object on a track unless asked: that is under the track, where the ETCS strip goes
  const kind = getCellKind(ref);
  const trackBound = !!kind && TRACK_BOUND.has(kind);
  for (const side of [asked, OPPOSITE[asked], ...PLACE_SIDES.filter((k) => k !== asked && k !== OPPOSITE[asked] && (k === 'below' || k === 'above'))]) {
    if (trackBound && side === 'below' && asked !== 'below') continue;
    const at = tryAt(side);
    if (at) return side === asked ? { at } : { at, note: `placed ${side} the reference: ${asked} it, the shape or its connector would cover another shape` };
  }
  if (trackBound) return { at: parkPlacement(graph, own, w, h, typeof place.gap === 'number' && place.gap > 0 ? place.gap : 120), note: `${asked} ${String(place[asked] ?? '')} is off the page or taken: parked on the row above the layout (place {park: true})` };
  return { at: placeRelative(refBox, place, w, h), note: `${asked}: another shape lies in the way on every side` };
}

interface EdgeSpec {
  from: unknown;
  to: unknown;
  label?: unknown;
  preset?: unknown;
  style?: unknown;
  fromPort?: unknown;
  toPort?: unknown;
  waypoints?: unknown;
}

/** Throws (before any change) when a connection end, preset or port is invalid. */
function checkConnection(refs: CellRefs, e: EdgeSpec, keys: ReadonlySet<string> = new Set()): void {
  for (const [end, what] of [
    [e.from, 'connection from'],
    [e.to, 'connection to'],
  ] as const) {
    if (!keys.has(String(end))) refs.require(end, what);
  }
  if (typeof e.preset === 'string' && e.preset && !CONNECTOR_PRESETS[e.preset]) fail(`unknown preset "${e.preset}": ${CONNECTOR_PRESET_NAMES.join(', ')}`);
  portStyle(e.fromPort, 'exit');
  portStyle(e.toPort, 'entry');
}

/** Inserts one connector (inside the caller's update); returns it. */
function insertConnector(graph: Graph, refs: CellRefs, e: EdgeSpec): Cell {
  const source = refs.require(e.from, 'connection from');
  const target = refs.require(e.to, 'connection to');
  const preset = typeof e.preset === 'string' && e.preset ? CONNECTOR_PRESETS[e.preset] ?? fail(`unknown preset "${e.preset}": ${CONNECTOR_PRESET_NAMES.join(', ')}`) : '';
  const custom = typeof e.style === 'string' ? e.style.trim() : '';
  const base = custom && !preset ? custom : mergeStyle(preset || CONNECTOR_PRESETS.connector, custom);
  const style = mergeStyle(mergeStyle(base, portStyle(e.fromPort, 'exit')), portStyle(e.toPort, 'entry'));
  const edge = graph.insertEdge(graph.getDefaultParent(), null, typeof e.label === 'string' ? e.label : '', source, target, parseDrawioStyle(style));
  // a radio link starts at the RBC (the end that is not a train)
  const radio = e.preset === 'radio' && !Array.isArray(e.waypoints) ? (getCellKind(source) === 'train' ? radioWaypoints(target, source)?.reverse() : radioWaypoints(source, target)) : null;
  const waypoints = radio ?? e.waypoints;
  if (Array.isArray(waypoints) && waypoints.length > 0) {
    const geo = edge.getGeometry()?.clone();
    if (geo) {
      geo.points = (waypoints as Array<{ x: number; y: number }>).map((p) => new Point(Number(p.x), Number(p.y)));
      graph.getDataModel().setGeometry(edge, geo);
    }
  }
  return edge;
}

// ---- add_shapes -----------------------------------------------------------------------------------

export const makeAddShapes = (palette: PaletteCells): Executor => async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  const shapes = (input.shapes as Input[] | undefined) ?? [];
  const edges = (input.edges as EdgeSpec[] | undefined) ?? [];
  if (shapes.length === 0 && edges.length === 0) fail('nothing to add: give shapes and/or edges');
  const resolved: Array<{ s: Input; entry: PaletteEntry; library: string }> = [];
  const unknown: string[] = [];
  for (const s of shapes) {
    const hit = await resolveLibraryShape(target, String(s.shape), typeof s.library === 'string' ? s.library : undefined);
    if (hit) resolved.push({ s, entry: hit.entry, library: hit.library });
    else unknown.push(String(s.shape));
  }
  if (unknown.length > 0) fail(`unknown shape(s): ${unknown.slice(0, 5).join(', ')} — use search_shapes / list_library_shapes ids, a title like "Rectangle" or a draw.io style "shape=...;"`);
  const refs = new CellRefs(graph);
  // everything that can fail is checked before the first change (a failed call changes nothing)
  const keys = new Set(shapes.map((s) => (typeof s.key === 'string' ? s.key : '')).filter(Boolean));
  for (const s of shapes) {
    const place = s.place as Placement | undefined;
    const ref = place?.rightOf ?? place?.leftOf ?? place?.above ?? place?.below;
    if (ref !== undefined && !keys.has(ref)) refs.require(ref, 'place');
  }
  for (const e of edges) checkConnection(refs, e, keys);
  const added: Array<Record<string, unknown>> = [];
  const edgeIds: string[] = [];
  const parent = graph.getDefaultParent();
  const content = contentBounds(graph);
  let previous: Box | null = null;
  const notes = new Map<Cell, string>();
  model.beginUpdate();
  try {
    for (const { s, entry, library } of resolved) {
      const width = typeof s.width === 'number' ? s.width : undefined;
      const height = typeof s.height === 'number' ? s.height : undefined;
      const cells = cellsForEntry(palette, entry, s.label as string | undefined, s.style as string | undefined, width, height);
      if (cells.length === 0) fail(`shape ${String(s.shape)} has no cells`);
      const clones = palette.cloneWithTerminals(graph, cells);
      prepareLibraryCells(model, clones, entry);
      if (typeof s.objectId === 'string' && s.objectId.trim()) {
        const value = clones[0].getValue();
        if (value instanceof Element) {
          const copy = value.cloneNode(true) as Element;
          copy.setAttribute('rdId', s.objectId.trim());
          clones[0].setValue(copy);
        }
      }
      const inserted = graph.addCells(clones, parent, null, null, null);
      const top = inserted.find((c) => !c.isEdge()) ?? inserted[0];
      // railway symbols take the symbol size standard unless a size was given
      if (width === undefined && height === undefined) normalizeSymbolSizes(graph, inserted.filter((c) => c.isVertex() && getCellKind(c)));
      else if (entry.kind !== 'vertex' && inserted.length === 1 && top.isVertex()) {
        const geo = top.getGeometry()!.clone();
        geo.width = width ?? geo.width;
        geo.height = height ?? geo.height;
        model.setGeometry(top, geo);
      }
      const box = boundsOf(graph, inserted) ?? { x: 0, y: 0, width: entry.width, height: entry.height };
      const place = s.place as Placement | undefined;
      let at: { x: number; y: number };
      if (typeof s.x === 'number' && typeof s.y === 'number') at = { x: s.x, y: s.y };
      else if (place?.park === true) at = parkPlacement(graph, inserted, box.width, box.height, typeof place.gap === 'number' && place.gap > 0 ? place.gap : 120);
      else if (place && (place.rightOf || place.leftOf || place.above || place.below)) {
        const refCell = refs.require(place.rightOf ?? place.leftOf ?? place.above ?? place.below, 'place');
        const refBox = boundsOf(graph, [refCell]) ?? fail(`place: cell ${String(place.rightOf ?? place.leftOf ?? place.above ?? place.below)} has no geometry`);
        const free = freePlacement(graph, refCell, inserted, refBox, place, box.width, box.height);
        at = free.at;
        if (free.note) notes.set(top, free.note);
      } else if (previous) at = placeRelative(previous, { rightOf: 'previous' }, box.width, box.height);
      else at = content ? { x: content.x, y: content.y + content.height + DEFAULT_GAP } : { x: 40, y: 80 };
      if (typeof s.x === 'number' && typeof s.y !== 'number') at.x = s.x;
      if (typeof s.y === 'number' && typeof s.x !== 'number') at.y = s.y;
      moveCells(graph, inserted, at.x - box.x, at.y - box.y);
      previous = { x: at.x, y: at.y, width: box.width, height: box.height };
      if (typeof s.key === 'string' && s.key && top) refs.local.set(s.key, top);
      const kind = top ? getCellKind(top) : null;
      const value = top?.getValue();
      added.push({
        ...(s.key ? { key: s.key } : {}),
        id: top?.getId() ?? null,
        shape: entry.id,
        ...(library ? { library } : {}),
        ...(kind ? { kind, objectId: value instanceof Element ? value.getAttribute('rdId') ?? '' : '' } : {}),
        x: r1(at.x),
        y: r1(at.y),
        w: r1(box.width),
        h: r1(box.height),
        ...(top && notes.has(top) ? { note: notes.get(top) } : {}),
      });
    }
    for (const e of edges) edgeIds.push(insertConnector(graph, refs, e).getId() ?? '');
  } finally {
    model.endUpdate();
  }
  return ok(`Added ${added.length} shape(s)${edgeIds.length ? ` and ${edgeIds.length} connector(s)` : ''}`, { added, edges: edgeIds });
};

// ---- connect_cells ----------------------------------------------------------------------------------

export const connectCells: Executor = async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  const list = (input.connections as EdgeSpec[] | undefined) ?? [];
  if (list.length === 0) fail('give connections: [{from, to}]');
  const refs = new CellRefs(graph);
  for (const e of list) checkConnection(refs, e);
  const ids: string[] = [];
  model.beginUpdate();
  try {
    for (const e of list) ids.push(insertConnector(graph, refs, e).getId() ?? '');
  } finally {
    model.endUpdate();
  }
  return ok(`Connected ${ids.length} pair(s)`, { edges: ids });
};

// ---- update_cells -----------------------------------------------------------------------------------

/** `value` with attribute `key` = `text` ("" removes it); a plain label becomes an <object>. */
export function withAttribute(value: unknown, key: string, text: string): Element {
  let el: Element;
  if (value instanceof Element) el = value.cloneNode(true) as Element;
  else {
    el = document.implementation.createDocument(null, 'object', null).documentElement;
    el.setAttribute('label', typeof value === 'string' ? value : '');
  }
  if (text === '') el.removeAttribute(key);
  else el.setAttribute(key, text);
  return el;
}

const RESERVED_ATTRS = new Set(['id', 'label', 'placeholders']);

export const updateCells: Executor = async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  const items = (input.cells as Input[] | undefined) ?? [];
  if (items.length === 0) fail('give cells: [{id, …}]');
  const refs = new CellRefs(graph);
  const plan = items.map((item) => ({ item, cell: refs.require(item.id, 'update') }));
  for (const { item } of plan) {
    for (const key of Object.keys((item.data as Record<string, unknown> | undefined) ?? {})) {
      if (RESERVED_ATTRS.has(key) || !/^[A-Za-z_][\w.-]*$/.test(key)) fail(`data key "${key}" is not allowed`);
    }
  }
  const changed: string[] = [];
  model.beginUpdate();
  try {
    for (const { item, cell } of plan) {
      if (typeof item.label === 'string') {
        const value = cell.getValue();
        if (value instanceof Element) {
          const copy = value.cloneNode(true) as Element;
          copy.setAttribute('label', item.label);
          model.setValue(cell, copy);
        } else model.setValue(cell, item.label);
      }
      if (item.data && typeof item.data === 'object') {
        let value: unknown = cell.getValue();
        for (const [key, raw] of Object.entries(item.data as Record<string, unknown>)) {
          value = withAttribute(value, key, raw === null || raw === undefined ? '' : String(raw));
        }
        model.setValue(cell, value);
      }
      if (typeof item.style === 'string' && item.style.trim()) {
        const patch = parseStyleString(item.style) as Record<string, unknown>;
        const next = { ...((cell.getStyle() as Record<string, unknown> | null) ?? {}) };
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'baseStyleNames') continue;
          if (v === '') delete next[k];
          else next[k] = v;
        }
        model.setStyle(cell, next as CellStyle);
      }
      const geo = cell.getGeometry();
      const moves = ['x', 'y', 'dx', 'dy', 'width', 'height'].some((k) => typeof item[k] === 'number');
      if (moves && geo) {
        const next = geo.clone();
        if (cell.isEdge()) {
          next.translate(Number(item.dx ?? 0), Number(item.dy ?? 0));
        } else {
          if (typeof item.width === 'number') next.width = item.width;
          if (typeof item.height === 'number') next.height = item.height;
          if (typeof item.x === 'number') next.x = item.x;
          if (typeof item.y === 'number') next.y = item.y;
          next.x += Number(item.dx ?? 0);
          next.y += Number(item.dy ?? 0);
        }
        model.setGeometry(cell, next);
      }
      changed.push(cell.getId() ?? '');
    }
  } finally {
    model.endUpdate();
  }
  return ok(`Updated ${changed.length} cell(s)`, { updated: changed });
};

// ---- arrange_cells ----------------------------------------------------------------------------------

const GROUP_STYLE = 'group;fillColor=none;strokeColor=none;html=1;';

export const arrangeCells: Executor = async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  const action = String(input.action);
  const refs = new CellRefs(graph);
  const cells = ((input.ids as unknown[] | undefined) ?? []).map((id) => refs.require(id, action));
  if (cells.length === 0) fail('give ids');
  const gap = typeof input.gap === 'number' ? input.gap : DEFAULT_GAP;
  const vertices = cells.filter((c) => c.isVertex());
  let result: Record<string, unknown> = {};
  model.beginUpdate();
  try {
    switch (action) {
      case 'group': {
        if (vertices.length < 2) fail('group needs 2 or more shapes');
        const container = graph.createGroupCell(vertices);
        container.setStyle(parseDrawioStyle(GROUP_STYLE));
        if (typeof input.label === 'string') container.setValue(input.label);
        const group = graph.groupCells(container, typeof input.border === 'number' ? input.border : 0, vertices);
        result = { group: group.getId(), children: vertices.map((c) => c.getId()) };
        break;
      }
      case 'ungroup': {
        const groups = cells.filter((c) => c.getChildCount() > 0);
        if (groups.length === 0) fail('none of the ids is a group');
        result = { ungrouped: groups.map((g) => g.getId()), children: graph.ungroupCells(groups).map((c) => c.getId()) };
        break;
      }
      case 'align': {
        const align = String(input.align ?? 'left');
        graph.alignCells(align, vertices);
        result = { aligned: vertices.map((c) => c.getId()), align };
        break;
      }
      case 'distribute': {
        const horizontal = input.direction !== 'vertical';
        const boxes = vertices.map((c) => ({ c, g: c.getGeometry()! })).filter((x) => x.g);
        if (boxes.length < 3) fail('distribute needs 3 or more shapes');
        const centre = (g: { x: number; y: number; width: number; height: number }): number => (horizontal ? g.x + g.width / 2 : g.y + g.height / 2);
        boxes.sort((a, b) => centre(a.g) - centre(b.g));
        const first = centre(boxes[0].g);
        const step = (centre(boxes[boxes.length - 1].g) - first) / (boxes.length - 1);
        boxes.forEach(({ c, g }, i) => {
          const next = g.clone();
          if (horizontal) next.x = first + step * i - g.width / 2;
          else next.y = first + step * i - g.height / 2;
          model.setGeometry(c, next);
        });
        result = { distributed: boxes.map((b) => b.c.getId()), direction: horizontal ? 'horizontal' : 'vertical' };
        break;
      }
      case 'row':
      case 'column':
      case 'grid': {
        const boxes = vertices.map((c) => ({ c, g: c.getGeometry()! })).filter((x) => x.g);
        const columns = action === 'row' ? boxes.length : action === 'column' ? 1 : typeof input.columns === 'number' ? input.columns : Math.ceil(Math.sqrt(boxes.length));
        const x0 = typeof input.x === 'number' ? input.x : (boxes[0]?.g.x ?? 0);
        const y0 = typeof input.y === 'number' ? input.y : (boxes[0]?.g.y ?? 0);
        const colW = Math.max(...boxes.map((b) => b.g.width));
        const rowH = Math.max(...boxes.map((b) => b.g.height));
        let x = x0;
        boxes.forEach(({ c, g }, i) => {
          const col = i % columns;
          const row = Math.floor(i / columns);
          const next = g.clone();
          if (action === 'row') {
            next.x = x;
            next.y = y0 + (rowH - g.height) / 2;
            x += g.width + gap;
          } else {
            next.x = x0 + col * (colW + gap) + (colW - g.width) / 2;
            next.y = y0 + row * (rowH + gap) + (action === 'column' ? 0 : (rowH - g.height) / 2);
            if (action === 'column') next.y = y0 + boxes.slice(0, i).reduce((s, b) => s + b.g.height + gap, 0);
          }
          model.setGeometry(c, next);
        });
        result = { arranged: boxes.map((b) => b.c.getId()), layout: action, ...(action === 'grid' ? { columns } : {}) };
        break;
      }
      case 'front':
      case 'back':
        graph.orderCells(action === 'back', cells);
        result = { ordered: cells.map((c) => c.getId()), to: action };
        break;
      default:
        fail(`unknown action ${action}`);
    }
  } finally {
    model.endUpdate();
  }
  return ok(`Arranged ${cells.length} cell(s): ${action}`, result);
};
