/**
 * @file tools.ts
 * @brief Executors of the AI tools (tool-defs.ts) on an AiTarget (one diagram tab). Every call:
 *        input checked against the tool's JSON Schema, at most ONE undoable edit (the edits a call
 *        made are reported, so the chat can undo a whole AI turn), a compact JSON result for the
 *        model and a one-line summary for the visible log. Nothing here talks to the network.
 */
import { generateTestSpec } from './test-spec-tool';
import { onModelEvent } from '../core/graph-events';
import { InternalEvent } from '@maxgraph/core';
import type { Cell, EventObject, EventSource, Graph, GraphDataModel } from '@maxgraph/core';
import { REVERSE_FADE_OPACITY, hasReversePoints, reverseFadeSegments } from '../railway/points-fade';
import type { KindId } from '../railway/catalogue';
import { ROUTES_LAYER_ID, addRoute } from '../railway/route-store';
import { describePath, detectConflicts, findRoutePaths, routeRecords } from '../railway/routes';
import { buildInterlockingTable, computeInterlocking, conflictMatrix, formatAspect, formatFlank } from '../railway/interlocking';
import { applyObjectStates, resetAllStates, resetObjectStates, runRouteCommand } from '../railway/state-apply';
import { readAttr } from '../railway/object-data';
import { applyCouplings, applyMoves, applyTurns, explicitIds, resolveStateItems } from './step-actions';
import type { FollowReport } from './step-actions';
import { buildTopology } from '../railway/topology';
import { lintLayout } from '../railway/layout-lint';
import type { LayoutRule } from '../railway/layout-lint';
import { collectObjects, validateModel } from '../railway/validation';
import { applyNumbering, normalizeNumberingSettings, planNumbering, readNumberingSettings } from '../railway/numbering';
import type { RailObject } from '../railway/validation';
import { generateScript } from '../railway-script/generate';
import { parseScript } from '../railway-script/parse';
import { exportRailml } from '../railml/export';
import { cloneWithTerminals, createCellsForEntry } from '../ui/drawio-palette/entry-cells';
import { checkInput, describeProblems } from './schema-check';
import {
  addScenarioStep,
  buildScenario,
  createScenario,
  deleteScenarioStep,
  exportScenario,
  listScenarios,
  reorderScenarioSteps,
  updateScenario,
  updateScenarioStep,
  viewScenario,
} from './scenario-tools';
import { makeAddShapes, arrangeCells, connectCells, updateCells } from './cell-tools';
import { applyRailwayScript, describeRailwayScript, getRailwayScript, validateRailwayScript } from './script-tools';
import { listLibraries, listLibraryShapes, searchShapesTool } from './library-tools';
import { describeTemplate, insertTemplateTool, listTemplates } from './template-tools';
import type { AiTarget } from './target';
import { ToolError, describeCounts, fail, findObject, idsByKind, ok, validIdsText } from './tool-kit';
import { makePlaceOnTrack, readAnchor } from './track-tools';
import { applySuggestionTool, suggestNextObjects } from './suggestion-tools';
import { createUmlDiagram, getUmlSource, updateUmlDiagram } from './uml-tools';
import { pagesTool, tabsTool } from './page-tools';
import type { Executor, Input, ToolOutcome } from './tool-kit';
import { getToolDef } from './tool-defs';
import type { AiToolName } from './tool-defs';
import { simulateTrainRun } from './train-run-tool';
import { getSpeedProfile } from './speed-profile-tool';
import { showEtcsState } from './etcs-overlay-tool';
import { getBaliseData, recomputeBaliseData, setBalisePackets } from './etcs-tools';
import { getSkillTool } from './skills/skill-tool';

/** Most characters of text a tool returns (scripts, get_drawing). */
export const MAX_RESULT_TEXT = 100_000;
/**
 * Most characters of one export_drawing text part (drawio / svg / railML / script): well below the
 * 2 MB bridge frame even with every quote escaped; longer exports come in parts (offset / nextOffset).
 */
export const MAX_EXPORT_PART_CHARS = 600_000;

