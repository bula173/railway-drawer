/**
 * @file route-store.ts
 * @brief Route objects in the model: each route is an edge (kind `route`) on its own layer
 *        "Routes" (root child `rd-routes`), drawn as a translucent line beside its path (ROUTE_OFFSET) with
 *        its ID as label. The layer keeps routes apart from the drawing; View > Show Routes hides
 *        it (draw.io shows it as a normal layer). Route edges are not movable/bendable; their
 *        geometry is recomputed by "Update Route Paths" after the tracks changed.
 */
import { Cell, Geometry, Point } from '@maxgraph/core';
import type { CellStyle, Graph, GraphDataModel } from '@maxgraph/core';
import { formatStoredNumber, splitRefList } from './catalogue';
import type { Pt } from './geometry';
import { ID_PLACEHOLDER, buildDataValue, readAttr, readObjectId, setRailwayData, usedIds, nextFreeId } from './object-data';
import { renameObjectIds } from './rename-id';
import type { RoutePath } from './routes';
import { findRoutePaths, parsePointsList, routeValues } from './routes';
import { buildTopology } from './topology';
import type { RailObject } from './validation';
import { collectObjects, indexObjects } from './validation';
import { parseStyleString } from '../services/drawio-xml';

export const ROUTES_LAYER_ID = 'rd-routes';
export const ROUTE_COLOR = '#ff8f00';
/** Attribute of routes created automatically ('1'; auto-routes.ts). */
export const AUTO_ROUTE_ATTR = 'rdAutoRoute';

export function routeEdgeStyle(): CellStyle {
  const style = parseStyleString(
    `edgeStyle=none;rounded=1;html=1;endArrow=block;endFill=1;startArrow=oval;startFill=1;strokeColor=${ROUTE_COLOR};strokeWidth=3;opacity=45;` +
      // thin and translucent beside the tracks; the ID near the entry, clear of the section IDs in the middle
      `fontColor=#b35c00;fontStyle=1;fontSize=9;labelBackgroundColor=none;textOpacity=100;`
  ) as Record<string, unknown>;
  Object.assign(style, { movable: false, bendable: false, editable: false, resizable: false, connectable: false, rdRoute: 1 });
  return style as CellStyle;
}

export function getRoutesLayer(model: GraphDataModel): Cell | null {
  const cell = model.getCell(ROUTES_LAYER_ID);
  return cell && cell.getParent() === model.getRoot() ? cell : null;
}

/** The Routes layer, created (inside the caller's update) when missing. */
export function ensureRoutesLayer(model: GraphDataModel): Cell {
  const existing = getRoutesLayer(model);
  if (existing) return existing;
  const layer = new Cell('Routes');
  layer.setId(ROUTES_LAYER_ID);
  model.add(model.getRoot()!, layer);
  return layer;
}

/** Drops points that lie on the straight line between their neighbours. */
export function simplifyLine(line: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of line) {
    if (out.length > 0 && Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) < 0.5) continue;
    while (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      if (Math.abs(cross) / (Math.hypot(p.x - a.x, p.y - a.y) || 1) < 0.5) out.pop();
      else break;
    }
    out.push({ ...p });
  }
  return out;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * How far a route is drawn beside its tracks (px): on the right of its direction of travel, so a route
 * running left to right lies under the track and one running right to left above it (like the signals
 * of each direction), clear of the track and of the symbols on it.
 */
export const ROUTE_OFFSET = 46;

/**
 * `line` moved `distance` to the right of its direction of travel (screen coordinates, y down): each
 * segment parallel to its own, corners joined where the moved segments meet (mitre, at most twice the
 * distance at a sharp turn).
 */
