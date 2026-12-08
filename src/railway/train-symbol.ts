/**
 * @file train-symbol.ts
 * @brief The train as the app draws it (Railway Script, smart suggestions, railML import): the ERTMS
 *        library's train pictogram ("Train Connected": locomotive with cars, "ETCS L2" text, the
 *        direction arrow and the radio mark) with its exact cells and styles, at the standard size
 *        (symbol-sizes.json `train`). On top of the library entry:
 *        - the text shows the train's ETCS level ("ETCS L1", "NTC"; "ETCS" when unknown);
 *        - the radio mark stays only for a radio level (L2 / L3);
 *        - a length bar (a plain car body, `rdTrainBar=1`) behind the pictogram: the pictogram keeps
 *          its size at the front end, the bar runs back to the tail, so a long train is drawn to
 *          scale without stretching the pictogram (trainBarSpan);
 *        - a reverse train is the mirror image (every cell mirrored inside its parent, the pictures
 *          flipped: flipH, rotation negated; texts only move), the nose and the arrow on the left.
 *        orientTrain (train-follow.ts) mirrors a drawn train the same way when its direction changes.
 *        Pure DOM / model code (runs in jsdom).
 */
import type { Cell, GraphDataModel } from '@maxgraph/core';
import { ID_PLACEHOLDER } from './object-data';
import type { LibrarySymbol } from './schematic';

/** Library title (lower case) of the train pictogram in public/libraries/ertms.xml. */
export const TRAIN_ENTRY = 'train connected';
/** Style key marking the length bar of a generated train. */
export const TRAIN_BAR_KEY = 'rdTrainBar';
/** The train stands on its track line: the symbol's bottom this far above the line's centre (the top edge of the 6 px line, like the ERTMS templates). */
export const TRAIN_ABOVE_TRACK = 3;
/** Longest drawn train (drawing units): a long train stays on the page. */
export const TRAIN_MAX_W = 240;
/** A train's ID and direction arrow ("TR1 ▶") just above its pictogram (label-placement.ts TRAIN_PLACES[0]). */
export const TRAIN_LABEL_STYLE = 'labelPosition=center;verticalLabelPosition=top;align=center;verticalAlign=bottom;spacingBottom=1;fontSize=8;fontStyle=1;fontColor=light-dark(#0d47a1, #90caf9);';
/** The generated label of a train: its ID placeholder with the arrow on the side it travels to. */
export const trainLabel = (direction: string): string => (direction === 'reverse' ? `◀ ${ID_PLACEHOLDER}` : `${ID_PLACEHOLDER} ▶`);
/** How far the length bar reaches under the pictogram's rear car (past its rounded end). */
const BAR_OVERLAP = 10;
/** The bar of a train drawn as just the pictogram: hidden under the rear car (this wide, BAR_OVERLAP in). */
const BAR_HIDDEN = 3;
const BAR_STYLE = `rounded=0;whiteSpace=wrap;html=1;fillColor=#f0f0f0;gradientColor=#ffffff;gradientDirection=north;strokeColor=#404040;${TRAIN_BAR_KEY}=1;`;

/** The text on the pictogram for an ETCS level: "ETCS L2", "NTC", "ETCS" (unknown). */
export function trainLevelText(level: string | undefined): string {
  const l = (level ?? '').trim();
  if (!l) return 'ETCS';
  return l.toUpperCase() === 'NTC' ? 'NTC' : `ETCS L${l}`;
}

/** Whether the train talks to an RBC (the pictogram keeps its radio mark). */
const radioLevel = (level: string | undefined): boolean => ['2', '3'].includes((level ?? '').trim());

// ---------------------------------------------------------------------------------------------
// library entry -> symbol (XML)
// ---------------------------------------------------------------------------------------------

const inner = (el: Element): Element => (el.nodeName === 'mxCell' ? el : el.getElementsByTagName('mxCell')[0] ?? el);
const geoOf = (el: Element): Element | null => Array.from(inner(el).children).find((c) => c.nodeName === 'mxGeometry') ?? null;
const num = (el: Element | null, k: string): number => Number(el?.getAttribute(k)) || 0;
/** Width (units) of the level text box left of the radio mark (the mark starts at 32.35 + 2.22). */
const TEXT_LEFT_OF_RADIO = 33;
const styleNames = (style: string): string[] => style.split(';').filter((p) => p && !p.includes('='));