/** FNV-1a hash (hex) of a text: lets a client check that the parts it joined belong to one export. */
export function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** One part of an export text from `offset` (never splitting a surrogate pair). */
export function exportPart(text: string, offset: number, max: number): Record<string, unknown> {
  const start = Math.max(0, Math.min(offset, text.length));
  let end = Math.min(text.length, start + max);
  if (end < text.length && end > start) {
    const c = text.charCodeAt(end - 1);
    if (c >= 0xd800 && c <= 0xdbff) end--;
  }
  const more = end < text.length;
  return {
    text: text.slice(start, end),
    length: text.length,
    offset: start,
    ...(more ? { truncated: true, nextOffset: end, note: `part ${start}-${end} of ${text.length} characters: call export_drawing again with the same format and offset ${end}, then join the parts in order (check contentHash)` } : {}),
    ...(start > 0 || more ? { contentHash: textHash(text) } : {}),
  };
}

export type { ToolImage, ToolOutcome } from './tool-kit';

function cut(text: string, max = MAX_RESULT_TEXT): { text: string; truncated?: boolean; length: number } {
  return text.length > max ? { text: text.slice(0, max), truncated: true, length: text.length } : { text, length: text.length };
}

function plainLabel(graph: Graph, cell: Cell): string {
  const raw = graph.getLabel(cell);
  const text = typeof raw === 'string' ? raw : '';
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function shapeOf(cell: Cell): string {
  const style = cell.getStyle() as Record<string, unknown> | null;
  const shape = style?.shape;
  if (typeof shape === 'string' && shape) return shape.length > 60 ? `${shape.slice(0, 57)}...` : shape;
  return cell.isEdge() ? 'edge' : 'rectangle';
}

const r1 = (n: number | undefined | null): number => Math.round((Number(n) || 0) * 10) / 10;

function objectCounts(objects: RailObject[]): Partial<Record<KindId, number>> {
  const out: Partial<Record<KindId, number>> = {};
  for (const o of objects) out[o.kind.id] = (out[o.kind.id] ?? 0) + 1;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------------------------

const getDrawing: Executor = async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  const objects = collectObjects(model);
  const railwayCellIds = new Set<Cell>();
  for (const o of objects) railwayCellIds.add(o.cell);
  const maxCells = typeof input.maxCells === 'number' ? input.maxCells : 80;
  const others: Array<Record<string, unknown>> = [];
  let otherCount = 0;
  const isInsideRailway = (cell: Cell): boolean => {
    for (let p: Cell | null = cell; p; p = p.getParent()) if (railwayCellIds.has(p)) return true;
    return false;
  };
  const trackside: Array<Record<string, unknown>> = [];
  for (const layer of model.getRoot()?.children ?? []) {
    if (layer.getId() === ROUTES_LAYER_ID) continue;
    for (const cell of layer.children ?? []) {
      if (isInsideRailway(cell)) continue;
      const anchor = readAnchor(cell);
      if (anchor) {
        trackside.push({ cell: cell.getId(), ...anchor });
        continue;
      }
      otherCount++;
      if (others.length >= maxCells) continue;
      const geo = cell.getGeometry();
      const item: Record<string, unknown> = { id: cell.getId(), shape: shapeOf(cell) };
      const label = plainLabel(graph, cell);
      if (label) item.label = label;
      if (cell.isEdge()) {
        item.source = cell.getTerminal(true)?.getId() ?? null;
        item.target = cell.getTerminal(false)?.getId() ?? null;
      } else if (geo) {
        Object.assign(item, { x: r1(geo.x), y: r1(geo.y), w: r1(geo.width), h: r1(geo.height) });
      }
      if ((cell.children ?? []).length > 0) item.children = cell.children!.length;
      others.push(item);
    }
  }
  const result: Record<string, unknown> = {
    tab: target.tabName(),
    ...(target.pages ? { pages: target.pages.list().map((p) => ({ page: p.index + 1, name: p.name, ...(p.shown ? { shown: true } : {}) })) } : {}),
    railwayObjects: objectCounts(objects),
    ids: idsByKind(objects),
    ...(trackside.length > 0 ? { trackside } : {}),
    otherCells: { count: otherCount, items: others },
  };
  if (input.includeScript !== false) {
    const stored = target.scriptStore.get();
    const json = input.scriptFormat === 'json';
    const body = (text: string): Record<string, unknown> => {
      if (!json) return cut(text);
      const parsed = parseScript(text);
      return parsed.doc.errors.length > 0 ? { ...cut(text), note: 'YAML errors: returned as text' } : { data: parsed.doc.toJS() };
    };
    if (stored.trim()) {
      const session = await target.scriptSession();
      result.railwayScript = { source: 'stored', inSyncWithDrawing: !session.isDirty() && !session.status().conflict, ...body(stored) };
    } else if (objects.length > 0) {
      result.railwayScript = { source: 'generated from the drawing (the tab has no script yet)', ...body(generateScript(model, target.tabName()).text) };
    } else {
      result.railwayScript = { source: 'none', text: '' };
    }
  }
  return ok(`Read the drawing: ${describeCounts(objectCounts(objects))}${otherCount ? `, ${otherCount} other cells` : ''}`, result);
};

const deleteCells: Executor = async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  if (input.all === true) {
    const cells = (model.getRoot()?.children ?? []).flatMap((layer) => [...(layer.children ?? [])]);
    model.beginUpdate();
    try {
      if (cells.length > 0) graph.removeCells(cells, true);
    } finally {
      model.endUpdate();
    }
    if (target.scriptStore.get().trim()) target.scriptStore.set('', 'load');
    return ok(`Deleted everything (${cells.length} top-level cells)`, { deleted: cells.length, scriptCleared: true });
  }
  const ids = (input.ids as string[] | undefined) ?? [];
  if (ids.length === 0) fail('give ids or all=true');
  const objects = collectObjects(model);
  const cells = new Set<Cell>();
  const missing: string[] = [];
  for (const id of ids) {
    const byObject = findObject(objects, id).map((o) => o.cell);
    const cell = model.getCell(id);
    const layerIds = new Set((model.getRoot()?.children ?? []).map((l) => l.getId()));
    if (byObject.length > 0) byObject.forEach((c) => cells.add(c));
    else if (cell && cell !== model.getRoot() && !layerIds.has(cell.getId())) cells.add(cell);
    else missing.push(id);
  }
  if (cells.size > 0) {
    model.beginUpdate();
    try {
      graph.removeCells([...cells], true);
    } finally {
      model.endUpdate();
    }
  }
  return ok(`Deleted ${cells.size} cell(s)${missing.length ? `; not found: ${missing.join(', ')}` : ''}`, { deleted: cells.size, notFound: missing });
};

