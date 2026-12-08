/**
 * @file schematic.ts
 * @brief Cell creation for generated schematic drawings, shared by the railML import (import.ts)
 *        and the Railway Script (src/railway-script/build.ts): the ERTMS library symbols for a
 *        railway object (`Symbols`), fallback styles/sizes for kinds without a symbol, and a
 *        draw.io `<mxGraphModel>` builder (`ModelBuilder`) that writes tracks/legs as edges, simple
 *        objects as vertices and library entries as their (grouped) cells with the data on the top
 *        cell. Pure DOM, runs in jsdom.
 */
import type { KindId } from './catalogue';
import type { Pt } from './geometry';
import { ID_PLACEHOLDER } from './object-data';
import type { LibraryEntry } from '../drawio-shapes/engine';
import { BOARD_SIGNAL_TYPES, SYMBOL_SIZES, standardSize, symbolClassOf } from './symbol-sizes';

/** A library entry's model XML as a document (generated, well-formed; a broken one throws). */
function parseXml(text: string): XMLDocument {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) throw new Error('A library symbol is not well-formed XML');
  return doc;
}

/**
 * Default size of a kind drawn without a library symbol: the symbol size standard
 * (symbol-sizes.ts; a signal without the ERTMS library gets the signal box, a marker board the
 * board box).
 */
export function defaultSize(kind: KindId, signalType = ''): [number, number] {
  const cls = symbolClassOf(kind, signalType);
  if (cls) {
    const { w, h } = standardSize(cls);
    return [w, h];
  }
  switch (kind) {
    case 'trackSection':
      return [SYMBOL_SIZES.insulatedJoint.w, SYMBOL_SIZES.insulatedJoint.h];
    default:
      return [24, 24];
  }
}

export const SECTION_LINE_STYLE = 'endArrow=none;html=1;rounded=0;strokeWidth=2;strokeColor=#0050ef;';
export const BALISE_GROUP_STYLE = 'rounded=1;whiteSpace=wrap;html=1;fillColor=none;dashed=1;strokeColor=#404040;verticalAlign=top;labelPosition=center;verticalLabelPosition=bottom;fontSize=9;';

/** Style of a kind drawn without a library symbol. */
export function fallbackStyle(kind: KindId): string {
  switch (kind) {
    case 'axleCounter':
      // ID above the track, right of the dot: clear of signals at the same km (a nominal signal
      // stands below the track and reaches right, a reverse one above and reaches left)
      return 'ellipse;whiteSpace=wrap;html=1;fillColor=#000000;strokeColor=#000000;labelPosition=right;verticalLabelPosition=top;align=left;verticalAlign=bottom;spacingLeft=-2;fontSize=9;';
    case 'bufferStop':
      // the stop bar across the track, in the buffer stop box
      return 'shape=line;direction=south;html=1;strokeWidth=4;strokeColor=#000000;labelPosition=center;verticalLabelPosition=top;align=center;verticalAlign=bottom;fontSize=9;';
    case 'signal':
      return 'triangle;whiteSpace=wrap;html=1;fillColor=#000000;';
    case 'balise':
      return 'triangle;whiteSpace=wrap;html=1;textShadow=0;shadow=0;';
    default:
      return 'rounded=0;whiteSpace=wrap;html=1;fontSize=9;';
  }
}

// ---------------------------------------------------------------------------------------------
// ERTMS library symbols
// ---------------------------------------------------------------------------------------------

export interface LibrarySymbol {
  title: string;
  xml: string;
  w: number;
  h: number;
}

const FALLBACK_TRACK_STYLE = 'edgeStyle=none;startArrow=none;endArrow=none;strokeColor=light-dark(#e00000, #5f5f5f);html=1;rounded=0;strokeWidth=6;';
const FALLBACK_POINTS_STYLE = 'edgeStyle=none;startArrow=none;endArrow=none;strokeColor=#a5a5a5;html=1;rounded=0;strokeWidth=6;';