export function offsetLine(line: Pt[], distance: number): Pt[] {
  const pts = simplifyLine(line);
  if (pts.length < 2 || distance === 0) return pts;
  // the right-hand unit normal of each segment: travelling (1, 0) its right side is (0, 1), below
  const normals = pts.slice(1).map((p, i) => {
    const dx = p.x - pts[i].x;
    const dy = p.y - pts[i].y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: -dy / len, y: dx / len };
  });
  return pts.map((p, i) => {
    const a = normals[Math.max(0, i - 1)];
    const b = normals[Math.min(normals.length - 1, i)];
    let nx = a.x + b.x;
    let ny = a.y + b.y;
    const len = Math.hypot(nx, ny);
    if (len < 1e-6) {
      nx = b.x;
      ny = b.y;
    } else {
      nx /= len;
      ny /= len;
    }
    // mitre: the corner point lies distance / cos(half the turn) away
    const cos = Math.max(0.5, nx * b.x + ny * b.y);
    return { x: p.x + (nx * distance) / cos, y: p.y + (ny * distance) / cos };
  });
}

/** The geometry of a route edge along `line` (its track path), drawn ROUTE_OFFSET beside the tracks. */
export function routeGeometry(line: Pt[]): Geometry {
  const pts = offsetLine(line, ROUTE_OFFSET);
  const geo = new Geometry();
  geo.relative = true;
  const first = pts[0] ?? { x: 0, y: 0 };
  const last = pts[pts.length - 1] ?? first;
  geo.setTerminalPoint(new Point(round(first.x), round(first.y)), true);
  geo.setTerminalPoint(new Point(round(last.x), round(last.y)), false);
  geo.points = pts.slice(1, -1).map((p) => new Point(round(p.x), round(p.y)));
  // the label near the entry signal, on the far side of the line from the track
  geo.x = -0.8;
  geo.offset = new Point(0, labelSide(pts) * 9);
  return geo;
}

/** +1 when the route's first segment runs rightwards (drawn below its track: label below it), else -1. */
function labelSide(pts: Pt[]): number {
  const a = pts[0];
  const b = pts[1];
  return !a || !b || b.x >= a.x ? 1 : -1;
}

/** A free route ID (`R1`, `R2`, ...). */
export function nextRouteId(model: GraphDataModel): string {
  return nextFreeId('route', usedIds(model, 'route'));
}

const upperId = (s: string | null | undefined): string => (s ?? '').trim().toUpperCase();
const pointsSignature = (points: ReadonlyArray<{ id: string; position: string }>): string =>
  points
    .map((p) => `${upperId(p.id)}:${p.position}`)
    .sort()
    .join(',');

/**
 * A route created automatically (auto-routes.ts, `rdAutoRoute`) for the same entry, exit and points
 * positions becomes the user's route (Route tool, AI add, suggestion) instead of a duplicate: it
 * loses the marker and takes the wanted ID (references follow, rename-id.ts). Null when there is none.
 */
function adoptAutoRoute(model: GraphDataModel, path: RoutePath, entry: RailObject, exit: RailObject, id?: string): Cell | null {
  const want = pointsSignature(path.points);
  const route = collectObjects(model).find(
    (r) =>
      r.kind.id === 'route' &&
      readAttr(r.cell, AUTO_ROUTE_ATTR) === '1' &&
      upperId(r.values.entrySignal) === upperId(entry.id) &&
      upperId(r.values.exitSignal) === upperId(exit.id) &&
      pointsSignature(parsePointsList(r.values.points).entries) === want
  );
  if (!route) return null;
  model.beginUpdate();
  try {
    setRailwayData(model, [route.cell], { attrs: { [AUTO_ROUTE_ATTR]: null } });
    const wanted = id?.trim();
    if (wanted && upperId(wanted) !== upperId(route.id)) renameObjectIds(model, [{ cell: route.cell, to: wanted }]);
  } finally {
    model.endUpdate();
  }
  return route.cell;
}

/**
 * Adds a route object for `path` (one undoable edit): the edge on the Routes layer with the
 * route data, and the route ID in the entry signal's "Routes" list.
 */
