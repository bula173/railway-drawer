/**
 * @file library-tools.ts
 * @brief The palette's ready-made elements for the AI tools: the libraries of the Shapes tab
 *        (ERTMS, ERTMS/ETCS extra, Polish signalling (PKP PLK), Track layout, the draw.io General /
 *        Misc / Advanced / Basic / Arrows / Flowchart palettes, user libraries) plus, on request,
 *        the 500+ draw.io "More shapes" libraries (UML, BPMN, network…, lazy chunks). Tools:
 *        list_libraries, list_library_shapes, search_shapes; shared with add_shapes: shape
 *        resolution (library shape id / title / search words / draw.io style), the railway kind,
 *        ports and standard size of an entry, and the palette-drop preparation of new cells
 *        (railway data + free ids, like prepareRailwayInsert).
 */
import type { Cell, GraphDataModel } from '@maxgraph/core';
import { hasPalette, loadPalette, loadPaletteCatalogue } from '../drawio-shapes/palettes';
import type { PaletteEntry } from '../drawio-shapes/palettes';
import { isErtmsLibraryEntry, kindForPaletteEntry, kindForStyle } from '../railway/catalogue';
import type { KindId } from '../railway/catalogue';
import { prepareClonedCells } from '../railway/clone';
import { handOfLegCell } from '../railway/hand';
import { applyPresetToNewCells } from '../railway/object-data';
import { standardSize, symbolClassOf } from '../railway/symbol-sizes';
import { resolveShape, searchShapes } from './shape-search';
import type { AiTarget, CatalogShape } from './target';
import { fail, ok } from './tool-kit';
import type { Executor } from './tool-kit';

/** Order and grouping of the app's libraries (ids of CatalogShape.library). */
const LIBRARY_ORDER: ReadonlyArray<{ id: string; group: 'railway' | 'general' }> = [
  { id: 'ertms', group: 'railway' },
  { id: 'etcs-extra', group: 'railway' },
  { id: 'rail-pl', group: 'railway' },
  { id: 'track-layout', group: 'railway' },
  { id: 'general', group: 'general' },
  { id: 'misc', group: 'general' },
  { id: 'advanced', group: 'general' },
  { id: 'basic', group: 'general' },
  { id: 'arrows2', group: 'general' },
  { id: 'flowchart', group: 'general' },
  { id: 'arrows', group: 'general' },
];

const DRAWIO_PREFIX = 'drawio:';

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'library';

/** Library id of a catalogue shape (older catalogues without `library`: the palette title's slug). */
export function libraryIdOf(shape: CatalogShape): string {
  return shape.library ?? slug(shape.palette);
}

export async function catalogShapes(target: AiTarget): Promise<CatalogShape[]> {
  return target.catalog ? target.catalog.all() : [];
}

export interface LibraryInfo {
  id: string;
  title: string;
  group: 'railway' | 'general' | 'user' | 'drawio';
  count: number;
}

/** The app's libraries (catalogue order: railway, draw.io palettes, user libraries). */
export function appLibraries(shapes: CatalogShape[]): LibraryInfo[] {
  const byId = new Map<string, LibraryInfo>();
  for (const s of shapes) {
    const id = libraryIdOf(s);
    const info = byId.get(id);
    if (info) info.count++;
    else byId.set(id, { id, title: s.palette, group: id.startsWith('user:') ? 'user' : (LIBRARY_ORDER.find((l) => l.id === id)?.group ?? 'general'), count: 1 });
  }
  const rank = (id: string): number => {
    const i = LIBRARY_ORDER.findIndex((l) => l.id === id);
    return i >= 0 ? i : LIBRARY_ORDER.length + (id.startsWith('user:') ? 1 : 0);
  };
  return [...byId.values()].sort((a, b) => rank(a.id) - rank(b.id));
}

// ---- entry facts ------------------------------------------------------------------------------

/** Connection points of a style (`points=[[x,y],…]`, fractions of the box). */
function portsOfStyle(style: string): number[][] | null {
  const m = /(?:^|;)points=(\[\[[^;]*\]\])/.exec(style);
  if (!m) return null;
  try {
    const list = JSON.parse(m[1]) as unknown;
    if (!Array.isArray(list)) return null;
    return list.filter((p): p is number[] => Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number').map((p) => [p[0], p[1]]);
  } catch {
    return null;
  }
}

export interface EntryFacts {
  /** Railway object kind of the shape (signal, balise, points…), when it is a railway object. */
  kind?: KindId;
  signalType?: string;
  /** Box of the symbol size standard (railway symbols with a standard class). */
  standardSize?: { w: number; h: number };
  /** Connection points ([x, y] fractions of the box); none = anywhere on the outline. */
  ports?: number[][];
}

export function entryFacts(entry: PaletteEntry): EntryFacts {
  const out: EntryFacts = {};
  const preset = isErtmsLibraryEntry(entry) ? kindForPaletteEntry(entry) : null;
  const xml = entry.xml ?? '';
  const xmlKind = /\brdKind="([A-Za-z]+)"/.exec(xml)?.[1];
  const kind = (preset?.kind ?? xmlKind ?? kindForStyle(entry.style ?? '')?.kind) as KindId | undefined;
  if (kind) out.kind = kind;
  const signalType = preset?.values?.signalType ?? /\brdSignalType="([A-Za-z]+)"/.exec(xml)?.[1];
  if (signalType) out.signalType = signalType;
  const cls = symbolClassOf(kind ?? null, signalType ?? '');
  if (cls) out.standardSize = standardSize(cls);
  const style = entry.style ?? /\bstyle="([^"]*)"/.exec(xml)?.[1] ?? '';
  const ports = portsOfStyle(style);
  if (ports && ports.length > 0) out.ports = ports;
  return out;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** One shape of a tool result. */