const setStates: Executor = async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  if (input.resetAll === true) {
    const changed = resetAllStates(graph);
    return ok(`Reset all states (${changed.length} cells)`, { reset: 'all', changedCells: changed.length });
  }
  const items = (input.items as Input[] | undefined) ?? [];
  if (items.length === 0) fail('give items or resetAll=true');
  const objects = collectObjects(model);
  const resolved = resolveStateItems(objects, items);
  const { stateItems, moves, turns, couplings, resetCells, problems, unknown } = resolved;
  let changed = 0;
  const follow: FollowReport[] = [];
  model.beginUpdate();
  try {
    if (resetCells.length > 0) changed += resetObjectStates(graph, resetCells).length;
    if (stateItems.length > 0) changed += applyObjectStates(graph, stateItems).length;
    changed += applyTurns(graph, turns) + applyCouplings(graph, couplings, objects);
    if (moves.length > 0) changed += applyMoves(graph, moves, objects, explicitIds(resolved), follow);
  } finally {
    model.endUpdate();
  }
  const okAll = problems.length === 0;
  return {
    ok: okAll || changed > 0,
    summary: `Set states on ${stateItems.length + resetCells.length + moves.length + turns.length + couplings.length} object(s)${problems.length ? ` (${problems.length} problem(s))` : ''}`,
    result: {
      changedCells: changed,
      problems,
      ...(turns.length > 0 ? { turned: turns.map((t) => ({ train: t.train.id, direction: t.direction, frontKm: t.km })) } : {}),
      ...(resolved.consistMoves.length > 0 ? { movedWithConsist: resolved.consistMoves } : {}),
      ...(couplings.length > 0 ? { coupled: couplings.map((c) => ({ train: readAttr(c.cell, 'rdId'), coupledTo: c.coupledTo || null })) } : {}),
      ...(follow.length > 0 ? { follow: Object.fromEntries(follow.map((f) => [f.train, f.report])) } : {}), ...(unknown.length > 0 ? { validIds: validIdsText(objects) } : {}) },
  };
};

