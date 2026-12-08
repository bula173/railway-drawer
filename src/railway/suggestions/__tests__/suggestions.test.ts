/**
 * Smart suggestions engine (src/railway/suggestions): the rules table per kind, placement by km /
 * direction / topology, IDs from the numbering conventions, one undo step per apply, no suggestion
 * where it makes no sense, suggestion ids that apply again (the AI tools).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Graph, InternalEvent, UndoManager } from '@maxgraph/core';
import type { Cell, EventObject, EventSource } from '@maxgraph/core';
import { importDrawioXmlIntoModel, registerDrawioCodecs } from '../../../services/drawio-xml';
import { parseMxLibrary } from '../../../drawio-shapes/engine/mxlibrary';
import { centerOf } from '../../geometry';
import { readAttr } from '../../object-data';
import { NUMBERING_ATTR } from '../../numbering';
import { collectObjects } from '../../validation';
import { SUGGESTION_RULES, applySuggestionById, parseSuggestionId, suggestFor } from '../engine';
import type { SuggestionLibraries } from '../engine';
import { SUGGESTION_KINDS } from '../../../ui/smart-suggestions';

const obj = (id: string, attrs: string, style: string, geo: string, edge = false, parent = '1'): string =>
  `<object label="" id="${id}" ${attrs}><mxCell style="${style}" ${edge ? 'edge="1"' : 'vertex="1"'} parent="${parent}">${geo}</mxCell></object>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const box = (x: number, y: number, w: number, h: number): string => `<mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/>`;
const TRACK = 'edgeStyle=none;endArrow=none;html=1;strokeWidth=6;';
const SIGNAL = 'triangle;whiteSpace=wrap;html=1;fillColor=#000000;';

/**
 *  TR1>        S1>                         S3>
 *  [==]  ======|=========== T1 ============|=========  y = 100, x 0..1000, km 0.000 - 1.000 (1 unit = 1 m)
 *        BG1 at x 260 (nominal)
 */
function layout(extra = '', rootAttrs = ''): string {
  return `<mxGraphModel><root>${rootAttrs ? `<object label="" id="0" ${rootAttrs}><mxCell/></object>` : '<mxCell id="0"/>'}<mxCell id="1" parent="0"/>
${obj('t1', 'rdKind="track" rdId="T1" rdKmStart="0" rdKmEnd="1"', TRACK, line(0, 100, 1000, 100), true)}
${obj('s1', 'rdKind="signal" rdId="S1" rdSignalType="main" rdDirection="nominal" rdTrackId="T1"', SIGNAL, box(290, 104, 20, 20))}
${obj('bg1', 'rdKind="baliseGroup" rdId="BG1" rdDirection="nominal" rdTrackId="T1"', 'rounded=1;dashed=1;fillColor=none;', box(240, 88, 40, 24))}
${obj('tr1', 'rdKind="train" rdId="TR1"', 'shape=ertms-train;html=1;', box(100, 68, 50, 20))}
${extra}
</root></mxGraphModel>`;
}

function graphOf(xml: string): Graph {
  registerDrawioCodecs();
  const graph = new Graph(document.createElement('div'));
  importDrawioXmlIntoModel(xml, graph.getDataModel());
  return graph;
}

function undoManagerOf(graph: Graph): UndoManager {
  const um = new UndoManager();
  const listener = (_s: EventSource, evt: EventObject): void => um.undoableEditHappened(evt.getProperty('edit'));
  graph.getDataModel().addListener(InternalEvent.UNDO, listener);
  return um;
}

const ids = (graph: Graph, kind: string): string[] => collectObjects(graph.getDataModel()).filter((o) => o.kind.id === kind).map((o) => o.id);
const rules = (graph: Graph, cellId: string): string[] => suggestFor(graph.getDataModel(), { cellId })?.suggestions.map((s) => s.rule) ?? [];