/** A style string with keys set (null: removed). */
function setStyleKeys(style: string, keys: Record<string, string | null>): string {
  let s = style;
  for (const [k, v] of Object.entries(keys)) {
    const re = new RegExp(`(^|;)${k}=[^;]*;?`);
    s = s.replace(re, '$1');
    if (v !== null) s = `${s.replace(/;?$/, ';')}${k}=${v};`;
  }
  return s.replace(/^;/, '');
}

/** The style keys that mirror a picture (flipH toggled, rotation negated); null: only its place moves (texts, groups). */
function mirroredKeys(style: Record<string, string>, names: readonly string[]): Record<string, string | null> | null {
  if (names.includes('group') || names.includes('text')) return null;
  const rot = Number(style.rotation) || 0;
  return { flipH: style.flipH === '1' || style.flipH === 'true' ? null : '1', rotation: rot ? String(-rot) : null };
}

function parseStyle(style: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of style.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

/** Mirrors the cells under `parentId` (a parent `width` wide), recursively. */
function mirrorXml(cells: readonly Element[], parentId: string, width: number): void {
  for (const el of cells) {
    const mx = inner(el);
    if (mx.getAttribute('parent') !== parentId) continue;
    const g = geoOf(el);
    if (mx.getAttribute('edge') === '1') {
      for (const p of Array.from(g?.getElementsByTagName('mxPoint') ?? [])) if (p.getAttribute('as') !== 'offset') p.setAttribute('x', fmt(width - num(p, 'x')));
      continue;
    }
    if (g) g.setAttribute('x', fmt(width - num(g, 'x') - num(g, 'width')));
    const style = mx.getAttribute('style') ?? '';
    const keys = mirroredKeys(parseStyle(style), styleNames(style));
    if (keys) mx.setAttribute('style', setStyleKeys(style, keys));
    mirrorXml(cells, el.getAttribute('id') ?? '', num(g, 'width'));
  }
}

const fmt = (n: number): string => String(Math.round(n * 100) / 100);

/**
 * The train symbol for an object (`values`: etcsLevel, direction) from the library entry, or null
 * without the entry. Nominal: nose and arrow on the right; reverse: the mirror image.
 */
export function trainSymbol(entry: LibrarySymbol | null, values: Record<string, string>): LibrarySymbol | null {
  if (!entry) return null;
  const doc = new DOMParser().parseFromString(entry.xml, 'application/xml');
  const root = doc.getElementsByTagName('root')[0];
  if (!root || doc.getElementsByTagName('parsererror').length > 0) return null;
  let cells = Array.from(root.children);
  const top = cells.find((el) => inner(el).getAttribute('parent') === '1' && el.getAttribute('id') !== '1');
  if (!top) return null;
  const topId = top.getAttribute('id') ?? '';
  const parentOf = (el: Element): string => inner(el).getAttribute('parent') ?? '';
  const byId = new Map(cells.map((el) => [el.getAttribute('id') ?? '', el]));
  /** The child of the top cell `el` lies in. */
  const branch = (el: Element): Element | null => {
    let cur: Element | undefined = el;
    while (cur && parentOf(cur) !== topId) cur = byId.get(parentOf(cur));
    return cur ?? null;
  };
  const level = values.etcsLevel;
  // the radio mark (the branch with the wireless picture) only for a radio level
  if (!radioLevel(level)) {
    const radio = cells.find((el) => /wireless_connection/.test(inner(el).getAttribute('style') ?? ''));
    const b = radio ? branch(radio) : null;
    if (b) {
      const gone = new Set<Element>(cells.filter((el) => branch(el) === b));
      for (const el of gone) el.remove();
      cells = cells.filter((el) => !gone.has(el));
    }
  }
  // the level text
  for (const el of cells) {
    const mx = inner(el);
    if (!(mx.getAttribute('style') ?? '').startsWith('text;')) continue;
    if (el === mx) mx.setAttribute('value', trainLevelText(level));
    else el.setAttribute('label', trainLevelText(level));
    // the library centres the text over the whole pictogram, under the radio mark ("ETCS L2"
    // half hidden): with the mark, centre it over the part left of the mark instead
    const g = geoOf(el);
    if (g && radioLevel(level)) {
      g.setAttribute('x', '0');
      g.setAttribute('width', String(TEXT_LEFT_OF_RADIO));
    }
  }
  // the length bar: a car body (the pictogram's widest part) from the tail, under the rear car
  const abs = (el: Element): { x: number; y: number } => {
    let x = 0;
    let y = 0;
    for (let cur: Element | undefined = el; cur && cur !== top; cur = byId.get(parentOf(cur))) {
      const g = geoOf(cur);
      x += num(g, 'x');
      y += num(g, 'y');
    }
    return { x, y };
  };
  const bodies = cells.filter((el) => {
    const mx = inner(el);
    const st = mx.getAttribute('style') ?? '';
    // a drawn part (not a frame without fill and stroke, a group, a text or the radio mark)
    return el !== top && mx.getAttribute('vertex') === '1' && !styleNames(st).some((n) => n === 'group' || n === 'text') && !/wireless/.test(st) && !/fillColor=none/.test(st);
  });
  const body = bodies.sort((a, b) => num(geoOf(b), 'width') - num(geoOf(a), 'width'))[0];
  if (body) {
    const p = abs(body);
    const bar = doc.createElement('mxCell');
    bar.setAttribute('id', 'bar');
    bar.setAttribute('value', '');
    bar.setAttribute('style', BAR_STYLE);
    bar.setAttribute('vertex', '1');
    bar.setAttribute('parent', topId);
    const g = doc.createElement('mxGeometry');
    g.setAttribute('x', fmt(p.x + BAR_OVERLAP - BAR_HIDDEN));
    g.setAttribute('y', fmt(p.y));
    g.setAttribute('width', String(BAR_HIDDEN));
    g.setAttribute('height', fmt(num(geoOf(body), 'height')));
    g.setAttribute('as', 'geometry');
    bar.appendChild(g);
    // first child of the train: under the pictogram
    top.after(bar);
    cells.splice(cells.indexOf(top) + 1, 0, bar);
  }
  const reverse = values.direction === 'reverse';
  if (reverse) mirrorXml(cells, topId, num(geoOf(top), 'width') || entry.w);
  const xml = new XMLSerializer().serializeToString(doc);
  return { title: `train ${trainLevelText(level).toLowerCase()} ${reverse ? 'left' : 'right'}`, xml, w: entry.w, h: entry.h };
}

// ---------------------------------------------------------------------------------------------
// a drawn train (model)
// ---------------------------------------------------------------------------------------------

function cellStyle(cell: Cell): Record<string, string> {
  const raw = cell.getStyle() as unknown;
  if (typeof raw === 'string') return parseStyle(raw);
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (k === 'baseStyleNames' && Array.isArray(v)) for (const n of v) out[String(n)] = '1';
      else if (v !== undefined && v !== null && typeof v !== 'object') out[k] = String(v);
    }
  }
  return out;
}