const routesTool: Executor = async (target, input) => {
  const graph = target.graph;
  const model = graph.getDataModel();
  const objects = collectObjects(model);
  const action = String(input.action);
  const signal = (key: string): RailObject => {
    const id = input[key];
    if (typeof id !== 'string' || !id.trim()) return fail(`"${key}" (a signal id) is required for ${action}`);
    return findObject(objects, id, 'signal')[0] ?? fail(`signal ${id} not found`);
  };
  if (action === 'list') {
    const routes = routeRecords(objects);
    const conflicts = detectConflicts(routes);
    return ok(`Listed ${routes.length} route(s)`, {
      routes: routes.map((r) => ({ id: r.id, from: r.entry, to: r.exit, points: r.points.map((p) => `${p.id}:${p.position}`), sections: r.sections, overlap: r.overlap })),
      conflicts: conflicts.slice(0, 50).map((c) => ({ a: c.a.id, b: c.b.id, sharedSections: c.sharedSections, opposingPoints: c.opposingPoints })),
    });
  }
  if (action === 'find' || action === 'add') {
    const entry = signal('from');
    const exit = signal('to');
    const found = findRoutePaths(buildTopology(objects), entry, exit, { passShuntingSignals: true });
    if (action === 'find') {
      return ok(`Found ${found.paths.length} path(s) ${entry.id} → ${exit.id}`, {
        paths: found.paths.map((p, i) => ({ path: i, description: describePath(p), sections: p.sections, points: p.points.map((x) => `${x.id}:${x.position}`), metres: Math.round(p.metres) })),
        ...(found.problem ? { problem: found.problem } : {}),
      });
    }
    const index = typeof input.path === 'number' ? input.path : 0;
    const path = found.paths[index] ?? fail(found.paths.length ? `path ${index} does not exist (0..${found.paths.length - 1})` : `no path from ${entry.id} to ${exit.id}${found.problem ? `: ${found.problem}` : ''}`);
    const wanted = typeof input.id === 'string' ? input.id.trim() : '';
    if (wanted && findObject(objects, wanted, 'route').length > 0) fail(`route ${wanted} exists already`);
    const edge = addRoute(graph, path, entry, exit, wanted || undefined);
    const value = edge.getValue();
    const id = value instanceof Element ? value.getAttribute('rdId') ?? '' : '';
    return ok(`Added route ${id}: ${entry.id} → ${exit.id}`, { id, description: describePath(path) });
  }
  const routeId = typeof input.id === 'string' ? input.id : fail(`"id" (route id) is required for ${action}`);
  const route = findObject(objects, routeId, 'route')[0] ?? fail(`route ${routeId} not found`);
  const res = runRouteCommand(graph, route.cell, action as 'set' | 'occupy' | 'release');
  return ok(`Route ${route.id}: ${action}`, { id: route.id, changedCells: res.changed.length, missing: res.missing, ...(res.keptOccupied ? { keptOccupied: res.keptOccupied, note: `occupied by a train, so not ${action === 'release' ? 'freed' : 'reserved'}: ${res.keptOccupied.join(', ')}` } : {}) });
};

