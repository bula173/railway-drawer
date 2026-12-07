/**
 * @file document-diff.ts
 * @brief Version comparison of two whole .drawio files: drawing pages matched by `<diagram id>`
 *        (else by name), per page the cell diff of the scenario engine (scenarios/scenario-diff.ts:
 *        added / removed / moved / changed by cell id, O(n)), grouped by object with railway
 *        semantics ("S2: aspects 3 → 4", "TC3 removed", "Route R2: points W1 normal → reverse").
 *
 * Pure (DOMParser, no maxGraph, no DOM insertion): used by the compare view (compare-view.ts) and
 * the change-list exports (change-list.ts). Scenario step pages are not drawing pages (the
 * scenario section claims them) and are not compared; review data (rdReview) is not a drawing
 * change either.
 */
import { ProjectService } from '../../services/project-service';
import { buildDiffHighlightXml, cellDisplayName, diffSnapshots, edgePolyline, parseSnapshotCells } from '../../scenarios/scenario-diff';
import type { CellChange, CellChangeKind, SnapshotCell, SnapshotDiff } from '../../scenarios/scenario-diff';
import { ID_ATTR, KIND_ATTR, KINDS, getKind } from '../../railway/catalogue';
import { parsePointsList } from '../../railway/routes';

export const EMPTY_MODEL_XML = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';

/** One drawing page of a compared file. */
export interface ComparablePage {
  /** `<diagram id>` ('' when none). */
  id: string;
  name: string;
  /** Position among the drawing pages (0 = main page). */
  index: number;
  /** `<mxGraphModel>` XML. */
  xml: string;
}

export interface ComparableDoc {
  name: string;
  pages: ComparablePage[];
}

export type PageStatus = 'unchanged' | 'changed' | 'added' | 'removed';

/** Kind of an object in the change list: a railway kind id, or one of these. */
export type ObjectKind = string;
export const OTHER_KINDS: Readonly<Record<'shape' | 'connector' | 'page', string>> = { shape: 'Shape', connector: 'Connector', page: 'Page' };

export interface ObjectChange {
  /** Stable key (page key + cell id). */
  key: string;
  pageKey: string;
  pageName: string;
  /** The object's cell id ('' for page rows). */
  cellId: string;
  /** Railway kind id (`signal`, `route`, …) or `shape` / `connector` / `page`. */
  objectKind: ObjectKind;
  kindLabel: string;
  /** "S2", "Route R2", "Hexagon 5", `Page "Main"`. */
  title: string;
  change: CellChangeKind;
  /** "aspects 3 → 4", "moved", … (empty for added / removed). */
  details: string[];
  /** One line: "S2: aspects 3 → 4" / "TC3 removed". */
  summary: string;
}

export interface PageDiff {
  key: string;
  before: ComparablePage | null;
  after: ComparablePage | null;
  /** Shown name (the newer one). */
  name: string;
  renamed: boolean;
  status: PageStatus;
  diff: SnapshotDiff;
  objects: ObjectChange[];
}

export interface DocumentDiff {
  pages: PageDiff[];
  /** Page rows (added / removed / renamed pages) then every page's objects, in page order. */
  changes: ObjectChange[];
  counts: Record<CellChangeKind, number>;
}

// ---- reading ------------------------------------------------------------------------------------

function parseDiagram(xml: string): Element | null {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) return null;
  return doc.documentElement?.nodeName === 'diagram' ? doc.documentElement : null;
}

/**
 * The drawing pages of a project file's text (draw.io `<mxfile>`, a bare model; compressed pages
 * are inflated). Rejects with a readable message when the file is not a diagram.
 */
export async function readComparable(xml: string): Promise<ComparableDoc> {
  const parsed = await new ProjectService().parseProjectXml(xml);
  return comparableFromParts(parsed.metadata.name, parsed.pageId, parsed.graphXml, parsed.extraPages);
}

/** The drawing pages of a file's parts: the main page model and the kept pages (`<diagram>` XML). */
export async function comparableFromParts(name: string, pageId: string | null, mainXml: string, extraPages: readonly string[]): Promise<ComparableDoc> {
  const project = new ProjectService();
  const pages: ComparablePage[] = [{ id: pageId ?? '', name, index: 0, xml: mainXml }];
  for (const [i, pageXml] of extraPages.entries()) {
    const diagram = parseDiagram(pageXml);
    if (!diagram) continue;
    let model: string | null = null;
    try {
      model = await project.extractDiagramModelXml(diagram);
    } catch {
      model = null;
    }
    pages.push({ id: diagram.getAttribute('id') ?? '', name: diagram.getAttribute('name') || `Page ${i + 2}`, index: i + 1, xml: model ?? EMPTY_MODEL_XML });
  }
  return { name, pages };
}

