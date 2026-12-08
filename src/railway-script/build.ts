/**
 * @file build.ts
 * @brief Railway Script model -> a scratch draw.io model with the generated drawing: tracks,
 *        points legs and section lines as edges, objects with the ERTMS library symbols (or the
 *        same fallback shapes as the railML import, src/railway/schematic.ts), balise group boxes,
 *        and the routes on the Routes layer (paths found with routes.ts through the drawn
 *        topology). Every generated top cell carries `rdScript="<kind>:<id>"` and
 *        `rdScriptShape` (which symbol/style it was made with) next to its rd* data.
 */
import { Cell, GraphDataModel } from '@maxgraph/core';
import type { KindId } from '../railway/catalogue';
import { formatStoredNumber, getKind } from '../railway/catalogue';
import type { Pt } from '../railway/geometry';
import { ID_PLACEHOLDER, buildDataValue } from '../railway/object-data';
import { ensureRoutesLayer, routeEdgeStyle, routeGeometry } from '../railway/route-store';
import type { RoutePath } from '../railway/routes';
import { findRoutePaths, formatPointsList } from '../railway/routes';
import { buildTopology } from '../railway/topology';
import { collectObjects, indexObjects } from '../railway/validation';
import type { LibraryEntry } from '../drawio-shapes/engine';
import { BALISE_GROUP_STYLE, ModelBuilder, SECTION_LINE_STYLE, Symbols, borderTransitionText, defaultSize, fallbackStyle } from '../railway/schematic';
import { importDrawioXmlIntoModel, registerDrawioCodecs } from '../services/drawio-xml';
import { placeLabels } from '../railway/label-placement';
import { orientTrain, refreshConsistLabels } from '../railway/train-follow';
import type { Layout, LayoutIssue } from './layout';
import { RBC_BAND, centreOnTrack, layoutScript } from './layout';
import type { BaliseGroupObject, ScriptModel, ScriptObject } from './model';

/** Attribute naming the script object a generated cell belongs to. */
export const SCRIPT_ATTR = 'rdScript';
/** Attribute naming the symbol/style a generated cell was made with (a change replaces the cell). */
export const SCRIPT_SHAPE_ATTR = 'rdScriptShape';

export interface BuildResult {
  model: GraphDataModel;
  layout: Layout;
  issues: LayoutIssue[];
  counts: Partial<Record<KindId, number>>;
}

/** Cell id of a generated object (stable across applies). */
/** Drawn length bounds of a train (drawing units): a 30 m loco stays visible, a long train stays on the page. */
export const TRAIN_MIN_W = 16;
export const TRAIN_MAX_W = 240;

/**
 * A train with a `length` is drawn to that length at the page scale (within TRAIN_MIN_W ..
 * TRAIN_MAX_W), its front kept at its km: a 30 m loco is shorter than a 200 m train.
 */
function scaleTrains(model: ScriptModel, scratch: GraphDataModel): void {
  // one label per consist (coupledTo): "TR1+TR2 ▶" on the vehicle the others are coupled to
  const trainCells = model.objects.filter((o) => o.kind === 'train').map((o) => scratch.getCell(scriptCellId(o.key))).filter((c): c is NonNullable<typeof c> => !!c);
  if (model.objects.some((o) => o.kind === 'train' && o.attrs.rdCoupledTo)) refreshConsistLabels(scratch, trainCells);
  for (const o of model.objects) {
    if (o.kind !== 'train') continue;
    const cell = scratch.getCell(scriptCellId(o.key));
    // the symbol points in the direction of travel (the nose of a reverse train on its left)
    if (cell) orientTrain(scratch, cell, (o.values.direction ?? o.attrs.rdDirection) === 'reverse' ? 'reverse' : 'nominal');
    const len = Number(o.values.length);
    if (!(len > 0) || o.x !== undefined) continue;
    const g = cell?.getGeometry();
    if (!cell || !g || g.width <= 0) continue;
    const w = Math.round(Math.min(TRAIN_MAX_W, Math.max(TRAIN_MIN_W, len * model.page.scale)) * 100) / 100;
    if (Math.abs(w - g.width) < 0.5) continue;
    // the symbol's parts (body, cab) stretch with it
    const f = w / g.width;
    for (const child of cell.getChildren()) {
      const cg = child.getGeometry();
      if (!cg || cg.relative) continue;
      const ncg = cg.clone();
      ncg.x = Math.round(cg.x * f * 100) / 100;
      ncg.width = Math.round(cg.width * f * 100) / 100;
      scratch.setGeometry(child, ncg);
    }
    const ng = g.clone();
    if ((o.values.direction ?? o.attrs.rdDirection) !== 'reverse') ng.x = Math.round((g.x + g.width - w) * 100) / 100;
    ng.width = w;
    scratch.setGeometry(cell, ng);
  }
}