const renumberObjects: Executor = async (target, input) => {
  const model = target.graph.getDataModel();
  const stored = readNumberingSettings(model);
  const kindsIn = (input.kinds ?? {}) as Record<string, Record<string, unknown>>;
  const settings = normalizeNumberingSettings({
    ...stored,
    ...Object.fromEntries(['order', 'station', 'scope', 'keepLocked', 'skipTaken'].filter((k) => input[k] !== undefined).map((k) => [k, input[k]])),
    kinds: Object.fromEntries(Object.entries(stored.kinds).map(([k, c]) => [k, { ...c, ...(kindsIn[k] ?? {}) }])),
  });
  const plan = planNumbering(model, settings, target.graph.getSelectionCells());
  const rows = (status?: string) =>
    plan.rows
      .filter((r) => !status || r.status === status)
      .slice(0, 300)
      .map((r) => ({ kind: r.kind, from: r.old, to: r.next, status: r.status, ...(r.reason ? { reason: r.reason } : {}), position: r.position }));
  if (plan.conflicts > 0) {
    return { ok: false, summary: `Renumber: ${plan.conflicts} conflict(s), nothing changed`, result: { error: 'conflicting new IDs: change the conventions', conflicts: rows('conflict'), notes: plan.notes }, edits: [] };
  }
  if (input.dryRun === true) return ok(`Renumber plan: ${plan.changes} rename(s)`, { renames: rows('rename'), notes: plan.notes, changes: plan.changes });
  const result = applyNumbering(model, plan, settings);
  if (!result.ok) return fail(result.error);
  return ok(`Renumbered ${result.renamed?.length ?? 0} object(s), ${result.references} reference(s) updated`, {
    renamed: (result.renamed ?? []).slice(0, 300),
    references: result.references,
    notes: plan.notes,
  });
};

const checkDrawing: Executor = async (target) => {
  const issues = validateModel(target.graph.getDataModel());
  const errors = issues.filter((i) => i.severity === 'error').length;
  return ok(`Checks: ${errors} error(s), ${issues.length - errors} warning(s)`, {
    errors,
    warnings: issues.length - errors,
    issues: issues.slice(0, 60).map((i) => ({ severity: i.severity, rule: i.rule, message: i.message, ...(i.objectId ? { object: i.objectId } : {}) })),
  });
};

const checkLayout: Executor = async (target, input) => {
  const skip = Array.isArray(input.skip) ? (input.skip as LayoutRule[]) : [];
  const r = lintLayout(target.graph.getDataModel(), { skip, maxIssues: typeof input.maxIssues === 'number' ? input.maxIssues : 80, ...(typeof input.minSpacing === 'number' ? { minSpacing: input.minSpacing } : {}) });
  const per = Object.entries(r.counts).map(([k, v]) => `${v} ${k}`).join(', ');
  return ok(`Layout: ${r.total} issue(s)${per ? ` (${per})` : ''}`, { total: r.total, counts: r.counts, issues: r.issues, checked: r.checked });
};
function safeFileName(name: string): string {
  return (name || 'diagram').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || 'diagram';
}

const getInterlockingTable: Executor = async (target, input) => {
  const lang = input.lang === 'pl' ? 'pl' : 'en';
  const il = computeInterlocking(collectObjects(target.graph.getDataModel()));
  const table = buildInterlockingTable(il, lang);
  return ok(`Interlocking table: ${il.routes.length} route(s), ${il.conflicts.length} conflicting pair(s)`, {
    columns: table.columns,
    rows: table.rows.slice(0, 200),
    routes: il.routes.slice(0, 200).map((r) => ({
      id: r.id,
      from: r.entry,
      to: r.exit,
      points: r.points.map((p) => ({ id: p.id, position: p.position, role: p.role })),
      sections: r.sections,
      overlap: r.overlap,
      overlapPoints: r.overlapPoints.map((p) => `${p.id}:${p.position}`),
      overlapMetres: r.overlapMetres === null ? null : Math.round(r.overlapMetres),
      flank: formatFlank(r, lang),
      aspect: formatAspect(r.aspect, lang),
      ...(r.problem ? { problem: r.problem } : {}),
    })),
  });
};