/** Pairs of pages: by id, then by unique name, then the two main pages. */
export function matchPages(before: ComparablePage[], after: ComparablePage[]): Array<[ComparablePage | null, ComparablePage | null]> {
  const pairs = new Map<ComparablePage, ComparablePage>();
  const used = new Set<ComparablePage>();
  const byId = new Map(before.filter((p) => p.id).map((p) => [p.id, p]));
  for (const a of after) {
    const b = a.id ? byId.get(a.id) : undefined;
    if (b && !used.has(b)) {
      pairs.set(a, b);
      used.add(b);
    }
  }
  const nameCount = (pages: ComparablePage[], name: string): number => pages.filter((p) => p.name === name).length;
  for (const a of after) {
    if (pairs.has(a)) continue;
    const b = before.find((p) => !used.has(p) && p.name === a.name);
    if (b && nameCount(before, a.name) === 1 && nameCount(after, a.name) === 1) {
      pairs.set(a, b);
      used.add(b);
    }
  }
  const mainA = after.find((p) => p.index === 0);
  const mainB = before.find((p) => p.index === 0);
  if (mainA && mainB && !pairs.has(mainA) && !used.has(mainB)) {
    pairs.set(mainA, mainB);
    used.add(mainB);
  }
  const out: Array<[ComparablePage | null, ComparablePage | null]> = after.map((a) => [pairs.get(a) ?? null, a]);
  // removed pages after the page that preceded them in the old file
  for (const b of before) {
    if (used.has(b)) continue;
    const prevIndex = out.findIndex(([ob]) => ob && ob.index === b.index - 1);
    out.splice(prevIndex >= 0 ? prevIndex + 1 : out.length, 0, [b, null]);
  }
  return out;
}

// ---- railway semantics ---------------------------------------------------------------------------

const KIND_ORDER = new Map(KINDS.map((k, i) => [k.id as string, i]));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function short(value: string): string {
  const v = value.replace(/\s+/g, ' ').trim();
  if (!v) return '—';
  return v.length > 40 ? `${v.slice(0, 39)}…` : v;
}

/** Human field name of a data attribute of `kind` (`rdAspects` -> `aspects`). */
function fieldName(kind: string, attr: string): string {
  const field = getKind(kind)?.fields.find((f) => f.attr === attr);
  if (field) return field.label.toLowerCase();
  if (/^rd[A-Z]/.test(attr)) return attr.charAt(2).toLowerCase() + attr.slice(3);
  return attr;
}

/** "points W1 normal → reverse", "points W3 added (reverse)", "points W2 removed". */
export function describePointsChange(oldText: string, newText: string): string[] {
  const a = new Map(parsePointsList(oldText).entries.map((e) => [e.id, e.position]));
  const b = new Map(parsePointsList(newText).entries.map((e) => [e.id, e.position]));
  const out: string[] = [];
  for (const [id, pos] of b) {
    const was = a.get(id);
    if (was === undefined) out.push(`points ${id} added (${pos})`);
    else if (was !== pos) out.push(`points ${id} ${was} → ${pos}`);
  }
  for (const id of a.keys()) if (!b.has(id)) out.push(`points ${id} removed`);
  return out.length ? out : [`points ${short(oldText)} → ${short(newText)}`];
}

/** "<field> old → new" for every changed data attribute (`attrs`: raw attribute names). */
export function describeDataChanges(kind: string, before: Record<string, string>, after: Record<string, string>, attrs: string[]): string[] {
  const out: string[] = [];
  for (const attr of attrs) {
    const o = before[attr] ?? '';
    const n = after[attr] ?? '';
    if (o === n) continue;
    if (attr === KIND_ATTR) out.push(`kind ${short(o)} → ${short(n)}`);
    else if (attr === 'rdPoints' && (kind === 'route' || before[KIND_ATTR] === 'route')) out.push(...describePointsChange(o, n));
    else if (attr === 'rdEtcs') out.push('ETCS data changed');
    else if (o.length > 60 || n.length > 60) out.push(`${fieldName(kind, attr)} changed`);
    else out.push(`${fieldName(kind, attr)} ${short(o)} → ${short(n)}`);
  }
  return out;
}

