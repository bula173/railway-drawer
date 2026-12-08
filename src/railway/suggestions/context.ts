/**
 * @file context.ts
 * @brief The smart suggestions' building blocks: the context of a hovered railway object (objects,
 *        topology, where the subject lies, its travel direction), standard distances (the rule
 *        settings), and `Draft`, which writes new railway objects as draw.io cells (the ERTMS library
 *        symbols / fallback shapes of the Railway Script, schematic.ts) with rd* data, km on their
 *        track and IDs from the diagram's numbering conventions. Pure model code (jsdom).
 */
import { GraphDataModel } from '@maxgraph/core';
import type { Cell, Point } from '@maxgraph/core';
import type { Graph } from '@maxgraph/core';
import type { KindId } from '../catalogue';
import { formatStoredNumber, getKind } from '../catalogue';
import type { Box, Pt } from '../geometry';
import { centerOf, upNormal } from '../geometry';
import { kmAtPoint, kmScaleOf, roundKm } from '../km';
import type { KmScale } from '../km';
import { ID_PLACEHOLDER, readAttr, usedIds } from '../object-data';
import { nextConventionalId } from '../numbering';
import type { RuleSettings } from '../rule-settings';
import { BALISE_GROUP_STYLE, ModelBuilder, Symbols, defaultSize, fallbackStyle } from '../schematic';
import type { LibrarySymbol } from '../schematic';
import { snapOffset } from '../snap';
import { SYMBOL_SIZES } from '../symbol-sizes';
import { TRAIN_ABOVE_TRACK, TRAIN_LABEL_STYLE, trainLabel } from '../train-symbol';
import type { Topology, TopoLocation } from '../topology';
import { locateObject } from '../topology';
import type { RailObject } from '../validation';
import type { LibraryEntry } from '../../drawio-shapes/engine';
import { importDrawioXmlIntoModel, registerDrawioCodecs } from '../../services/drawio-xml';

export interface SuggestionLibraries {
  /** public/libraries/ertms.xml (signals, balises, TC, train symbols). */
  ertms: LibraryEntry[];
  /** public/libraries/track-layout.xml (km posts, speed boards, platforms). */
  trackLayout: LibraryEntry[];
}

export const NO_LIBRARIES: SuggestionLibraries = { ertms: [], trackLayout: [] };

/** Icon of a suggestion button (the bar draws it, ui/smart-suggestions-bar.ts). */
export type SuggestionIcon =
  | 'signal' | 'route' | 'overlap' | 'baliseGroup' | 'markerBoard' | 'joint' | 'train' | 'curve' | 'profile' | 'run'
  | 'confidence' | 'link' | 'packets' | 'axleCounter' | 'points' | 'kmPost' | 'speedBoard' | 'bufferStop' | 'platform' | 'occupy';

/** Where a new object will land: a box or a line (graph coordinates), drawn as a ghost on hover. */
export interface Ghost {
  box?: Box;
  line?: Pt[];
}

/** One object a suggestion creates or changes (for the tooltip and the AI). */
export interface CreatedItem {
  kind: string;
  id: string;
  trackId?: string;
  km?: number;
  direction?: string;
  note?: string;
}

/** What a rule offers for its subject; the engine adds id / rule / label / icon. */
export interface SuggestionBody {
  /** Tooltip / AI description. */
  title: string;
  creates: CreatedItem[];
  ghosts: Ghost[];
  /** Opens a dialog / view instead of drawing (Speed profile, Train run, ETCS packets). */
  opensDialog?: boolean;
  /** Does it (one undoable edit); returns the cells to select. */
  apply(graph: Graph): Cell[];
}

export type Direction = 'nominal' | 'reverse';

export interface Ctx {
  model: GraphDataModel;
  objects: RailObject[];
  topo: Topology;
  /** Spot objects (not tracks / sections / points / routes) and where they lie. */
  located: Map<RailObject, TopoLocation>;
  subject: RailObject;
  /** The hovered point (tracks) or the subject's centre. */
  point: Pt;
  /** The subject's place on the topology (tracks: the hovered point), null when off the tracks. */
  loc: TopoLocation | null;
  /** Travel direction of the subject (tracks: by the hovered side, below = nominal). */
  direction: Direction;
  symbols: Symbols;
  trackLayout: Symbols;
  rules: RuleSettings;
}