const getRouteConflicts: Executor = async (target) => {
  const il = computeInterlocking(collectObjects(target.graph.getDataModel()));
  const m = conflictMatrix(il);
  return ok(`${il.conflicts.length} conflicting route pair(s) among ${il.routes.length} route(s)`, {
    conflicts: il.conflicts.slice(0, 300),
    matrix: { routes: il.routes.map((r) => r.id), cells: il.routes.length <= 60 ? m.map((row) => row.map((c) => (c === null ? null : c.join('')))) : 'too many routes (> 60)' },
  });
};

/**
 * Points in reverse fade their straight leg with a view overlay (points-fade.ts) that model exports
 * do not contain: images get the same cover lines as cells (white at the overlay opacity), so the
 * points position shows in exported PNG / SVG.
 */
export function withPointsFade(xml: string, model: GraphDataModel): string {
  if (!hasReversePoints(model)) return xml;
  const segments = reverseFadeSegments(model);
  if (segments.length === 0) return xml;
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const root = doc.getElementsByTagName('root')[0];
  const layer = Array.from(root?.children ?? []).find((el) => el.getAttribute('parent') === '0');
  if (!root || !layer) return xml;
  segments.forEach((seg, i) => {
    if (seg.line.length < 2) return;
    const cell = doc.createElement('mxCell');
    cell.setAttribute('id', `rd-points-fade-${i + 1}`);
    cell.setAttribute('style', `endArrow=none;html=1;rounded=0;strokeColor=#ffffff;strokeWidth=${seg.width + 2};opacity=${Math.round(REVERSE_FADE_OPACITY * 100)};`);
    cell.setAttribute('edge', '1');
    cell.setAttribute('parent', layer.getAttribute('id') ?? '1');
    const geo = doc.createElement('mxGeometry');
    geo.setAttribute('relative', '1');
    geo.setAttribute('as', 'geometry');
    const pt = (x: number, y: number, as?: string): Element => {
      const el = doc.createElement('mxPoint');
      el.setAttribute('x', String(Math.round(x * 100) / 100));
      el.setAttribute('y', String(Math.round(y * 100) / 100));
      if (as) el.setAttribute('as', as);
      return el;
    };
    geo.appendChild(pt(seg.line[0].x, seg.line[0].y, 'sourcePoint'));
    geo.appendChild(pt(seg.line[seg.line.length - 1].x, seg.line[seg.line.length - 1].y, 'targetPoint'));
    if (seg.line.length > 2) {
      const arr = doc.createElement('Array');
      arr.setAttribute('as', 'points');
      for (const q of seg.line.slice(1, -1)) arr.appendChild(pt(q.x, q.y));
      geo.appendChild(arr);
    }
    cell.appendChild(geo);
    root.appendChild(cell);
  });
  return new XMLSerializer().serializeToString(doc);
}

/** A draw.io model XML without one layer and its cells. */
export function withoutLayer(xml: string, layerId: string): string {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const root = doc.getElementsByTagName('root')[0];
  if (!root) return xml;
  const parentOf = (el: Element): string | null => (el.nodeName === 'mxCell' ? el.getAttribute('parent') : (el.getElementsByTagName('mxCell')[0]?.getAttribute('parent') ?? null));
  const drop = new Set([layerId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const el of Array.from(root.children)) {
      const id = el.getAttribute('id') ?? '';
      if (!drop.has(id) && drop.has(parentOf(el) ?? '')) {
        drop.add(id);
        changed = true;
      }
    }
  }
  if (drop.size === 1 && !Array.from(root.children).some((el) => el.getAttribute('id') === layerId)) return xml;
  for (const el of Array.from(root.children)) if (drop.has(el.getAttribute('id') ?? '')) root.removeChild(el);
  return new XMLSerializer().serializeToString(doc);
}