export function objectTitle(cell: SnapshotCell): { kind: ObjectKind; kindLabel: string; title: string } {
  const rawKind = cell.data[KIND_ATTR];
  if (rawKind) {
    const def = getKind(rawKind);
    const id = cell.data[ID_ATTR] ?? '';
    const kindLabel = def?.label ?? rawKind;
    const title = rawKind === 'route' ? `Route ${id || cell.id}` : id || `${kindLabel} ${cell.id}`;
    return { kind: rawKind, kindLabel, title };
  }
  return cell.edge ? { kind: 'connector', kindLabel: OTHER_KINDS.connector, title: cellDisplayName(cell) } : { kind: 'shape', kindLabel: OTHER_KINDS.shape, title: cellDisplayName(cell) };
}

/** Raw attribute name of a scenario-diff data key (`aspects` -> `rdAspects` when the cell has it). */
function attrOf(key: string, a: Record<string, string>, b: Record<string, string>): string {
  if (key in a || key in b) return key;
  const rd = `rd${key.charAt(0).toUpperCase()}${key.slice(1)}`;
  return rd;
}

const KIND_WORD: Record<CellChangeKind, string> = { added: 'added', removed: 'removed', moved: 'moved', changed: 'changed' };

/** Nearest railway object (the cell itself or an ancestor with `rdKind`) of `id`, memoized. */
function ownerFinder(cells: Map<string, SnapshotCell>): (id: string) => string {
  const memo = new Map<string, string>();
  return (id) => {
    const hit = memo.get(id);
    if (hit !== undefined) return hit;
    let owner = id;
    let guard = 0;
    for (let c = cells.get(id); c && guard++ < 100; c = cells.get(c.parent)) {
      if (c.data[KIND_ATTR]) {
        owner = c.id;
        break;
      }
    }
    memo.set(id, owner);
    return owner;
  };
}

/** The change list of one page, grouped by object (railway objects absorb their parts' changes). */
export function groupPageChanges(pageKey: string, pageName: string, beforeXml: string, afterXml: string, diff: SnapshotDiff): ObjectChange[] {
  const prev = parseSnapshotCells(beforeXml);
  const cur = parseSnapshotCells(afterXml);
  const ownerCur = ownerFinder(cur);
  const ownerPrev = ownerFinder(prev);
  interface Group {
    cellId: string;
    primary: CellChange | null;
    parts: CellChange[];
  }
  const groups = new Map<string, Group>();
  for (const change of diff.changes) {
    const owner = change.kind === 'removed' ? ownerPrev(change.id) : ownerCur(change.id);
    let group = groups.get(owner);
    if (!group) {
      group = { cellId: owner, primary: null, parts: [] };
      groups.set(owner, group);
    }
    if (owner === change.id) group.primary = change;
    else group.parts.push(change);
  }
  const out: ObjectChange[] = [];
  for (const group of groups.values()) {
    const primary = group.primary;
    const curCell = cur.get(group.cellId);
    const prevCell = prev.get(group.cellId);
    const cell = primary?.kind === 'removed' ? prevCell : (curCell ?? prevCell);
    if (!cell) continue;
    const { kind, kindLabel, title } = objectTitle(cell);
    const change: CellChangeKind = primary?.kind ?? 'changed';
    const details: string[] = [];
    if (primary && change !== 'added' && change !== 'removed' && prevCell && curCell) {
      if (primary.moved && primary.resized) details.push('moved and resized');
      else if (primary.moved) details.push('moved');
      else if (primary.resized) details.push('resized');
      if (primary.rerouted) details.push('rerouted');
      if (primary.states?.length) details.push(...primary.states);
      if (primary.labelChanged) details.push(`label "${short(prevCell.label)}" → "${short(curCell.label)}"`);
      const attrs = primary.dataKeys.map((k) => attrOf(k, prevCell.data, curCell.data));
      // a renamed object: the old ID first
      attrs.sort((a, b) => (a === ID_ATTR ? -1 : b === ID_ATTR ? 1 : 0));
      details.push(...describeDataChanges(curCell.data[KIND_ATTR] ?? prevCell.data[KIND_ATTR] ?? '', prevCell.data, curCell.data, attrs));
      if (primary.styleKeys.length) details.push(`style (${primary.styleKeys.slice(0, 4).join(', ')}${primary.styleKeys.length > 4 ? ', …' : ''})`);
    }
    // parts of a changed object (lamps, markers of a template symbol); not listed for an added / removed object
    if (change !== 'added' && change !== 'removed') {
      for (const part of group.parts) {
        const partCell = part.kind === 'removed' ? prev.get(part.id) : cur.get(part.id);
        details.push(`part ${partCell ? cellDisplayName(partCell) : part.id} ${KIND_WORD[part.kind]}`);
      }
    }
    const summary = change === 'added' || change === 'removed' ? `${title} ${change}` : `${title}: ${details.join(', ') || 'changed'}`;
    out.push({ key: `${pageKey}\u0000${group.cellId}`, pageKey, pageName, cellId: group.cellId, objectKind: kind, kindLabel, title, change, details, summary });
  }
  const isRailway = (o: ObjectChange): boolean => KIND_ORDER.has(o.objectKind);
  out.sort((a, b) => {
    if (isRailway(a) !== isRailway(b)) return isRailway(a) ? -1 : 1;
    const ka = KIND_ORDER.get(a.objectKind) ?? 99;
    const kb = KIND_ORDER.get(b.objectKind) ?? 99;
    return ka - kb || collator.compare(a.title, b.title);
  });
  return out;
}