/** The ERTMS library entries (public/libraries/ertms.xml) by title, for railway objects. */
export class Symbols {
  private readonly byTitle = new Map<string, LibrarySymbol>();

  constructor(entries: LibraryEntry[]) {
    for (const e of entries) {
      if (!e.xml) continue;
      const t = e.title.trim().toLowerCase().replace(/\s+/g, ' ');
      if (!this.byTitle.has(t)) this.byTitle.set(t, { title: e.title, xml: e.xml, w: e.w, h: e.h });
    }
  }

  get(title: string): LibrarySymbol | null {
    return this.byTitle.get(title) ?? null;
  }

  private edgeStyle(title: string, fallback: string): string {
    const s = this.get(title);
    if (!s) return fallback;
    const cell = Array.from(parseXml(s.xml).getElementsByTagName('mxCell')).find((c) => c.getAttribute('edge') === '1');
    return cell?.getAttribute('style') ?? fallback;
  }

  trackStyle(): string {
    return this.edgeStyle('track', FALLBACK_TRACK_STYLE);
  }

  pointsStyle(): string {
    return this.edgeStyle('point right', FALLBACK_POINTS_STYLE);
  }

  /** Library title used for an object (null: no symbol, drawn with the fallback style). */
  titleFor(it: { kind: KindId; values: Record<string, string> }): string | null {
    const dir = it.values.direction;
    switch (it.kind) {
      case 'signal': {
        if (BOARD_SIGNAL_TYPES.has(it.values.signalType ?? '')) return `marker board ${it.values.signalType} ${dir === 'reverse' ? 'left' : 'right'}`;
        if (dir === 'reverse') return this.get('signal left 3') ? 'signal left 3' : null;
        if (it.values.aspects === '4' && this.get('signal right 4')) return 'signal right 4';
        return this.get('signal right 3') ? 'signal right 3' : null;
      }
      case 'balise': {
        const t = dir === 'reverse' ? 'balise left' : 'single balise right';
        return this.get(t) ? t : null;
      }
      case 'trackSection':
      case 'insulatedJoint':
        return this.get('tc') ? 'tc' : null;
      case 'train':
        return `train ${dir === 'reverse' ? 'left' : 'right'}`;
      case 'border':
        return `border ${it.values.borderType || 'level'} ${borderFaceText(it.values)} ${borderTransitionText(it.values)} ${dir === 'reverse' ? 'left' : 'right'}`.replace(/\s+/g, ' ');
      default:
        return null;
    }
  }

  /** The symbol of an object: an ERTMS library entry, a marker board built in the board box, a train. */
  forItem(it: { kind: KindId; values: Record<string, string> }): LibrarySymbol | null {
    if (it.kind === 'signal' && BOARD_SIGNAL_TYPES.has(it.values.signalType ?? '')) return markerBoardSymbol(it.values.signalType, it.values.direction ?? '');
    if (it.kind === 'train') return trainSymbol(it.values.direction ?? '');
    if (it.kind === 'border') return borderBoardSymbol(it.values);
    const t = this.titleFor(it);
    return t ? this.get(t) : null;
  }
}

const MARKER_FACE: Record<string, string> = {
  markerBoard: 'rounded=0;whiteSpace=wrap;html=1;fillColor=#1565c0;strokeColor=#0d47a1;',
  etcsStopMarker: 'rounded=0;whiteSpace=wrap;html=1;fillColor=#ffd600;strokeColor=#000000;',
};

/**
 * An ETCS marker board (markerBoard / etcsStopMarker) as a symbol in the standard board box: a
 * post with an arm and the coloured face, the post on the left (nominal) or right (reverse), the ID
 * above. The railway data goes on the group (ModelBuilder.symbol).
 */