export function addRoute(graph: Graph, path: RoutePath, entry: RailObject, exit: RailObject, id?: string): Cell {
  const model = graph.getDataModel();
  const adopted = adoptAutoRoute(model, path, entry, exit, id);
  if (adopted) return adopted;
  const routeId = id?.trim() || nextRouteId(model);
  const value = buildDataValue('', { kind: 'route', values: { id: routeId, ...routeValues(path, entry, exit) } }) as Element;
  value.setAttribute('label', ID_PLACEHOLDER);
  value.setAttribute('placeholders', '1');
  const edge = new Cell(value, routeGeometry(path.line), routeEdgeStyle());
  edge.setEdge(true);
  model.beginUpdate();
  try {
    const layer = ensureRoutesLayer(model);
    model.add(layer, edge);
    const routes = splitRefList(entry.values.routes);
    if (!routes.some((r) => r.toUpperCase() === routeId.toUpperCase())) {
      setRailwayData(model, [entry.cell], { values: { routes: [...routes, routeId].join(', ') } });
    }
  } finally {
    model.endUpdate();
  }
  return edge;
}

export interface RoutePathUpdate {
  updated: number;
  /** Routes without a path in the drawing now. */
  failed: string[];
}

/**
 * Recomputes the geometry and length of every route from the drawing (one undoable edit): the path
 * with the route's sections (else the first one) between its signals. Data other than the length
 * is kept; routes without a path are listed in `failed` and unchanged.
 */
/** A geometry's points as text, to tell whether a recomputed one differs. */
function geometryKey(geo: Geometry | null): string {
  if (!geo) return '';
  const pts = [geo.sourcePoint, ...(geo.points ?? []), geo.targetPoint].map((p) => (p ? `${p.x},${p.y}` : '-'));
  return `${pts.join(' ')}|${geo.x}|${geo.offset?.x ?? 0},${geo.offset?.y ?? 0}`;
}

/**
 * Recomputes every route's geometry and length from the drawing (one undoable edit). `onlyChanged`
 * (migration, migrate.ts): routes whose geometry and length are already current are not touched and not
 * counted, so an up-to-date drawing gets no edit at all.
 */
export function updateRoutePaths(model: GraphDataModel, options: { onlyChanged?: boolean } = {}): RoutePathUpdate {
  const objects = collectObjects(model);
  const index = indexObjects(objects);
  const topo = buildTopology(objects);
  const result: RoutePathUpdate = { updated: 0, failed: [] };
  model.beginUpdate();
  try {
    for (const r of objects.filter((o) => o.kind.id === 'route')) {
      const entry = index.get('signal')?.get((r.values.entrySignal ?? '').trim().toUpperCase());
      const exit = index.get('signal')?.get((r.values.exitSignal ?? '').trim().toUpperCase());
      const paths = entry && exit ? findRoutePaths(topo, entry, exit, { maxPaths: 16 }).paths : [];
      const sections = splitRefList(r.values.sections).map((s) => s.toUpperCase());
      const path = paths.find((p) => p.sections.map((s) => s.toUpperCase()).join(',') === sections.join(',')) ?? (sections.length === 0 ? paths[0] : undefined);
      if (!path || !r.cell.isEdge()) {
        result.failed.push(r.id || readObjectId(r.cell) || String(r.cell.getId()));
        continue;
      }
      const geo = routeGeometry(path.line);
      const length = formatStoredNumber(Math.round(path.metres));
      if (options.onlyChanged && geometryKey(geo) === geometryKey(r.cell.getGeometry()) && (r.values.length ?? '') === length) continue;
      model.setGeometry(r.cell, geo);
      setRailwayData(model, [r.cell], { values: { length } });
      result.updated++;
    }
  } finally {
    model.endUpdate();
  }
  return result;
}

/** Shows or hides the Routes layer (view state saved with the file, not an undoable edit). */
export function setRoutesVisible(graph: Graph, visible: boolean): void {
  const layer = getRoutesLayer(graph.getDataModel());
  if (!layer || layer.isVisible() === visible) return;
  layer.setVisible(visible);
  graph.refresh();
}