// ---- documents -------------------------------------------------------------------------------------

function pageRow(page: PageDiff, change: CellChangeKind, summary: string, details: string[] = []): ObjectChange {
  const title = `Page "${page.name}"`;
  return { key: `${page.key}\u0000`, pageKey: page.key, pageName: page.name, cellId: '', objectKind: 'page', kindLabel: OTHER_KINDS.page, title, change, details, summary };
}

/** Compares two files' drawing pages (`before` = the older version). */
export function diffDocuments(before: ComparableDoc, after: ComparableDoc): DocumentDiff {
  const pages: PageDiff[] = [];
  const usedKeys = new Set<string>();
  for (const [b, a] of matchPages(before.pages, after.pages)) {
    const page = a ?? b!;
    let key = page.id || `#${page.index}`;
    while (usedKeys.has(key)) key += "'";
    usedKeys.add(key);
    const beforeXml = b?.xml ?? EMPTY_MODEL_XML;
    const afterXml = a?.xml ?? EMPTY_MODEL_XML;
    const diff = diffSnapshots(beforeXml, afterXml);
    const name = (a ?? b)!.name;
    const status: PageStatus = !b ? 'added' : !a ? 'removed' : diff.changes.length > 0 ? 'changed' : 'unchanged';
    const renamed = !!a && !!b && a.name !== b.name;
    pages.push({ key, before: b, after: a, name, renamed, status, diff, objects: groupPageChanges(key, name, beforeXml, afterXml, diff) });
  }
  const changes: ObjectChange[] = [];
  for (const page of pages) {
    if (page.status === 'added') changes.push(pageRow(page, 'added', `Page "${page.name}" added`));
    else if (page.status === 'removed') changes.push(pageRow(page, 'removed', `Page "${page.name}" removed`));
    else if (page.renamed) changes.push(pageRow(page, 'changed', `Page "${page.before!.name}" renamed to "${page.name}"`, [`renamed "${page.before!.name}" → "${page.name}"`]));
  }
  for (const page of pages) changes.push(...page.objects);
  const counts: Record<CellChangeKind, number> = { added: 0, removed: 0, moved: 0, changed: 0 };
  for (const c of changes) counts[c.change]++;
  return { pages, changes, counts };
}

/** The model XML shown for a page in the compare view: the newer drawing plus the highlight layer. */
export function pageHighlightXml(page: PageDiff): string {
  const beforeXml = page.before?.xml ?? EMPTY_MODEL_XML;
  const afterXml = page.after?.xml ?? EMPTY_MODEL_XML;
  return buildDiffHighlightXml(beforeXml, afterXml, page.diff);
}

/**
 * Absolute bounds (graph units) of a change's object: in the newer drawing, or where it was for a
 * removed one (its ghost); null for page rows and cells without geometry.
 */
export function changeBounds(page: PageDiff, change: ObjectChange): { x: number; y: number; width: number; height: number } | null {
  if (!change.cellId) return null;
  const xml = change.change === 'removed' ? page.before?.xml : page.after?.xml;
  if (!xml) return null;
  const cells = parseSnapshotCells(xml);
  const cell = cells.get(change.cellId);
  if (!cell) return null;
  if (cell.edge) {
    const line = edgePolyline(cells, cell);
    if (line.length === 0) return null;
    const xs = line.map((p) => p.x);
    const ys = line.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  }
  if (!cell.geometry || cell.geometry.relative) return null;
  let x = cell.geometry.x;
  let y = cell.geometry.y;
  let guard = 0;
  for (let p = cells.get(cell.parent); p && p.geometry && !p.geometry.relative && guard++ < 100; p = cells.get(p.parent)) {
    x += p.geometry.x;
    y += p.geometry.y;
  }
  return { x, y, width: cell.geometry.width, height: cell.geometry.height };
}