describe('rules table', () => {
  it('every rule has a unique id, kinds, a label and an icon', () => {
    const seen = new Set<string>();
    for (const r of SUGGESTION_RULES) {
      expect(seen.has(r.id)).toBe(false);
      seen.add(r.id);
      expect(r.kinds.length).toBeGreaterThan(0);
      expect(r.icon).toBeTruthy();
    }
  });

  it('the eager hover watcher knows exactly the kinds of the table', () => {
    expect([...SUGGESTION_KINDS].sort()).toEqual([...new Set(SUGGESTION_RULES.flatMap((r) => r.kinds))].sort());
  });

  it('offers per kind what makes sense in context', () => {
    const graph = graphOf(layout());
    expect(rules(graph, 's1')).toEqual(expect.arrayContaining(['next-signal', 'marker-board', 'tc-joint-at-signal']));
    expect(rules(graph, 's1')).not.toContain('balise-group');
    // the group in rear of S1 already exists 40 m back: no second one; no exit signal: no route
    expect(rules(graph, 's1')).not.toContain('route-from-here');
    expect(rules(graph, 'bg1')).toEqual(expect.arrayContaining(['train-before-bg', 'linked-bg', 'packets']));
    expect(rules(graph, 'tr1')).toContain('ma-curve');
    // the only balise group lies ahead of the train: no LRBG, no confidence interval
    expect(rules(graph, 'tr1')).not.toContain('position-confidence');
    const withLrbg = graphOf(layout(obj('bg0', 'rdKind="baliseGroup" rdId="BG0" rdDirection="nominal"', 'rounded=1;dashed=1;fillColor=none;', box(20, 88, 40, 24))));
    const conf = suggestFor(withLrbg.getDataModel(), { cellId: 'tr1' })!.suggestions.find((x) => x.rule === 'position-confidence')!;
    expect(conf.creates[0]).toMatchObject({ kind: 'confidence', id: '±11 m', note: 'LRBG BG0' });
    // change of orientation (rdTurnKm / rdTurnTrack, set by a step's direction): BG0 ahead of the new
    // front (head x 100), not BG1 behind it; running reverse without a turn: BG1 in rear
    const reversed = (turned: boolean): Graph => graphOf(layout(obj('bg0', 'rdKind="baliseGroup" rdId="BG0" rdDirection="nominal" rdTrackId="T1"', 'rounded=1;dashed=1;fillColor=none;', box(20, 88, 40, 24))).replace(
      'rdKind="train" rdId="TR1"', `rdKind="train" rdId="TR1" rdDirection="reverse" rdTrackId="T1" rdKm="0.1"${turned ? ' rdTurnKm="0.1" rdTurnTrack="T1"' : ''}`));
    const confOf = (g: Graph) => suggestFor(g.getDataModel(), { cellId: 'tr1' })!.suggestions.find((x) => x.rule === 'position-confidence')!;
    expect(confOf(reversed(true)).creates[0]).toMatchObject({ kind: 'confidence', note: 'LRBG BG0 ahead' });
    expect(confOf(reversed(true)).title).toContain('ahead of the new front');
    expect(confOf(reversed(false)).creates[0]).toMatchObject({ kind: 'confidence', note: 'LRBG BG1' });
    // no route ahead: no speed profile / run
    expect(rules(graph, 'tr1')).not.toContain('speed-profile');
    expect(suggestFor(graph.getDataModel(), { cellId: 'nope' })).toBeNull();
  });

  it('track rules at the hovered point; the side gives the direction', () => {
    const graph = graphOf(layout());
    const below = suggestFor(graph.getDataModel(), { cellId: 't1', point: { x: 600, y: 112 } })!;
    expect(below.direction).toBe('nominal');
    expect(below.at).toEqual({ trackId: 'T1', km: 0.6 });
    expect(below.suggestions.map((s) => s.rule)).toEqual(expect.arrayContaining(['track-balise-group', 'track-train', 'track-signal', 'track-tc-joint', 'track-axle-counter', 'track-points', 'track-marker-board']));
    // no free end near x 600: no buffer stop; no km post / platform symbols without the library
    expect(below.suggestions.map((s) => s.rule)).not.toContain('track-buffer-stop');
    const above = suggestFor(graph.getDataModel(), { cellId: 't1', point: { x: 600, y: 90 } })!;
    expect(above.direction).toBe('reverse');
    const nearEnd = suggestFor(graph.getDataModel(), { cellId: 't1', point: { x: 980, y: 110 } })!;
    expect(nearEnd.suggestions.map((s) => s.rule)).toContain('track-buffer-stop');
  });
});