function cellStyleNames(cell: Cell): string[] {
  const raw = cell.getStyle() as unknown;
  if (typeof raw === 'string') return styleNames(raw);
  const names = raw && typeof raw === 'object' ? (raw as { baseStyleNames?: unknown }).baseStyleNames : null;
  const out = Array.isArray(names) ? names.map(String) : [];
  // maxGraph keeps a bare "text" / "group" as a key without a value in some imports
  for (const k of ['text', 'group']) if (cellStyle(cell)[k] === '1' && !out.includes(k)) out.push(k);
  return out;
}

/** Writes style keys (null: removed) into a cell's own style (string or style object). */
function setCellStyleKeys(model: GraphDataModel, cell: Cell, keys: Record<string, string | null>): void {
  const raw = cell.getStyle() as unknown;
  if (typeof raw === 'string' || raw === null || raw === undefined) {
    model.setStyle(cell, setStyleKeys(typeof raw === 'string' ? raw : '', keys) as never);
    return;
  }
  const next: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const [k, v] of Object.entries(keys)) {
    if (v === null) delete next[k];
    else next[k] = Number.isFinite(Number(v)) ? Number(v) : v;
  }
  model.setStyle(cell, next as never);
}

const descendants = (cell: Cell): Cell[] => (cell.getChildren?.() ?? []).flatMap((k) => [k, ...descendants(k)]);