export function markerBoardSymbol(signalType: string, direction: string): LibrarySymbol {
  const B = SYMBOL_SIZES.board;
  const [fw, fh] = B.symbolFace;
  const reverse = direction === 'reverse';
  const X = (x: number, w = 0): number => (reverse ? B.w - x - w : x);
  const a0 = 1 + B.arm;
  const fx = a0 + (B.w - a0 - fw) / 2;
  const fy = (B.h - fh) / 2;
  const line = 'endArrow=none;html=1;rounded=0;strokeColor=#000000;strokeWidth=2;';
  const edge = (id: string, x1: number, y1: number, x2: number, y2: number): string =>
    `<mxCell id="${id}" style="${line}" edge="1" parent="2"><mxGeometry relative="1" as="geometry">` +
    `<mxPoint x="${r2(x1)}" y="${r2(y1)}" as="sourcePoint"/><mxPoint x="${r2(x2)}" y="${r2(y2)}" as="targetPoint"/></mxGeometry></mxCell>`;
  const xml =
    '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
    `<mxCell id="2" value="" style="group;verticalLabelPosition=top;verticalAlign=bottom;fontSize=9;" vertex="1" parent="1" connectable="0">` +
    `<mxGeometry width="${B.w}" height="${B.h}" as="geometry"/></mxCell>` +
    edge('3', X(1), 0, X(1), B.h) +
    edge('4', X(1), B.h / 2, X(fx), B.h / 2) +
    `<mxCell id="5" value="" style="${MARKER_FACE[signalType] ?? MARKER_FACE.markerBoard}" vertex="1" parent="2">` +
    `<mxGeometry x="${r2(X(fx, fw))}" y="${r2(fy)}" width="${fw}" height="${fh}" as="geometry"/></mxCell>` +
    '</root></mxGraphModel>';
  return { title: `marker board ${signalType} ${reverse ? 'left' : 'right'}`, xml, w: B.w, h: B.h };
}

const levelText = (level: string | undefined): string => (!level ? '' : level === 'NTC' ? 'NTC' : `L${level}`);

/**
 * The text on an ETCS border board's face: the level entered (L2, NTC or the national system),
 * the RBC taken over (RBC2), as on the real boards; '' when the data does not say.
 */
export function borderFaceText(values: Record<string, string>): string {
  const type = values.borderType || 'level';
  if (type === 'rbc' || type === 'rbcAnnouncement') return values.toRbc || 'RBC';
  if (type === 'ntc') return values.ntc || 'NTC';
  return levelText(values.toLevel) || (values.ntc ? values.ntc : 'L?');
}

/** The transition an ETCS border stands for, for its label: "L1→L2", "L2→NTC SHP", "RBC1→RBC2" ('' when unknown). */
export function borderTransitionText(values: Record<string, string>): string {
  const type = values.borderType || 'level';
  if (type === 'rbc' || type === 'rbcAnnouncement') return values.fromRbc || values.toRbc ? `${values.fromRbc || '?'}→${values.toRbc || '?'}` : '';
  const to = type === 'ntc' ? ['NTC', values.ntc].filter(Boolean).join(' ') : levelText(values.toLevel);
  const from = levelText(values.fromLevel);
  return from || to ? `${from || '?'}→${to || '?'}` : '';
}

const BORDER_FACE = 'rounded=0;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#000000;strokeWidth=1;fontColor=#000000;fontSize=7;fontStyle=1;';
const ANNOUNCEMENT_FACE = 'shape=card;size=5;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#000000;strokeWidth=1;fontColor=#000000;fontSize=7;fontStyle=1;';

/**
 * An ETCS border board (kind `border`: level transition, NTC, RBC border, announcements) in the
 * board box like the railway library's "Level Transition" / "RBC Border" boards: a post, an arm and
 * a white face with the level / RBC entered (announcements: a card face). Nominal = post left.
 */