const SPOT_KINDS: ReadonlySet<KindId> = new Set<KindId>(['signal', 'balise', 'baliseGroup', 'train', 'axleCounter', 'insulatedJoint', 'bufferStop', 'levelCrossing', 'leu']);

export function locateSpots(topo: Topology, objects: RailObject[]): Map<RailObject, TopoLocation> {
  const out = new Map<RailObject, TopoLocation>();
  for (const o of objects) {
    if (!SPOT_KINDS.has(o.kind.id)) continue;
    const loc = locateObject(topo, o);
    if (loc) out.set(o, loc);
  }
  return out;
}

/** A train's direction: its Direction field (or `rdDirection`), else a mirrored symbol = reverse. */
export function directionOf(o: RailObject): Direction {
  const v = (o.values.direction ?? readAttr(o.cell, 'rdDirection')).trim();
  if (v === 'reverse') return 'reverse';
  if (v === 'nominal') return 'nominal';
  if (o.kind.id === 'train') {
    const style = o.cell.getStyle() as unknown;
    const flip = style && typeof style === 'object' ? (style as Record<string, unknown>).flipH : null;
    if (flip === 1 || flip === '1' || flip === true) return 'reverse';
  }
  return 'nominal';
}

// ---------------------------------------------------------------------------------------------
// Standard distances (metres; drawings without a scale: 1 unit = 1 m)
// ---------------------------------------------------------------------------------------------