const exportDrawing: Executor = async (target, input) => {
  const format = String(input.format);
  const base = safeFileName(target.tabName());
  // the file is saved once (the first part), not again for every later part
  const download = input.download === true && !!target.download && !(typeof input.offset === 'number' && input.offset > 0);
  const model = target.graph.getDataModel();
  let text: string;
  let mime: string;
  let ext: string;
  // the route overlay (thick translucent arrows on the Routes layer) hides the layout under it:
  // left out of images unless asked for
  const imageXml = (): string => withPointsFade(input.showRoutes === true ? target.modelXml() : withoutLayer(target.modelXml(), ROUTES_LAYER_ID), model);
  if (format === 'png') {
    if (!target.renderPng) fail('PNG export is not available here');
    const data = await target.renderPng!(imageXml());
    if (download) target.download!(`${base}.png`, base64ToBlob(data, 'image/png'), 'image/png');
    return ok(`Exported PNG${download ? ' (downloaded)' : ''}`, { format, ...(download ? { downloaded: `${base}.png` } : {}) }, { mediaType: 'image/png', data });
  }
  switch (format) {
    case 'svg':
      if (!target.renderSvg) fail('SVG export is not available here');
      text = await target.renderSvg!(imageXml());
      mime = 'image/svg+xml';
      ext = 'svg';
      break;
    case 'drawio':
      text = target.projectXml();
      mime = 'application/vnd.jgraph.mxfile';
      ext = 'drawio';
      break;
    case 'railml':
      text = exportRailml(model, { title: target.tabName() }).xml;
      mime = 'application/xml';
      ext = 'railml';
      break;
    default: {
      const stored = target.scriptStore.get();
      const yaml = stored.trim() ? stored : generateScript(model, target.tabName()).text;
      if (format === 'railway-script-json') {
        const parsed = parseScript(yaml);
        if (parsed.doc.errors.length > 0) fail('the script has YAML errors');
        text = `${JSON.stringify(parsed.doc.toJS(), null, 2)}\n`;
        mime = 'application/json';
        ext = 'rdl.json';
      } else {
        text = yaml;
        mime = 'application/yaml';
        ext = 'rdl.yaml';
      }
    }
  }
  if (download) target.download!(`${base}.${ext}`, text, mime);
  const offset = typeof input.offset === 'number' ? input.offset : 0;
  if (offset > text.length) fail(`offset ${offset} is beyond the end of the export (${text.length} characters)`);
  const max = typeof input.maxChars === 'number' ? Math.min(MAX_EXPORT_PART_CHARS, input.maxChars) : MAX_EXPORT_PART_CHARS;
  const part = exportPart(text, offset, max);
  return ok(`Exported ${format}${part.truncated ? ` (part from ${offset}, ${text.length} characters in all)` : ''}${download ? ` (downloaded ${base}.${ext})` : ''}`, { format, ...part, ...(download ? { downloaded: `${base}.${ext}` } : {}) });
};