export function shapeRow(entry: PaletteEntry, library: string, libraryTitle?: string): Record<string, unknown> {
  const facts = entryFacts(entry);
  return {
    id: entry.id,
    title: entry.title,
    library,
    ...(libraryTitle ? { libraryTitle } : {}),
    width: r1(entry.width),
    height: r1(entry.height),
    ...(facts.kind ? { kind: facts.kind } : {}),
    ...(facts.signalType ? { signalType: facts.signalType } : {}),
    ...(facts.standardSize ? { standardSize: facts.standardSize } : {}),
    ...(facts.ports ? { ports: facts.ports } : {}),
  };
}

// ---- draw.io "More shapes" libraries (lazy) ------------------------------------------------------

const drawioCatalogue = () => import('../drawio-shapes/palettes/shape-catalogue');

async function drawioLibrary(id: string) {
  const { listShapeLibraries } = await drawioCatalogue();
  const libs = await listShapeLibraries();
  return libs.find((l) => l.id === id) ?? libs.find((l) => l.title.toLowerCase() === id.toLowerCase()) ?? null;
}

/** A draw.io palette entry by its id (`<palette>-<index>-<slug>`), loading only its palette. */
async function drawioEntryById(id: string): Promise<{ entry: PaletteEntry; library: string } | null> {
  const m = /^(.+?)-(\d+)-/.exec(id) ?? /^(.+)-(\d+)-/.exec(id);
  if (!m) return null;
  try {
    if (!(await hasPalette(m[1]))) return null;
    const def = await loadPalette(m[1]);
    const entry = def.entries.find((e) => e.id === id) ?? def.entries[Number(m[2])];
    if (!entry || entry.id !== id) return null;
    const cat = await loadPaletteCatalogue();
    return { entry, library: `${DRAWIO_PREFIX}${cat.palettes.find((p) => p.id === m[1])?.library ?? m[1]}` };
  } catch {
    return null;
  }
}

// ---- shape resolution -----------------------------------------------------------------------------

export interface ResolvedShape {
  entry: PaletteEntry;
  /** Library id ('' for draw.io style strings and basic words). */
  library: string;
}

/**
 * The entry for an add_shapes `shape`: a library shape id (app libraries, then draw.io "More
 * shapes" palette entry ids), a draw.io style string, an exact title, a basic word, else the best
 * search hit (within `library` when given). Null when nothing fits.
 */
export async function resolveLibraryShape(target: AiTarget, shape: string, library?: string): Promise<ResolvedShape | null> {
  const q = shape.trim();
  if (!q) return null;
  const all = await catalogShapes(target);
  const byName = all.find((s) => s.name === q);
  if (byName) return { entry: byName.entry, library: libraryIdOf(byName) };
  if (!/[=;]/.test(q) && /-\d+-/.test(q)) {
    const drawio = await drawioEntryById(q);
    if (drawio) return drawio;
  }
  const scoped = library && !library.startsWith(DRAWIO_PREFIX) ? all.filter((s) => libraryIdOf(s) === library) : all;
  if (library?.startsWith(DRAWIO_PREFIX) && !/[=;]/.test(q)) {
    const { searchShapes: searchDrawio } = await drawioCatalogue();
    const lib = library.slice(DRAWIO_PREFIX.length);
    const hits = await searchDrawio(q, { limit: 20, libraries: [lib] });
    const exact = hits.find((h) => h.entry.title.toLowerCase() === q.toLowerCase()) ?? hits[0];
    if (exact) return { entry: exact.entry, library };
  }
  const entry = resolveShape(scoped, q) ?? (scoped !== all ? resolveShape(all, q) : null);
  if (!entry) return null;
  const owner = all.find((s) => s.entry === entry);
  return { entry, library: owner ? libraryIdOf(owner) : '' };
}

/**
 * Palette-drop preparation of new (not yet inserted) cells of `entry`: ERTMS library objects get
 * their kind, preset values and a free id; cells of other libraries keep their railway data and get
 * free ids (references between them follow), like the Shapes tab's prepareRailwayInsert.
 */