export function scriptCellId(key: string): string {
  return `rs-${key.replace(/[^A-Za-z0-9_.:-]/g, '_')}`;
}


function dataAttrs(o: ScriptObject, shape: string): Record<string, string> {
  const def = getKind(o.kind)!;
  const attrs: Record<string, string> = { rdKind: o.kind };
  for (const f of def.fields) {
    const v = o.values[f.key];
    if (v !== undefined && v !== '') attrs[f.attr] = v;
  }
  for (const [k, v] of Object.entries(o.attrs)) if (v !== '') attrs[k] = v;
  attrs[SCRIPT_ATTR] = o.key;
  attrs[SCRIPT_SHAPE_ATTR] = shape;
  return attrs;
}

/** Half height of a balise group frame around the track (BALISE_GROUP size: balise box + margin). */
const BALISE_FRAME_HALF = 12;

function count(counts: Partial<Record<KindId, number>>, k: KindId): void {
  counts[k] = (counts[k] ?? 0) + 1;
}

/** Track line colour of generated layouts (light / dark theme). */
export const NEUTRAL_LINE = 'light-dark(#3a3a3a, #b8b8b8)';
/** Points legs: a lighter grey, so the leg reads as the diverging route. */
export const NEUTRAL_LEG = 'light-dark(#8a8a8a, #8f8f8f)';
const POINTS_LABEL_STYLE = 'fontSize=9;labelBackgroundColor=none;fontColor=light-dark(#202020, #e0e0e0);';

function withStroke(style: string, color: string): string {
  return /strokeColor=[^;]*/.test(style) ? style.replace(/strokeColor=[^;]*/, `strokeColor=${color}`) : `${style.replace(/;?$/, ';')}strokeColor=${color};`;
}

/** Where a signal's ID label goes: away from the track (nominal below, reverse above). */
/** Axle counter with its ID below the track (a reverse signal stands above at the same km). */
export const AXLE_COUNTER_LABEL_BELOW = 'ellipse;whiteSpace=wrap;html=1;fillColor=#000000;strokeColor=#000000;labelPosition=center;verticalLabelPosition=bottom;align=center;verticalAlign=top;fontSize=9;';

/**
 * A train's ID above its body (the library draws it white inside the group, where the body and nose
 * children paint over it: no ID on the canvas or in exports).
 */
export const TRAIN_LABEL_STYLE = 'labelPosition=center;verticalLabelPosition=top;align=center;verticalAlign=bottom;spacingBottom=12;fontSize=8;fontStyle=1;fontColor=light-dark(#0d47a1, #90caf9);';

export function signalLabelStyle(direction: string): string {
  return direction === 'reverse'
    ? 'labelPosition=center;verticalLabelPosition=top;align=center;verticalAlign=bottom;spacingBottom=-2;fontSize=9;'
    : 'labelPosition=center;verticalLabelPosition=bottom;align=center;verticalAlign=top;spacingTop=-2;fontSize=9;';
}