export function borderBoardSymbol(values: Record<string, string>): LibrarySymbol {
  const B = SYMBOL_SIZES.board;
  const [fw, fh] = B.face;
  const reverse = values.direction === 'reverse';
  const X = (x: number, w = 0): number => (reverse ? B.w - x - w : x);
  const a0 = 1 + B.arm;
  const fx = a0 + (B.w - a0 - fw) / 2;
  const fy = (B.h - fh) / 2;
  const type = values.borderType || 'level';
  const face = type.endsWith('Announcement') ? ANNOUNCEMENT_FACE : BORDER_FACE;
  const text = borderFaceText(values).replace(/[<>&"]/g, '');
  const line = 'endArrow=none;html=1;rounded=0;strokeColor=#000000;strokeWidth=2;';
  const edge = (id: string, x1: number, y1: number, x2: number, y2: number): string =>
    `<mxCell id="${id}" style="${line}" edge="1" parent="2"><mxGeometry relative="1" as="geometry">` +
    `<mxPoint x="${r2(x1)}" y="${r2(y1)}" as="sourcePoint"/><mxPoint x="${r2(x2)}" y="${r2(y2)}" as="targetPoint"/></mxGeometry></mxCell>`;
  const xml =
    '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
    `<mxCell id="2" value="" style="group;verticalLabelPosition=top;verticalAlign=bottom;fontSize=9;" vertex="1" parent="1" connectable="0">` +
    `<mxGeometry width="${B.w}" height="${B.h}" as="geometry"/></mxCell>` +
    edge('3', X(1), 0, X(1), B.h) +
    edge('4', X(1), B.h / 2, X(fx), B.h / 2) +
    `<mxCell id="5" value="${text}" style="${face}" vertex="1" parent="2">` +
    `<mxGeometry x="${r2(X(fx, fw))}" y="${r2(fy)}" width="${fw}" height="${fh}" as="geometry"/></mxCell>` +
    '</root></mxGraphModel>';
  return { title: `border ${type} ${text} ${reverse ? 'left' : 'right'}`, xml, w: B.w, h: B.h };
}

/** Box of a generated train symbol (drawing units): drawn ON the track line, so it is lower than the train class box. */
export const TRAIN_SYMBOL = { w: 50, h: 12, nose: 10 } as const;
/** Fill of a generated train (diagram content: the same in both themes, white ID on it). */
const TRAIN_FILL = 'fillColor=#1565c0;strokeColor=#0d47a1;';

/**
 * A train as drawn by the Railway Script: a group (the railway data and the ID label, white on the
 * body) with a rounded body and a nose pointing in the direction of travel, both plain draw.io
 * shapes (rectangle, triangle), so the file stays draw.io compatible. Placed on the track with the
 * nose tip at the train's km (its front), like the ETCS overlay's front marker.
 */
export function trainSymbol(direction: string): LibrarySymbol {
  const { w, h, nose } = TRAIN_SYMBOL;
  const reverse = direction === 'reverse';
  const bodyX = reverse ? nose - 1 : 0;
  const noseX = reverse ? 0 : w - nose;
  const xml =
    '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
    `<mxCell id="2" value="" style="group;html=1;fontSize=8;fontStyle=1;fontColor=#ffffff;labelBackgroundColor=none;align=center;verticalAlign=middle;" vertex="1" parent="1">` +
    `<mxGeometry width="${w}" height="${h}" as="geometry"/></mxCell>` +
    `<mxCell id="3" value="" style="rounded=1;arcSize=30;whiteSpace=wrap;html=1;${TRAIN_FILL}" vertex="1" parent="2">` +
    `<mxGeometry x="${bodyX}" y="0" width="${w - nose + 1}" height="${h}" as="geometry"/></mxCell>` +
    `<mxCell id="4" value="" style="triangle;whiteSpace=wrap;html=1;direction=${reverse ? 'west' : 'east'};${TRAIN_FILL}" vertex="1" parent="2">` +
    `<mxGeometry x="${noseX}" y="1" width="${nose}" height="${h - 2}" as="geometry"/></mxCell>` +
    '</root></mxGraphModel>';
  return { title: `train ${reverse ? 'left' : 'right'}`, xml, w, h };
}

// ---------------------------------------------------------------------------------------------
// draw.io model builder
// ---------------------------------------------------------------------------------------------

export function r2(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/**
 * Writes a draw.io `<mxGraphModel>` cell by cell. Ids are `<prefix>-<n>` unless `useId()` names
 * the next one (library entries: their child cells get `<id>-<entry cell id>`).
 */
export class ModelBuilder {
  private readonly doc = document.implementation.createDocument(null, null, null);
  private readonly rootEl: Element;
  private n = 0;
  private bottom = 0;
  private forcedId: string | null = null;

  constructor(private readonly idPrefix = 'rml') {
    const model = this.doc.createElement('mxGraphModel');
    this.doc.appendChild(model);
    this.rootEl = this.doc.createElement('root');
    model.appendChild(this.rootEl);
    const c0 = this.doc.createElement('mxCell');
    c0.setAttribute('id', '0');
    const c1 = this.doc.createElement('mxCell');
    c1.setAttribute('id', '1');
    c1.setAttribute('parent', '0');
    this.rootEl.append(c0, c1);
  }

  /** The id of the next cell written (edge/vertex/symbol). */
  useId(id: string): void {
    this.forcedId = id;
  }

  private nextId(): string {
    const forced = this.forcedId;
    this.forcedId = null;
    return forced ?? `${this.idPrefix}-${++this.n}`;
  }

  maxY(): number {
    return this.bottom;
  }

  private wrap(cell: Element, id: string, attrs: Record<string, string>): Element {
    const obj = this.doc.createElement('object');
    obj.setAttribute('label', attrs.label ?? '');
    for (const [k, v] of Object.entries(attrs)) if (k !== 'label') obj.setAttribute(k, v);
    obj.setAttribute('id', id);
    obj.appendChild(cell);
    return obj;
  }

  private geometry(attrs: Record<string, string>): Element {
    const g = this.doc.createElement('mxGeometry');
    for (const [k, v] of Object.entries(attrs)) g.setAttribute(k, v);
    g.setAttribute('as', 'geometry');
    return g;
  }

  /** `label`: where the label sits (draw.io relative x: -1 source .. 1 target, and an offset). */
  edge(attrs: Record<string, string>, style: string, line: Pt[], label?: { x: number; offset: Pt }): void {
    const cell = this.doc.createElement('mxCell');
    cell.setAttribute('style', style);
    cell.setAttribute('edge', '1');
    cell.setAttribute('parent', '1');
    const g = this.geometry(label ? { x: r2(label.x), relative: '1' } : { relative: '1' });
    if (label) {
      const o = this.doc.createElement('mxPoint');
      o.setAttribute('x', r2(label.offset.x));
      o.setAttribute('y', r2(label.offset.y));
      o.setAttribute('as', 'offset');
      g.appendChild(o);
    }
    const pt = (p: Pt, as?: string): Element => {
      const e = this.doc.createElement('mxPoint');
      e.setAttribute('x', r2(p.x));
      e.setAttribute('y', r2(p.y));
      if (as) e.setAttribute('as', as);
      return e;
    };
    g.appendChild(pt(line[0], 'sourcePoint'));
    g.appendChild(pt(line[line.length - 1], 'targetPoint'));
    if (line.length > 2) {
      const arr = this.doc.createElement('Array');
      arr.setAttribute('as', 'points');
      for (const p of line.slice(1, -1)) arr.appendChild(pt(p));
      g.appendChild(arr);
    }
    cell.appendChild(g);
    for (const p of line) this.bottom = Math.max(this.bottom, p.y);
    this.rootEl.appendChild(this.wrap(cell, this.nextId(), attrs));
  }

  vertex(attrs: Record<string, string>, style: string, centre: Pt, size: { w: number; h: number }, idLabel = false, toBack = false): void {
    const cell = this.doc.createElement('mxCell');
    cell.setAttribute('style', style);
    cell.setAttribute('vertex', '1');
    cell.setAttribute('parent', '1');
    cell.appendChild(this.geometry({ x: r2(centre.x - size.w / 2), y: r2(centre.y - size.h / 2), width: r2(size.w), height: r2(size.h) }));
    const a = { ...attrs };
    if (idLabel && a.label === undefined) {
      a.label = ID_PLACEHOLDER;
      a.placeholders = '1';
    }
    this.bottom = Math.max(this.bottom, centre.y + size.h / 2);
    const el = this.wrap(cell, this.nextId(), a);
    // after the two layer cells: drawn behind the rest
    if (toBack) this.rootEl.insertBefore(el, this.rootEl.children[2] ?? null);
    else this.rootEl.appendChild(el);
  }

  /** Inserts a library entry centred on `centre`; the data goes on its top cell. */
  symbol(sym: LibrarySymbol, attrs: Record<string, string>, centre: Pt, idText: string, topStyle = ''): void {
    const src = parseXml(sym.xml);
    const cells = Array.from(src.getElementsByTagName('root')[0]?.children ?? []);
    const idMap = new Map<string, string>();
    const forced = this.forcedId !== null;
    const prefix = this.nextId();
    const idOf = (el: Element): string => el.getAttribute('id') ?? '';
    const inner = (el: Element): Element => (el.nodeName === 'mxCell' ? el : el.getElementsByTagName('mxCell')[0] ?? el);
    for (const el of cells) {
      const id = idOf(el);
      if (id === '0' || id === '1') continue;
      idMap.set(id, `${prefix}-${id}`);
    }
    const tops = cells.filter((el) => idMap.has(idOf(el)) && inner(el).getAttribute('parent') === '1');
    // with useId() the entry's top cell gets that id itself (it names the object's cell)
    if (forced && tops.length > 0) idMap.set(idOf(tops[0]), prefix);
    const x = centre.x - sym.w / 2;
    const y = centre.y - sym.h / 2;
    let dataPlaced = false;
    for (const el of cells) {
      const id = idOf(el);
      if (!idMap.has(id)) continue;
      let node = this.doc.importNode(el, true) as Element;
      const mx = inner(node);
      const parentId = mx.getAttribute('parent') ?? '1';
      mx.setAttribute('parent', parentId === '1' ? '1' : idMap.get(parentId) ?? '1');
      for (const k of ['source', 'target']) {
        const t = mx.getAttribute(k);
        if (t) mx.setAttribute(k, idMap.get(t) ?? t);
      }
      if (parentId === '1') {
        const g = Array.from(mx.children).find((c) => c.nodeName === 'mxGeometry');
        if (g && g.getAttribute('relative') !== '1') {
          g.setAttribute('x', r2((Number(g.getAttribute('x')) || 0) + x));
          g.setAttribute('y', r2((Number(g.getAttribute('y')) || 0) + y));
        }
      }
      // a fixed "S4"-like text inside a signal shows the signal's ID instead
      if (mx.getAttribute('style')?.startsWith('text;') && idText && node === mx) mx.setAttribute('value', idText);
      if (!dataPlaced && tops.includes(el)) {
        dataPlaced = true;
        // extra style keys of the object's top cell (later keys win), e.g. where its ID label goes
        if (topStyle) mx.setAttribute('style', `${(mx.getAttribute('style') ?? '').replace(/;?$/, ';')}${topStyle}`);
        if (node.nodeName === 'mxCell') {
          const label = node.getAttribute('value') ?? '';
          node.removeAttribute('value');
          node.removeAttribute('id');
          node = this.wrap(node, idMap.get(id)!, { label, ...attrs });
        } else {
          // the library entry's own railway presets (rdKind, rdAspects, ...) give way to the object's data
          for (const name of node.getAttributeNames()) if (/^rd[A-Z]/.test(name)) node.removeAttribute(name);
          for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
          node.setAttribute('id', idMap.get(id)!);
        }
      } else node.setAttribute('id', idMap.get(id)!);
      this.rootEl.appendChild(node);
    }
    this.bottom = Math.max(this.bottom, centre.y + sym.h / 2);
  }

  toXml(): string {
    return new XMLSerializer().serializeToString(this.doc);
  }
}