function base64ToBlob(data: string, mime: string): Blob {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

const undoTool: Executor = async (target, input) => {
  const steps = typeof input.steps === 'number' ? input.steps : 1;
  let done = 0;
  for (let i = 0; i < steps && target.canUndo(); i++) {
    target.undo();
    done++;
  }
  return ok(`Undid ${done} step(s)`, { undone: done });
};

const setTitleBlock: Executor = async (target, input) => {
  if (!target.setTitleBlock) fail('print sheets are not available here');
  const result = await target.setTitleBlock!(input);
  return ok('Title block set', result as Record<string, unknown>);
};

const exportSheetsTool: Executor = async (target, input) => {
  if (!target.exportSheets) fail('print sheets are not available here');
  const pages = Array.isArray(input.pages) ? (input.pages as number[]) : [];
  const out = await target.exportSheets!(pages);
  return ok(`Exported ${out.sheets} sheet(s) as ${out.fileName}`, out);
};

const exportDesignReportTool: Executor = async (target, input) => {
  if (!target.exportDesignReport) fail('the design report is not available here');
  const sections = Array.isArray(input.sections) ? (input.sections as string[]) : [];
  const lang = input.lang === 'pl' || input.lang === 'en' ? input.lang : undefined;
  const out = await target.exportDesignReport!(sections, lang);
  return ok(`Exported the design report (${out.pages} pages) as ${out.fileName}`, out);
};

const reviewTool =
  (op: 'list' | 'addComment' | 'setStatus', summary: (out: Record<string, unknown>) => string): Executor =>
  async (target, input) => {
    if (!target.review) fail('review comments are not available here');
    const out = await target.review![op](input);
    return ok(summary(out), out);
  };

const EXECUTORS: Record<AiToolName, Executor> = {
  get_drawing: getDrawing,
  apply_railway_script: applyRailwayScript,
  get_railway_script: getRailwayScript,
  validate_railway_script: validateRailwayScript,
  describe_railway_script: describeRailwayScript,
  add_shapes: makeAddShapes({ createCellsForEntry, cloneWithTerminals }),
  search_shapes: searchShapesTool,
  list_libraries: listLibraries,
  list_library_shapes: listLibraryShapes,
  connect_cells: connectCells,
  update_cells: updateCells,
  arrange_cells: arrangeCells,
  create_uml_diagram: createUmlDiagram,
  get_uml_source: getUmlSource,
  update_uml_diagram: updateUmlDiagram,
  pages: pagesTool,
  tabs: tabsTool,
  place_on_track: makePlaceOnTrack({ createCellsForEntry, cloneWithTerminals }),
  delete_cells: deleteCells,
  set_states: setStates,
  routes: routesTool,
  list_templates: listTemplates,
  describe_template: describeTemplate,
  insert_template: insertTemplateTool,
  check_drawing: checkDrawing,
  check_layout: checkLayout,
  get_skill: getSkillTool,
  renumber_objects: renumberObjects,
  get_interlocking_table: getInterlockingTable,
  get_route_conflicts: getRouteConflicts,
  get_balise_data: getBaliseData,
  set_balise_packets: setBalisePackets,
  recompute_balise_data: recomputeBaliseData,
  export_drawing: exportDrawing,
  undo: undoTool,
  list_scenarios: listScenarios,
  create_scenario: createScenario,
  update_scenario: updateScenario,
  add_scenario_step: addScenarioStep,
  update_scenario_step: updateScenarioStep,
  delete_scenario_step: deleteScenarioStep,
  reorder_scenario_steps: reorderScenarioSteps,
  build_scenario: buildScenario,
  view_scenario: viewScenario,
  export_scenario: exportScenario,
  simulate_train_run: simulateTrainRun,
  get_speed_profile: getSpeedProfile,
  suggest_next_objects: suggestNextObjects,
  apply_suggestion: applySuggestionTool,
  show_etcs_state: showEtcsState,
  set_title_block: setTitleBlock,
  export_sheets: exportSheetsTool,
  generate_test_spec: generateTestSpec,
  export_design_report: exportDesignReportTool,
  list_comments: reviewTool('list', (out) => `${(out.items as unknown[]).length} commented / reviewed item(s)`),
  add_comment: reviewTool('addComment', (out) => `Comment added (thread ${String(out.threadId)})`),
  set_review_status: reviewTool('setStatus', (out) => `Review status ${String(out.status)} set`),
};

/**
 * Runs tool `name` with `input` on `target`. Never throws: unknown tools, invalid input and tool
 * failures come back as `ok: false` with an `error` the model can act on.
 */
export async function executeAiTool(target: AiTarget, name: string, input: unknown): Promise<ToolOutcome> {
  const def = getToolDef(name);
  if (!def) return { ok: false, summary: `Unknown tool ${name}`, result: { error: `unknown tool "${name}"` }, edits: [] };
  const value = input ?? {};
  const problems = checkInput(value, def.input_schema);
  if (problems.length > 0) {
    return { ok: false, summary: `${def.title}: invalid input`, result: { error: `invalid input: ${describeProblems(problems)}` }, edits: [] };
  }
  const edits: object[] = [];
  const onUndo = (_s: EventSource, evt: EventObject): void => {
    const edit = evt.getProperty('edit') as object | undefined;
    if (edit) edits.push(edit);
  };
  const offUndo = name !== 'undo' ? onModelEvent(target.graph, InternalEvent.UNDO, onUndo) : () => undefined;
  try {
    const out = await EXECUTORS[def.name](target, value as Input);
    return { ...out, edits };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ToolError)) console.error('[AI] tool failed', name, error);
    return { ok: false, summary: `${def.title} failed: ${message}`, result: { error: message }, edits };
  } finally {
    offUndo();
  }
}