const param = (rules: RuleSettings, id: string, key: string, fallback: number): number => {
  const v = (rules as Record<string, { params: Record<string, unknown> } | undefined>)[id]?.params[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
};

/** Distance between consecutive signals / block markers: rule "Signal spacing" min (200 m). */
export const signalSpacingM = (c: Ctx): number => Math.max(50, param(c.rules, 'signal-spacing', 'min', 200));
/** Balise group in rear of its signal: the middle of rule "Balise group before signal" (0–50 m). */
export const bgDistanceM = (c: Ctx): number => Math.max(10, (param(c.rules, 'bg-signal-distance', 'min', 0) + param(c.rules, 'bg-signal-distance', 'max', 50)) / 2);
/** Overlap when no section boundary follows the EoA (m). */
export const DEFAULT_OVERLAP_M = 50;

// ---------------------------------------------------------------------------------------------
// Track helpers
// ---------------------------------------------------------------------------------------------

export function trackObject(c: Ctx, id: string): RailObject | null {
  const want = id.trim().toUpperCase();
  if (!want) return null;
  return c.objects.find((o) => o.kind.id === 'track' && o.id.toUpperCase() === want)
    ?? c.objects.find((o) => o.kind.id === 'trackSection' && o.id.toUpperCase() === want) ?? null;
}

/** km of `p` on track `trackId` (rounded to metres), null without a km scale. */
export function kmOn(c: Ctx, trackId: string, p: Pt): number | null {
  const t = trackObject(c, trackId);
  const scale = t ? kmScaleOf(t) : null;
  return scale ? kmAtPoint(scale, p, Infinity) : null;
}

/** Point of a km scale's centre line at `km` (clamped to the track). */
export function pointAtKm(scale: KmScale, km: number): Pt {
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


export const add = (a: Pt, b: Pt, k = 1): Pt => ({ x: a.x + b.x * k, y: a.y + b.y * k });

export function subjectCentre(o: RailObject): Pt {
  return centerOf(o.cell) ?? { x: 0, y: 0 };
}

// ---------------------------------------------------------------------------------------------
// Draft: new cells as draw.io XML
// ---------------------------------------------------------------------------------------------

export interface Placement {
  /** Point on the track centre line. */
  point: Pt;
  /** Travel direction of the track there (any orientation; only the line matters). */
  dir: Pt;
  trackId: string;
}

/** A trackside item of the Track layout library, anchored like the AI's place_on_track. */
export interface AnchorSpec {
  id: string;
  type: 'kmPost' | 'speedBoard' | 'platform';
  trackId: string;
  km: number | null;
  side: 'above' | 'below';
}

export class Draft {
  private readonly b = new ModelBuilder('sg');
  private readonly taken = new Map<KindId, Set<string>>();
  readonly creates: CreatedItem[] = [];
  /** The rdId of the object selected after the insert (else all new cells). */
  main = '';
  private count = 0;

  constructor(private readonly c: Ctx) {}

  get size(): number {
    return this.count;
  }

  /** A new ID of `kind` (the diagram's numbering conventions), unique within this draft too. */
  newId(kind: KindId, vars: { direction?: string; track?: string; entry?: string; exit?: string } = {}): string {
    let set = this.taken.get(kind);
    if (!set) {
      set = usedIds(this.c.model, kind);
      this.taken.set(kind, set);
    }
    const id = nextConventionalId(this.c.model, kind, vars, set);
    set.add(id.toUpperCase());
    return id;
  }

  private attrs(kind: KindId, values: Record<string, string>): Record<string, string> {
    const def = getKind(kind)!;
    const out: Record<string, string> = { rdKind: kind };
    for (const f of def.fields) {
      const v = values[f.key];
      if (v !== undefined && v !== '') out[f.attr] = v;
    }
    // a train's direction has no catalogue field before it is set in the data panel
    if (values.direction && !def.fields.some((f) => f.key === 'direction')) out.rdDirection = values.direction;
    return out;
  }

  /** Size of a kind's symbol (library entry, else the standard box). */
  sizeOf(kind: KindId, values: Record<string, string>): { w: number; h: number; sym: LibrarySymbol | null } {
    const sym = this.c.symbols.forItem({ kind, values });
    if (sym) return { w: sym.w, h: sym.h, sym };
    const [w, h] = defaultSize(kind, values.signalType ?? '');
    return { w, h, sym: null };
  }

  /** Centre of an object of `kind` at `at`: signals beside the track (snap side), trains standing on the line, others on it. */
  centreFor(kind: KindId, values: Record<string, string>, at: Placement): Pt {
    const { w, h } = this.sizeOf(kind, values);
    if (kind === 'train') return add(at.point, upNormal(at.dir), TRAIN_ABOVE_TRACK + h / 2);
    const off = snapOffset(kind, values.direction ?? '', { x: 0, y: 0, width: w, height: h }, at.dir);
    return add(at.point, off);
  }

  /**
   * A railway object of `kind` at `at` (track ID and km filled in, ID generated unless given).
   * @returns its ID
   */
  object(kind: KindId, values: Record<string, string>, at: Placement, note?: string): string {
    const v: Record<string, string> = { ...values };
    const hasTrack = getKind(kind)!.fields.some((f) => f.key === 'trackId');
    if (hasTrack && at.trackId) v.trackId ??= at.trackId;
    const km = kmOn(this.c, at.trackId, at.point);
    if (km !== null && getKind(kind)!.fields.some((f) => f.key === 'km')) v.km ??= formatStoredNumber(roundKm(km));
    v.id ||= this.newId(kind, { direction: v.direction, track: at.trackId });
    const centre = this.centreFor(kind, v, at);
    const { w, h, sym } = this.sizeOf(kind, v);
    const attrs = this.attrs(kind, v);
    if (sym) {
      const board = kind === 'signal' && (v.signalType === 'markerBoard' || v.signalType === 'etcsStopMarker');
      if (kind === 'train') {
        // the train's ID and direction above its pictogram, as the Railway Script draws it
        this.b.symbol(sym, { ...attrs, label: trainLabel(v.direction ?? ''), placeholders: '1' }, centre, v.id, TRAIN_LABEL_STYLE);
      } else this.b.symbol(sym, board ? { ...attrs, label: ID_PLACEHOLDER, placeholders: '1' } : attrs, centre, v.id);
    } else {
      this.b.vertex(attrs, fallbackStyle(kind), centre, { w, h }, true);
    }
    this.count++;
    this.creates.push({ kind, id: v.id, trackId: at.trackId || undefined, km: km ?? undefined, direction: v.direction || undefined, note });
    return v.id;
  }

  /** A balise group of `count` balises centred at `at` (box behind, balises along the track). */
  baliseGroup(direction: Direction, at: Placement, count = 2): string {
    const id = this.newId('baliseGroup', { direction, track: at.trackId });
    const pitch = SYMBOL_SIZES.baliseGroup.pitch;
    const len = Math.hypot(at.dir.x, at.dir.y) || 1;
    const d = { x: at.dir.x / len, y: at.dir.y / len };
    const km = kmOn(this.c, at.trackId, at.point);
    const values: Record<string, string> = { id, count: String(count), direction, trackId: at.trackId, function: 'fixed' };
    if (km !== null) values.km = formatStoredNumber(roundKm(km));
    const horizontal = Math.abs(d.x) >= Math.abs(d.y);
    const span = (count - 1) * pitch + 24;
    this.b.vertex(this.attrs('baliseGroup', values), BALISE_GROUP_STYLE, at.point, horizontal ? { w: span, h: SYMBOL_SIZES.baliseGroup.h } : { w: SYMBOL_SIZES.baliseGroup.h, h: span }, true, true);
    this.count++;
    this.creates.push({ kind: 'baliseGroup', id, trackId: at.trackId || undefined, km: km ?? undefined, direction, note: `${count} balises` });
    // balises of the group: the first one at the rear end in the travel direction
    const travel = (direction === 'reverse') === (d.x > 0 || (Math.abs(d.x) < 1e-9 && d.y > 0)) ? { x: -d.x, y: -d.y } : d;
    for (let i = 0; i < count; i++) {
      const off = (i - (count - 1) / 2) * pitch;
      this.object('balise', { id: `${id}-${i + 1}`, groupId: id, position: String(i + 1), direction }, { ...at, point: add(at.point, travel, off) });
    }
    this.main = id;
    return id;
  }

  /** A points leg (diverging track) drawn as an edge from `from` to `to`. */
  pointsLeg(from: Pt, to: Pt, trackId: string, hand: string): string {
    const id = this.newId('points', { track: trackId });
    const km = kmOn(this.c, trackId, from);
    const values: Record<string, string> = { id, hand, position: 'normal', trackId };
    if (km !== null) values.km = formatStoredNumber(roundKm(km));
    this.b.edge(this.attrs('points', values), this.c.symbols.pointsStyle(), [from, to]);
    this.count++;
    this.creates.push({ kind: 'points', id, trackId, km: km ?? undefined, note: `${hand}-hand` });
    return id;
  }

  /** A Track layout library item (km post, speed board, platform) beside the track at `at`. */
  trackside(spec: AnchorSpec, title: string, at: Placement, label?: string): boolean {
    const sym = this.c.trackLayout.get(title.toLowerCase());
    if (!sym) return false;
    const up = upNormal(at.dir);
    const centre = add(at.point, up, (spec.side === 'above' ? 1 : -1) * (10 + sym.h / 2));
    const attrs: Record<string, string> = { rdAnchorId: spec.id, rdAnchorType: spec.type, rdAnchorTrack: spec.trackId, rdAnchorSide: spec.side };
    if (spec.km !== null) attrs.rdAnchorKm = String(spec.km);
    if (label !== undefined) attrs.label = label;
    this.b.symbol(sym, attrs, centre, '');
    this.count++;
    this.creates.push({ kind: spec.type, id: spec.id, trackId: spec.trackId, km: spec.km ?? undefined });
    return true;
  }

  xml(): string {
    return this.b.toXml();
  }
}

// ---------------------------------------------------------------------------------------------
// From XML to live cells
// ---------------------------------------------------------------------------------------------

/** Top-level cells of a builder's XML, detached and without ids (the live model gives new ones). */
export function cellsFromXml(xml: string): Cell[] {
  registerDrawioCodecs();
  const scratch = new GraphDataModel();
  importDrawioXmlIntoModel(xml, scratch);
  const layer = scratch.getRoot()?.getChildAt(0);
  const tops = [...(layer?.children ?? [])];
  const clearIds = (cell: Cell): void => {
    cell.setId(null as unknown as string);
    for (const child of cell.children ?? []) clearIds(child);
  };
  for (const cell of tops) {
    layer?.remove(layer.getIndex(cell));
    cell.setParent(null);
    clearIds(cell);
  }
  return tops;
}

/** Ghosts of a builder's XML: vertex boxes and edge lines (absolute coordinates). */
export function ghostsFromXml(xml: string): Ghost[] {
  const out: Ghost[] = [];
  for (const cell of cellsFromXml(xml)) {
    const g = cell.getGeometry();
    if (!g) continue;
    if (cell.isEdge()) {
      const pts = [g.sourcePoint, ...(g.points ?? []), g.targetPoint].filter((p): p is Point => !!p).map((p) => ({ x: p.x, y: p.y }));
      if (pts.length >= 2) out.push({ line: pts });
    } else out.push({ box: { x: g.x, y: g.y, width: g.width, height: g.height } });
  }
  return out;
}

/**
 * Inserts the draft's cells as ONE undoable edit (`replace`d cells removed in the same edit) and
 * selects the main object (else every new cell).
 */
export function insertDraftCells(graph: Graph, xml: string, main: string, replace: Cell[] = []): Cell[] {
  const cells = cellsFromXml(xml);
  const model = graph.getDataModel();
  let inserted: Cell[] = [];
  model.beginUpdate();
  try {
    const gone = replace.filter((c) => model.contains(c));
    if (gone.length > 0) graph.removeCells(gone, true);
    inserted = graph.addCells(cells, graph.getDefaultParent(), null, null, null);
  } finally {
    model.endUpdate();
  }
  const mainCell = main ? inserted.find((c) => readAttr(c, 'rdId') === main) : undefined;
  const select = mainCell ? [mainCell] : inserted;
  graph.setSelectionCells(select);
  return select;
}

const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const num = (n: number): string => String(Math.round(n * 100) / 100);

/**
 * A group of free edges (draw.io XML) for drawings that are no railway objects (MA curve, position
 * confidence): the group carries `attrs` (e.g. `rdMaCurve="TR1"`), the edges are given in absolute
 * coordinates and stored relative to the group.
 */
export class EdgeGroupXml {
  private readonly edges: Array<{ line: Pt[]; style: string; label: string }> = [];

  constructor(private readonly attrs: Record<string, string>) {}

  edge(line: Pt[], style: string, label = ''): this {
    if (line.length >= 2) this.edges.push({ line, style, label });
    return this;
  }

  bounds(): Box {
    const pts = this.edges.flatMap((e) => e.line);
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(1, Math.max(...xs) - x), height: Math.max(1, Math.max(...ys) - y) };
  }

  lines(): Pt[][] {
    return this.edges.map((e) => e.line);
  }

  xml(): string {
    const b = this.bounds();
    const attrs = Object.entries({ label: '', ...this.attrs }).map(([k, v]) => `${k}="${esc(v)}"`).join(' ');
    const pt = (p: Pt, as?: string): string => `<mxPoint x="${num(p.x - b.x)}" y="${num(p.y - b.y)}"${as ? ` as="${as}"` : ''}/>`;
    const edges = this.edges.map((e, i) =>
      `<mxCell id="e${i + 1}" value="${esc(e.label)}" style="${esc(e.style)}" edge="1" parent="g"><mxGeometry relative="1" as="geometry">` +
      `${pt(e.line[0], 'sourcePoint')}${pt(e.line[e.line.length - 1], 'targetPoint')}` +
      (e.line.length > 2 ? `<Array as="points">${e.line.slice(1, -1).map((p) => pt(p)).join('')}</Array>` : '') +
      '</mxGeometry></mxCell>').join('');
    return '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      `<object ${attrs} id="g"><mxCell style="group;" vertex="1" connectable="0" parent="1">` +
      `<mxGeometry x="${num(b.x)}" y="${num(b.y)}" width="${num(b.width)}" height="${num(b.height)}" as="geometry"/></mxCell></object>` +
      `${edges}</root></mxGraphModel>`;
  }
}

/** Cells (top level) whose value has attribute `attr` = `value` (case-insensitive). */
export function cellsWithAttr(model: GraphDataModel, attr: string, value: string): Cell[] {
  const want = value.toUpperCase();
  return Object.values(model.cells ?? {}).filter((c) => readAttr(c, attr).toUpperCase() === want && want !== '');
}

export { Symbols };