/** The library train's direction arrow (an edge with an end arrow) inside the symbol, or null. */
function arrowOf(cell: Cell): Cell | null {
  return descendants(cell).find((k) => k.isEdge() && !['none', ''].includes(cellStyle(k).endArrow ?? 'none')) ?? null;
}

/** Where a pictogram train (a group with the library's direction arrow) points; null: not one. */
export function pictogramFacing(cell: Cell): 'east' | 'west' | null {
  const g = arrowOf(cell)?.getGeometry();
  if (!g?.sourcePoint || !g.targetPoint || g.targetPoint.x === g.sourcePoint.x) return null;
  return g.targetPoint.x > g.sourcePoint.x ? 'east' : 'west';
}

/** Mirrors the children of `cell` inside it (geometry and pictures), recursively; inside the caller's update. */
export function mirrorChildren(model: GraphDataModel, cell: Cell): void {
  const width = cell.getGeometry()?.width ?? 0;
  for (const k of cell.getChildren?.() ?? []) {
    const g = k.getGeometry();
    if (g && k.isEdge()) {
      const n = g.clone();
      const flip = <T extends { x: number } | null>(p: T): T => {
        if (p) p.x = Math.round((width - p.x) * 100) / 100;
        return p;
      };
      n.sourcePoint = flip(n.sourcePoint ? n.sourcePoint.clone() : null);
      n.targetPoint = flip(n.targetPoint ? n.targetPoint.clone() : null);
      n.points = (n.points ?? []).map((p) => flip(p.clone()));
      model.setGeometry(k, n);
      continue;
    }
    if (g && !g.relative) {
      const n = g.clone();
      n.x = Math.round((width - g.x - g.width) * 100) / 100;
      model.setGeometry(k, n);
    }
    const keys = mirroredKeys(cellStyle(k), cellStyleNames(k));
    if (keys) setCellStyleKeys(model, k, keys);
    mirrorChildren(model, k);
  }
}

/**
 * Stretches a pictogram train to `width` (drawing units): the pictogram keeps its size at the
 * front end, the length bar runs from the tail to under the rear car. The group's own geometry is
 * the caller's (keep the nose where it is). false: not a pictogram train. Inside the caller's update.
 */
export function stretchTrain(model: GraphDataModel, cell: Cell, width: number): boolean {
  const facing = pictogramFacing(cell);
  const g = cell.getGeometry();
  const kids = cell.getChildren?.() ?? [];
  const bar = kids.find((k) => cellStyle(k)[TRAIN_BAR_KEY] === '1');
  if (!facing || !g || !bar) return false;
  const shift = facing === 'east' ? width - g.width : 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const k of kids) {
    const kg = k.getGeometry();
    if (k === bar || !kg || kg.relative || k.isEdge()) continue;
    if (shift) {
      const n = kg.clone();
      n.x = Math.round((kg.x + shift) * 100) / 100;
      model.setGeometry(k, n);
    }
    lo = Math.min(lo, kg.x + shift);
    hi = Math.max(hi, kg.x + shift + kg.width);
  }
  if (!Number.isFinite(lo)) return false;
  const span = trainBarSpan(facing, width, lo, hi);
  const bg = bar.getGeometry()!.clone();
  bg.x = span.x;
  bg.width = span.width;
  model.setGeometry(bar, bg);
  return true;
}

/**
 * The length bar of a train `width` wide whose pictogram spans lo..hi: from the tail to under the
 * rear car; no longer than the pictogram: hidden under the rear car.
 */
export function trainBarSpan(facing: 'east' | 'west', width: number, lo: number, hi: number): { x: number; width: number } {
  const r = (n: number): number => Math.round(n * 100) / 100;
  if (facing === 'east') {
    const end = lo + BAR_OVERLAP;
    const x = lo > 0.5 ? 0 : end - BAR_HIDDEN;
    return { x: r(x), width: r(end - x) };
  }
  const x = hi - BAR_OVERLAP;
  const end = hi < width - 0.5 ? width : x + BAR_HIDDEN;
  return { x: r(x), width: r(end - x) };
}