export function buildScriptModel(model: ScriptModel, entries: LibraryEntry[]): BuildResult {
  const layout = layoutScript(model);
  const issues = [...layout.issues];
  const symbols = new Symbols(entries);
  const b = new ModelBuilder('rs');
  const counts: Partial<Record<KindId, number>> = {};

  // tracks
  for (const t of model.tracks) {
    const g = layout.tracks.get(t)!;
    // a neutral line: red / orange / blue are the state colours (occupied, reserved, sections)
    let style = withStroke(symbols.trackStyle(), NEUTRAL_LINE);
    if (t.siding) style = style.replace(/strokeWidth=[\d.]+/, 'strokeWidth=3');
    b.useId(scriptCellId(t.key));
    b.edge(dataAttrs(t, t.siding ? 'track:siding' : 'track'), style, [g.start, g.end]);
    count(counts, 'track');
  }
  // points legs, section lines
  for (const o of model.objects) {
    if (o.kind === 'points') {
      const leg = layout.legs.get(o as never);
      if (!leg) continue;
      b.useId(scriptCellId(o.key));
      // the ID beside the junction, on the other side of the track than the leg
      const dirX = Math.sign(leg[leg.length - 1].x - leg[0].x) || 1;
      const dirY = Math.sign(leg[leg.length - 1].y - leg[0].y) || 1;
      b.edge({ ...dataAttrs(o, 'points'), label: ID_PLACEHOLDER, placeholders: '1' }, `${withStroke(symbols.pointsStyle(), NEUTRAL_LEG)}${POINTS_LABEL_STYLE}`, leg, { x: -1, offset: { x: dirX * 12, y: -dirY * 11 } });
      count(counts, 'points');
    } else if (o.kind === 'trackSection') {
      const line = layout.sections.get(o as never);
      if (!line) continue;
      b.useId(scriptCellId(o.key));
      b.edge({ ...dataAttrs(o, 'section'), label: ID_PLACEHOLDER, placeholders: '1' }, `${SECTION_LINE_STYLE}verticalAlign=bottom;labelBackgroundColor=none;fontSize=9;fontColor=#0050ef;`, line);
      count(counts, 'trackSection');
    }
  }
  // spot objects
  const centres = new Map<ScriptObject, Pt>();
  /** Border boards moved to the other side of the track (their label follows). */
  const flipped = new Set<ScriptObject>();
  const parking: ScriptObject[] = [];
  // where signals stand, by direction (an axle counter's ID moves below the track when only a
  // reverse signal, which stands above with its foot reaching right, is at the same km)
  const signalPoints = (direction: string): Pt[] =>
    model.objects.filter((o) => o.kind === 'signal' && (o.values.direction ?? '') === direction).flatMap((o) => {
      const p = layout.onTrack.get(o)?.point;
      return p ? [p] : [];
    });
  const reverseSignals = signalPoints('reverse');
  const nominalSignals = signalPoints('nominal');
  const near = (pts: Pt[], p: Pt): boolean => pts.some((q) => Math.abs(q.x - p.x) < 30 && Math.abs(q.y - p.y) < 5);
  // balise group frames (around their balises on the track): a signal beside the track at the same
  // place stands a little further off, so the frame does not run through its mast and lamps
  const frames: Array<{ x0: number; x1: number; y: number; track: string }> = [];
  for (const o of model.objects) {
    if (o.kind !== 'baliseGroup' || !o.trackId) continue;
    const pts = [layout.onTrack.get(o)?.point, ...(o as BaliseGroupObject).members.map((m) => layout.onTrack.get(m)?.point)].filter((p): p is Pt => !!p);
    if (pts.length === 0) continue;
    const xs = pts.map((p) => p.x);
    frames.push({ x0: Math.min(...xs) - BALISE_FRAME_HALF, x1: Math.max(...xs) + BALISE_FRAME_HALF, y: pts[0].y, track: o.trackId });
  }
  for (const o of model.objects) {
    if (o.kind === 'points' || o.kind === 'trackSection' || o.kind === 'baliseGroup') continue;
    const at = layout.onTrack.get(o);
    const sym = symbols.forItem(o);
    const size = sym ? { w: sym.w, h: sym.h } : (([w, h]) => ({ w, h }))(defaultSize(o.kind, o.values.signalType));
    let c: Pt | null = at ? centreOnTrack(o.kind, o.values.direction ?? o.attrs.rdDirection ?? '', at, size, model.page.laneSpacing) : null;
    // a border board at the km of a signal / marker board (a level or RBC border at a marker board)
    // stands on the other side of the track instead of on top of it
    if (c && at && o.kind === 'border' && Math.abs(at.dir.y) < 0.2) {
      const side = Math.sign(c.y - at.point.y);
      const clash = [...centres.entries()].some(([other, q]) => other.kind === 'signal' && other.trackId === o.trackId && Math.abs(q.x - c!.x) < size.w && Math.sign(q.y - at.point.y) === side);
      if (clash && side !== 0) {
        c = { x: c.x, y: at.point.y - (c.y - at.point.y) };
        flipped.add(o);
      }
    }
    if (c && at && (o.kind === 'signal' || o.kind === 'border') && Math.abs(at.dir.y) < 0.2) {
      const side = Math.sign(c.y - at.point.y);
      const near = frames.some((f) => f.track === o.trackId && Math.abs(f.y - at.point.y) < 1 && f.x0 < c!.x + size.w / 2 - 2 && f.x1 > c!.x - size.w / 2 + 2);
      const inner = side > 0 ? c.y - size.h / 2 - at.point.y : at.point.y - (c.y + size.h / 2);
      if (side !== 0 && near && inner < BALISE_FRAME_HALF + 1) c = { x: c.x, y: c.y + side * (BALISE_FRAME_HALF + 1 - inner) };
    }
    if (o.x !== undefined || o.y !== undefined) c = { x: o.x ?? c?.x ?? 0, y: o.y ?? c?.y ?? 0 };
    if (!c) {
      parking.push(o);
      continue;
    }
    centres.set(o, c);
    place(o, c, sym, size);
  }
  function place(o: ScriptObject, c: Pt, sym: ReturnType<Symbols['forItem']>, size: { w: number; h: number }): void {
    b.useId(scriptCellId(o.key));
    if (sym) {
      // signals and marker boards show their ID on the side away from the track (a nominal signal
      // stands below a left-to-right track: ID below; a reverse one above: ID above)
      const signal = o.kind === 'signal' || o.kind === 'border';
      // a train shows its ID and its direction of travel (the library text says only "ETCS L2")
      const trainLabel = o.kind === 'train' ? ((o.values.direction ?? o.attrs.rdDirection) === 'reverse' ? `◀ ${ID_PLACEHOLDER}` : `${ID_PLACEHOLDER} ▶`) : null;
      // a border shows the transition it stands for after its ID ("LT1 L1→L2")
      const transition = o.kind === 'border' ? borderTransitionText(o.values) : '';
      const label: Record<string, string> = signal ? { label: transition ? `${ID_PLACEHOLDER} ${transition}` : ID_PLACEHOLDER, placeholders: '1' } : trainLabel ? { label: trainLabel, placeholders: '1' } : {};
      b.symbol(sym, { ...dataAttrs(o, `symbol:${symbols.titleFor(o) ?? ''}`), ...label }, c, o.id, signal ? signalLabelStyle(flipped.has(o) ? ((o.values.direction ?? '') === 'reverse' ? 'nominal' : 'reverse') : (o.values.direction ?? '')) : trainLabel ? TRAIN_LABEL_STYLE : '');
    } else {
      const at = layout.onTrack.get(o)?.point;
      const below = o.kind === 'axleCounter' && !!at && near(reverseSignals, at) && !near(nominalSignals, at);
      b.vertex(dataAttrs(o, `shape:${o.kind}:${o.values.signalType ?? ''}`), below ? AXLE_COUNTER_LABEL_BELOW : fallbackStyle(o.kind), c, size, true);
    }
    count(counts, o.kind);
  }
  // balise groups around their balises
  for (const o of model.objects) {
    if (o.kind !== 'baliseGroup') continue;
    const g = o as BaliseGroupObject;
    const pts = g.members.map((m) => centres.get(m)).filter((p): p is Pt => !!p);
    const at = layout.onTrack.get(g);
    let c: Pt | null = at ? at.point : null;
    let size = { w: 24, h: 24 };
    if (pts.length > 0) {
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      size = { w: Math.max(...xs) - Math.min(...xs) + 24, h: Math.max(...ys) - Math.min(...ys) + 24 };
      c = { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 };
    }
    if (g.x !== undefined || g.y !== undefined) c = { x: g.x ?? c?.x ?? 0, y: g.y ?? c?.y ?? 0 };
    if (!c) {
      parking.push(g);
      continue;
    }
    b.useId(scriptCellId(g.key));
    b.vertex(dataAttrs(g, 'baliseGroup'), BALISE_GROUP_STYLE, c, size, true, true);
    count(counts, 'baliseGroup');
  }
  // objects without a place: a row below the drawing
  // RBCs: in a row above the layout, centred over it (the radio block centre "over" its line)
  const rbcs = parking.filter((o) => o.kind === 'rbc');
  if (rbcs.length > 0) {
    const geos = [...layout.tracks.values()];
    const top = geos.length > 0 ? Math.min(...geos.map((g) => Math.min(g.start.y, g.end.y))) : model.page.originY;
    const left = geos.length > 0 ? Math.min(...geos.map((g) => Math.min(g.start.x, g.end.x))) : model.page.originX;
    const right = geos.length > 0 ? Math.max(...geos.map((g) => Math.max(g.start.x, g.end.x))) : left;
    rbcs.forEach((o, i) => {
      const sym = symbols.forItem(o);
      const size = sym ? { w: sym.w, h: sym.h } : (([w, h]) => ({ w, h }))(defaultSize(o.kind, o.values.signalType));
      // several RBCs (RBC-RBC handover): each over its share of the line, far enough apart that an
      // interlocking or an NRBC link fits between them and their radio links stay apart
      const spacing = Math.max(120, (right - left) / rbcs.length);
      place(o, { x: (left + right) / 2 + (i - (rbcs.length - 1) / 2) * spacing, y: Math.max(size.h / 2 + 4, top - 70 - RBC_BAND) }, sym, size);
    });
  }
  const others = parking.filter((o) => o.kind !== 'rbc');
  if (others.length > 0) {
    const y = b.maxY() + 80;
    others.forEach((o, i) => {
      const sym = symbols.forItem(o);
      const size = sym ? { w: sym.w, h: sym.h } : (([w, h]) => ({ w, h }))(defaultSize(o.kind, o.values.signalType));
      place(o, { x: model.page.originX + 30 + i * 80, y }, sym, size);
    });
  }

  registerDrawioCodecs();
  const scratch = new GraphDataModel();
  importDrawioXmlIntoModel(b.toXml(), scratch);
  // the IDs free to place (sections, axle counters, points, balise groups...) clear of the rest
  scratch.beginUpdate();
  try {
    scaleTrains(model, scratch);
    placeLabels(scratch);
    // then the trains' IDs, clear of the labels just placed (a border board's next to the train)
    const trains = model.objects.filter((o) => o.kind === 'train').map((o) => scratch.getCell(scriptCellId(o.key))).filter((c): c is NonNullable<typeof c> => !!c);
    if (trains.length > 0) placeLabels(scratch, new Set(trains));
  } finally {
    scratch.endUpdate();
  }

  // routes through the drawn topology
  if (model.routes.length > 0) {
    const objects = collectObjects(scratch);
    const index = indexObjects(objects);
    const topo = buildTopology(objects);
    scratch.beginUpdate();
    try {
      const layer = ensureRoutesLayer(scratch);
      const entryCount = new Map<string, number>();
      for (const r of model.routes) {
        const entry = index.get('signal')?.get(r.from.toUpperCase());
        const exit = index.get('signal')?.get(r.to.toUpperCase());
        const values: Record<string, string> = { ...r.values };
        let line: Pt[] | null = null;
        if (entry && exit) {
          const paths = findRoutePaths(topo, entry, exit, { maxPaths: 16, passShuntingSignals: true }).paths;
          const path = choosePath(paths, r.via, r.sections);
          if (path) {
            line = path.line;
            values.points = formatPointsList(path.points);
            values.sections = path.sections.join(', ');
            values.overlap = path.overlap.join(', ');
            values.length = formatStoredNumber(Math.round(path.metres));
          } else {
            const a = entry.cell.getGeometry();
            const z = exit.cell.getGeometry();
            if (a && z) line = [{ x: a.x + a.width / 2, y: a.y + a.height / 2 }, { x: z.x + z.width / 2, y: z.y + z.height / 2 }];
            issues.push({
              severity: 'warning',
              path: r.path,
              message: `Route ${r.id}: no path from ${r.from} to ${r.to}${r.via?.length ? ` via ${formatPointsList(r.via)}` : ''} in the drawing (signal directions, points); drawn as a straight line`,
            });
            if (r.via) values.points = formatPointsList(r.via);
          }
        }
        if (r.overlap) values.overlap = r.overlap.join(', ');
        if (r.sections && !values.sections) values.sections = r.sections.join(', ');
        const value = buildDataValue('', { kind: 'route', values }) as Element;
        value.setAttribute('label', ID_PLACEHOLDER);
        value.setAttribute('placeholders', '1');
        value.setAttribute(SCRIPT_ATTR, r.key);
        value.setAttribute(SCRIPT_SHAPE_ATTR, 'route');
        const geo = routeGeometry(line ?? [{ x: 0, y: 0 }, { x: 40, y: 0 }]);
        // routes from the same entry signal: their IDs one after the other, not on top of each other
        const sameEntry = (entryCount.get(r.from.toUpperCase()) ?? 0) + 1;
        entryCount.set(r.from.toUpperCase(), sameEntry);
        geo.x = Math.min(0.6, geo.x + (sameEntry - 1) * 0.15);
        const edge = new Cell(value, geo, routeEdgeStyle());
        edge.setEdge(true);
        edge.setId(scriptCellId(r.key));
        scratch.add(layer, edge);
        count(counts, 'route');
      }
    } finally {
      scratch.endUpdate();
    }
  }
  return { model: scratch, layout, issues, counts };
}

function choosePath(paths: RoutePath[], via: ScriptModel['routes'][number]['via'], sections: string[] | null): RoutePath | null {
  let list = paths;
  if (via && via.length > 0) {
    list = list.filter((p) => via.every((v) => p.points.some((q) => q.id.toUpperCase() === v.id.toUpperCase() && q.position === v.position)));
  }
  if (sections && sections.length > 0) {
    const want = sections.map((s) => s.toUpperCase()).join(',');
    const exact = list.find((p) => p.sections.map((s) => s.toUpperCase()).join(',') === want);
    if (exact) return exact;
  }
  return list[0] ?? null;
}