export function prepareLibraryCells(model: GraphDataModel, cells: Cell[], entry: PaletteEntry): void {
  if (!isErtmsLibraryEntry(entry)) {
    prepareClonedCells(model, cells);
    return;
  }
  const preset = kindForPaletteEntry(entry);
  if (!preset || cells.length !== 1) return;
  const hand = preset.kind === 'points' ? handOfLegCell(cells[0]) : null;
  applyPresetToNewCells(model, cells, hand ? { ...preset, values: { ...preset.values, hand } } : preset);
}

// ---- tools ------------------------------------------------------------------------------------------

export const listLibraries: Executor = async (target, input) => {
  const libs = appLibraries(await catalogShapes(target));
  const result: Record<string, unknown> = { libraries: libs };
  if (input.includeDrawio === true) {
    const { listShapeLibraries } = await drawioCatalogue();
    const query = typeof input.query === 'string' ? input.query.toLowerCase().trim() : '';
    const drawio = (await listShapeLibraries())
      .filter((l) => !query || `${l.id} ${l.title} ${l.category}`.toLowerCase().includes(query))
      .map((l) => ({ id: `${DRAWIO_PREFIX}${l.id}`, title: l.title, group: 'drawio', category: l.category, count: l.count }));
    result.drawioLibraries = drawio;
  } else {
    result.more = 'draw.io "More shapes" libraries (UML, BPMN, network, cloud, electrical…): list_libraries {includeDrawio: true}';
  }
  return ok(`Listed ${libs.length} libraries${Array.isArray(result.drawioLibraries) ? ` + ${(result.drawioLibraries as unknown[]).length} draw.io libraries` : ''}`, result);
};

export const listLibraryShapes: Executor = async (target, input) => {
  const library = String(input.library).trim();
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  const offset = typeof input.offset === 'number' ? input.offset : 0;
  const limit = typeof input.limit === 'number' ? input.limit : 60;
  let rows: Array<Record<string, unknown>>;
  let title = library;
  if (library.startsWith(DRAWIO_PREFIX)) {
    const lib = (await drawioLibrary(library.slice(DRAWIO_PREFIX.length))) ?? fail(`unknown draw.io library ${library}: see list_libraries {includeDrawio: true}`);
    title = lib.title;
    const { paletteEntries } = await drawioCatalogue();
    const entries: PaletteEntry[] = [];
    for (const p of lib.palettes) entries.push(...(await paletteEntries(p)));
    const shapes: CatalogShape[] = entries.map((entry) => ({ name: entry.id, title: entry.title, palette: lib.title, entry, library }));
    const hits = query ? searchShapes(shapes, query, 10_000) : shapes;
    rows = hits.map((s) => shapeRow(s.entry, library));
  } else {
    const all = await catalogShapes(target);
    const libs = appLibraries(all);
    const info = libs.find((l) => l.id === library) ?? libs.find((l) => l.title.toLowerCase() === library.toLowerCase());
    if (!info) fail(`unknown library "${library}"; libraries: ${libs.map((l) => l.id).join(', ')} (or drawio:<id> from list_libraries {includeDrawio: true})`);
    title = info!.title;
    const shapes = all.filter((s) => libraryIdOf(s) === info!.id);
    const hits = query ? searchShapes(shapes, query, 10_000) : shapes;
    rows = hits.map((s) => shapeRow(s.entry, info!.id));
  }
  const page = rows.slice(offset, offset + limit);
  return ok(`Library "${title}": ${page.length} of ${rows.length} shape(s)${query ? ` for "${query}"` : ''}`, {
    library,
    title,
    total: rows.length,
    offset,
    shapes: page,
    ...(offset + limit < rows.length ? { next: offset + limit } : {}),
  });
};

export const searchShapesTool: Executor = async (target, input) => {
  const query = String(input.query);
  const limit = typeof input.limit === 'number' ? input.limit : 12;
  const library = typeof input.library === 'string' && input.library.trim() ? input.library.trim() : '';
  const rows: Array<Record<string, unknown>> = [];
  if (!library.startsWith(DRAWIO_PREFIX)) {
    const all = await catalogShapes(target);
    const scoped = library ? all.filter((s) => libraryIdOf(s) === library || s.palette.toLowerCase() === library.toLowerCase()) : all;
    if (library && scoped.length === 0) fail(`unknown library "${library}": see list_libraries`);
    for (const s of searchShapes(scoped, query, limit)) rows.push(shapeRow(s.entry, libraryIdOf(s), s.palette));
  }
  if (rows.length < limit && (input.includeDrawio === true || library.startsWith(DRAWIO_PREFIX))) {
    const { searchShapes: searchDrawio } = await drawioCatalogue();
    const hits = await searchDrawio(query, { limit: limit - rows.length, ...(library ? { libraries: [library.slice(DRAWIO_PREFIX.length)] } : {}) });
    for (const h of hits) rows.push(shapeRow(h.entry, `${DRAWIO_PREFIX}${h.library}`));
  }
  return ok(`Searched shapes "${query}": ${rows.length} found`, {
    results: rows,
    ...(rows.length === 0 && input.includeDrawio !== true ? { hint: 'nothing in the app libraries; try other words, list_libraries, or includeDrawio: true' } : {}),
  });
};