describe('placement, numbering, undo', () => {
  it('Next signal: ahead at the signal spacing, same direction, km and track filled, one undo step', () => {
    const graph = graphOf(layout());
    const um = undoManagerOf(graph);
    const s = suggestFor(graph.getDataModel(), { cellId: 's1' })!.suggestions.find((x) => x.rule === 'next-signal')!;
    expect(s.creates[0]).toMatchObject({ kind: 'signal', id: 'S2', direction: 'nominal', trackId: 'T1', km: 0.5 });
    expect(s.ghosts.length).toBe(1);
    const [cell] = s.apply(graph);
    expect(readAttr(cell, 'rdId')).toBe('S2');
    expect(readAttr(cell, 'rdDirection')).toBe('nominal');
    expect(readAttr(cell, 'rdKm')).toBe('0.5');
    const c = centerOf(cell)!;
    expect(c.x).toBeCloseTo(500, 0);
    // nominal signal: below a left-to-right track
    expect(c.y).toBeGreaterThan(100);
    expect(graph.getSelectionCells()).toEqual([cell]);
    um.undo();
    expect(ids(graph, 'signal')).toEqual(['S1']);
  });

  it('IDs follow the diagram numbering conventions (PKP parity)', () => {
    const settings = JSON.stringify({ kinds: { signal: { enabled: true, template: 'S{n}', parity: 'oddNominal' } } });
    const graph = graphOf(layout('', `${NUMBERING_ATTR}="${settings.replace(/"/g, '&quot;')}"`));
    const s = suggestFor(graph.getDataModel(), { cellId: 's1' })!.suggestions.find((x) => x.rule === 'next-signal')!;
    // S1 taken, nominal = odd: S3
    expect(s.creates[0].id).toBe('S3');
    const rev = suggestFor(graph.getDataModel(), { cellId: 't1', point: { x: 700, y: 90 } })!.suggestions.find((x) => x.rule === 'track-signal')!;
    expect(rev.creates[0]).toMatchObject({ id: 'S2', direction: 'reverse' });
  });

  it('Balise group in rear of a signal; Train before a balise group moving its way', () => {
    const graph = graphOf(layout('', '').replace(/<object label="" id="bg1"[\s\S]*?<\/object>/, ''));
    const bg = suggestFor(graph.getDataModel(), { cellId: 's1' })!.suggestions.find((x) => x.rule === 'balise-group')!;
    expect(bg.creates.map((c) => c.kind)).toEqual(['baliseGroup', 'balise', 'balise']);
    expect(bg.creates[0].km).toBeCloseTo(0.275, 3);
    bg.apply(graph);
    expect(ids(graph, 'baliseGroup')).toEqual(['BG1']);
    expect(ids(graph, 'balise')).toEqual(['BG1-1', 'BG1-2']);
    const bgCell = graph.getSelectionCell();
    const train = suggestFor(graph.getDataModel(), { cellId: String(bgCell.getId()) })!.suggestions.find((x) => x.rule === 'train-before-bg')!;
    const [t] = train.apply(graph);
    expect(readAttr(t, 'rdKind')).toBe('train');
    expect(readAttr(t, 'rdDirection')).toBe('nominal');
    expect(centerOf(t)!.x).toBeLessThan(centerOf(bgCell)!.x);
    expect(centerOf(t)!.y).toBeLessThan(100);
  });

  it('MA curve: EoA at the next signal, SvL beyond, replaced (not duplicated) on a second apply', () => {
    const graph = graphOf(layout(obj('s3', 'rdKind="signal" rdId="S3" rdSignalType="main" rdDirection="nominal"', SIGNAL, box(690, 104, 20, 20))));
    const um = undoManagerOf(graph);
    const ma = suggestFor(graph.getDataModel(), { cellId: 'tr1' })!.suggestions.find((x) => x.rule === 'ma-curve')!;
    expect(ma.creates[0].note).toMatch(/EoA S1/);
    const [group] = ma.apply(graph);
    expect(readAttr(group, 'rdMaCurve')).toBe('TR1');
    expect(readAttr(group, 'rdEoa')).toBe('S1');
    expect(Number(readAttr(group, 'rdSvlM'))).toBeGreaterThan(Number(readAttr(group, 'rdEoaM')));
    expect(group.getChildCount()).toBeGreaterThanOrEqual(4);
    suggestFor(graph.getDataModel(), { cellId: 'tr1' })!.suggestions.find((x) => x.rule === 'ma-curve')!.apply(graph);
    expect(Object.values(graph.getDataModel().cells!).filter((c: Cell) => readAttr(c, 'rdMaCurve') === 'TR1')).toHaveLength(1);
    um.undo();
    um.undo();
    expect(Object.values(graph.getDataModel().cells!).filter((c: Cell) => readAttr(c, 'rdMaCurve'))).toHaveLength(0);
  });

  it('Route from here and Overlap with an exit signal ahead', () => {
    const graph = graphOf(layout(obj('s3', 'rdKind="signal" rdId="S3" rdSignalType="main" rdDirection="nominal"', SIGNAL, box(690, 104, 20, 20))));
    const route = suggestFor(graph.getDataModel(), { cellId: 's1' })!.suggestions.find((x) => x.rule === 'route-from-here')!;
    expect(route.creates[0]).toMatchObject({ kind: 'route', id: 'R1', note: 'S1 → S3' });
    route.apply(graph);
    expect(ids(graph, 'route')).toEqual(['R1']);
    // the same route is not offered again
    expect(rules(graph, 's1')).not.toContain('route-from-here');
  });

  it('suggestion ids parse and apply again (AI)', () => {
    const graph = graphOf(layout());
    const set = suggestFor(graph.getDataModel(), { trackId: 'T1', km: 0.75 })!;
    const s = set.suggestions.find((x) => x.rule === 'track-balise-group')!;
    expect(s.id).toBe('track-balise-group:track=T1@0.75');
    expect(parseSuggestionId(s.id)).toEqual({ rule: 'track-balise-group', target: { trackId: 'T1', km: 0.75 } });
    expect(parseSuggestionId('garbage')).toBeNull();
    const out = applySuggestionById(graph, s.id)!;
    expect(readAttr(out.cells[0], 'rdKm')).toBe('0.75');
    expect(applySuggestionById(graph, 'track-balise-group:track=T9@0.5')).toBeNull();
  });

  it('uses the real ERTMS library symbols when given', () => {
    const libs: SuggestionLibraries = { ertms: parseMxLibrary(readFileSync('public/libraries/ertms.xml', 'utf8')), trackLayout: parseMxLibrary(readFileSync('public/libraries/track-layout.xml', 'utf8')) };
    const graph = graphOf(layout());
    const set = suggestFor(graph.getDataModel(), { cellId: 't1', point: { x: 600, y: 112 } }, libs)!;
    const sig = set.suggestions.find((x) => x.rule === 'track-signal')!;
    const [cell] = sig.apply(graph);
    // the library signal is a group of 50 x 20
    expect(cell.getChildCount()).toBeGreaterThan(0);
    expect(cell.getGeometry()!.width).toBe(50);
    expect(set.suggestions.map((s) => s.rule)).toEqual(expect.arrayContaining(['track-km-post', 'track-speed-board', 'track-platform']));
    const km = set.suggestions.find((x) => x.rule === 'track-km-post')!;
    const [post] = km.apply(graph);
    expect(readAttr(post, 'rdAnchorType')).toBe('kmPost');
    expect(readAttr(post, 'rdAnchorKm')).toBe('0.6');
  });
});
