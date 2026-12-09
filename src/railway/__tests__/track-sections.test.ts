/**
 * Track sections from detection points (track-sections.ts + auto-sections-hook.ts): a track with TC
 * joints / axle counters is split into sections at them (the pieces up to the track ends too),
 * existing sections keep their ID and data, the joints' `sections` follow, one undo step; the auto
 * pass runs in the edit that placed / moved / deleted a joint, templates with sections and Railway
 * Script tracks are left alone, the setting switches it off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Cell, Graph } from '@maxgraph/core';
import { importDrawioXmlIntoModel } from '../../services/drawio-xml';
import { GraphCommandService } from '../../services/graph-command-service';
import { cleanupTestGraph, createTestGraph } from '../../__tests__/setup';
import { allCells, getCellKind, readAttr } from '../object-data';
import { trackPolyline } from '../geometry';
import { buildTopology } from '../topology';
import { collectObjects } from '../validation';
import { classifySectionEdit, installAutoSections, isAutoSectionsOn, loadAutoSections, toggleAutoSections } from '../auto-sections-hook';
import { readRootAttribute } from '../project-settings';
import { splitTracksIntoSections } from '../track-sections';

const obj = (id: string, attrs: string, cell: string): string => `<object label="" id="${id}" ${attrs}>${cell}</object>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const track = (id: string, x1: number, x2: number, y: number, extra = ''): string =>
  obj(id.toLowerCase(), `rdKind="track" rdId="${id}"${extra}`, `<mxCell style="endArrow=none;strokeWidth=6;" edge="1" parent="1">${line(x1, y, x2, y)}</mxCell>`);
const section = (id: string, x1: number, x2: number, y: number, extra = ''): string =>
  obj(id.toLowerCase(), `rdKind="trackSection" rdId="${id}"${extra}`, `<mxCell style="endArrow=none;strokeColor=#0050ef;" edge="1" parent="1">${line(x1, y, x2, y)}</mxCell>`);
/** A 10x12 TC joint marker centred on (x, y). */
const joint = (id: string, x: number, y: number, extra = ''): string =>
  obj(id.toLowerCase(), `rdKind="insulatedJoint" rdId="${id}"${extra}`, `<mxCell style="rounded=0;" vertex="1" parent="1"><mxGeometry x="${x - 5}" y="${y - 6}" width="10" height="12" as="geometry"/></mxCell>`);
const counter = (id: string, x: number, y: number): string =>
  obj(id.toLowerCase(), `rdKind="axleCounter" rdId="${id}"`, `<mxCell style="ellipse;" vertex="1" parent="1"><mxGeometry x="${x - 5}" y="${y - 5}" width="10" height="10" as="geometry"/></mxCell>`);
const model = (...cells: string[]): string => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('\n')}</root></mxGraphModel>`;

let graph: Graph | null = null;
let commands: GraphCommandService | null = null;
let uninstall: (() => void) | null = null;

interface Section {
  id: string;
  x1: number;
  x2: number;
  type: string;
  track: string;
  values: Record<string, string>;
}

async function setup(xml: string, auto = false): Promise<{ graph: Graph; cell: (id: string) => Cell; commands: GraphCommandService; sections: () => Section[]; refs: (id: string) => string }> {
  graph = createTestGraph();
  importDrawioXmlIntoModel(xml, graph.getDataModel());
  commands = new GraphCommandService(graph);
  if (auto) {
    uninstall = installAutoSections(graph);
    await loadAutoSections();
  }
  const g = graph;
  const m = g.getDataModel();
  const cell = (id: string): Cell => m.getCell(id) ?? allCells(m).find((c) => readAttr(c, 'rdId') === id)!;
  const sections = (): Section[] =>
    allCells(m)
      .filter((c) => getCellKind(c) === 'trackSection')
      .map((c) => {
        const l = trackPolyline(c)!;
        return {
          id: readAttr(c, 'rdId'),
          x1: Math.round(Math.min(l[0].x, l[l.length - 1].x)),
          x2: Math.round(Math.max(l[0].x, l[l.length - 1].x)),
          type: readAttr(c, 'rdSectionType'),
          track: readAttr(c, 'rdTrackId'),
          values: { kmStart: readAttr(c, 'rdKmStart'), kmEnd: readAttr(c, 'rdKmEnd'), length: readAttr(c, 'rdLength'), speed: readAttr(c, 'rdSpeedLimit') },
        };
      })
      .sort((a, b) => a.x1 - b.x1);
  return { graph: g, cell, commands, sections, refs: (id) => readAttr(cell(id), 'rdSections') };
}


afterEach(() => {
  uninstall?.();
  uninstall = null;
  commands?.destroy();
  commands = null;
  if (graph) cleanupTestGraph(graph);
  graph = null;
});

describe('split tracks into sections', () => {
  it('cuts a track at its TC joints: n joints -> n + 1 sections, joints name their two sections', async () => {
    const { graph, sections, refs } = await setup(model(track('T1', 0, 600, 100, ' rdKmStart="10" rdKmEnd="10.6"'), joint('J1', 200, 100), joint('J2', 400, 100)));
    const r = splitTracksIntoSections(graph.getDataModel());
    expect(r.tracks).toEqual(['T1']);
    expect(r.created).toEqual(['TS1', 'TS2', 'TS3']);
    expect(sections().map((s) => [s.id, s.x1, s.x2, s.type, s.track])).toEqual([
      ['TS1', 0, 200, 'tc', 'T1'],
      ['TS2', 200, 400, 'tc', 'T1'],
      ['TS3', 400, 600, 'tc', 'T1'],
    ]);
    // km from the track scale, metres from the km span
    expect(sections()[1].values).toMatchObject({ kmStart: '10.2', kmEnd: '10.4', length: '200' });
    expect(refs('J1')).toBe('TS1, TS2');
    expect(refs('J2')).toBe('TS2, TS3');
    // the topology sees the sections covering the track pieces
    const topo = buildTopology(collectObjects(graph.getDataModel()));
    expect(topo.pieces.map((p) => p.sectionId)).toEqual(['TS1', 'TS2', 'TS3']);
    // a second run changes nothing
    expect(splitTracksIntoSections(graph.getDataModel()).tracks).toEqual([]);
  });

  it('is one undo step', async () => {
    const { graph, sections, refs, commands } = await setup(model(track('T1', 0, 600, 100), joint('J1', 300, 100)));
    commands.clearHistory();
    splitTracksIntoSections(graph.getDataModel());
    expect(sections()).toHaveLength(2);
    commands.undo();
    expect(sections()).toHaveLength(0);
    expect(refs('J1')).toBe('');
    expect(commands.canUndo()).toBe(false);
  });

  it('axle counters are boundaries too: a section next to one is an axle counter section', async () => {
    const { graph, sections } = await setup(model(track('T1', 0, 600, 100), joint('J1', 200, 100), counter('AC1', 400, 100)));
    splitTracksIntoSections(graph.getDataModel());
    expect(sections().map((s) => [s.x1, s.x2, s.type])).toEqual([
      [0, 200, 'tc'],
      [200, 400, 'axleCounter'],
      [400, 600, 'axleCounter'],
    ]);
  });

  it('keeps the ID and data of existing sections (most overlap), deletes the ones left over', async () => {
    const xml = model(
      track('T1', 0, 600, 100),
      section('A', 0, 350, 100, ' rdSpeedLimit="80"'),
      section('B', 350, 600, 100, ' rdSpeedLimit="60"'),
      section('C', 560, 600, 100),
      joint('J1', 200, 100, ' rdSections="A, X9"'),
      joint('J2', 400, 100)
    );
    const { graph, sections, refs } = await setup(xml);
    const r = splitTracksIntoSections(graph.getDataModel());
    // 0-200 overlaps A by 200, 200-400 overlaps A by 150, 400-600 overlaps B by 200 (C only 40, B taken first)
    expect(sections().map((s) => [s.id, s.x1, s.x2, s.values.speed])).toEqual([
      ['A', 0, 200, '80'],
      ['TS1', 200, 400, ''],
      ['B', 400, 600, '60'],
    ]);
    expect(r.removed).toEqual(['C']);
    // IDs of sections elsewhere (X9: another track) stay in the list
    expect(refs('J1')).toBe('A, TS1, X9');
    expect(refs('J2')).toBe('TS1, B');
  });

  it('a section whose span did not change keeps its values (no km / length rewrite)', async () => {
    const { graph, sections } = await setup(model(track('T1', 0, 400, 100, ' rdLength="400"'), section('S7', 0, 200, 100, ' rdLength="123"'), joint('J1', 200, 100)));
    splitTracksIntoSections(graph.getDataModel());
    expect(sections().map((s) => [s.id, s.values.length])).toEqual([
      ['S7', '123'],
      ['TS1', '200'],
    ]);
  });

  it('a joint at a track end or beside another track is no boundary; tracks without points are untouched', async () => {
    const { graph, sections } = await setup(model(track('T1', 0, 400, 100), track('T2', 0, 400, 200), joint('J1', 2, 100), joint('J2', 200, 130), joint('J3', 200, 100)));
    const r = splitTracksIntoSections(graph.getDataModel());
    expect(r.tracks).toEqual(['T1']);
    expect(sections().map((s) => [s.x1, s.x2, s.track])).toEqual([
      [0, 200, 'T1'],
      [200, 400, 'T1'],
    ]);
  });

  it('only the given tracks; Railway Script tracks are skipped', async () => {
    const { graph, cell, sections } = await setup(model(track('T1', 0, 400, 100), track('T2', 0, 400, 200, ' rdScript="t:T2"'), joint('J1', 200, 100), joint('J2', 200, 200)));
    let r = splitTracksIntoSections(graph.getDataModel(), { tracks: [cell('t2')] });
    expect(r.scriptTracks).toEqual(['T2']);
    expect(sections()).toHaveLength(0);
    r = splitTracksIntoSections(graph.getDataModel(), { tracks: [cell('t1')] });
    expect(r.tracks).toEqual(['T1']);
    expect(sections()).toHaveLength(2);
  });
});

describe('auto-split on detection point edits', () => {
  it('is a per-diagram setting: on by default, off = rdAutoSections="0" on the root cell, one undo step', async () => {
    const { graph, commands } = await setup(model(track('T1', 0, 600, 100)));
    const m = graph.getDataModel();
    expect(isAutoSectionsOn(m)).toBe(true);
    commands.clearHistory();
    toggleAutoSections(m);
    expect(isAutoSectionsOn(m)).toBe(false);
    expect(readRootAttribute(m, 'rdAutoSections')).toBe('0');
    commands.undo();
    expect(isAutoSectionsOn(m)).toBe(true);
    expect(readRootAttribute(m, 'rdAutoSections')).toBeNull();
  });

  it('inserting a joint splits the track in the same undo step', async () => {
    const { graph, sections, commands } = await setup(model(track('T1', 0, 600, 100)), true);
    commands.clearHistory();
    const tmp = createTestGraph();
    importDrawioXmlIntoModel(model(joint('J5', 300, 100)), tmp.getDataModel());
    graph.importCells([tmp.getDataModel().getCell('j5')!], 0, 0, graph.getDataModel().getCell('1'));
    cleanupTestGraph(tmp);
    expect(sections().map((s) => [s.id, s.x1, s.x2])).toEqual([
      ['TS1', 0, 300],
      ['TS2', 300, 600],
    ]);
    commands.undo();
    expect(sections()).toHaveLength(0);
    expect(commands.canUndo()).toBe(false);
  });

  it('moving a joint moves the boundary (IDs kept); deleting it merges the sections', async () => {
    const { graph, cell, sections, commands } = await setup(model(track('T1', 0, 600, 100), joint('J1', 200, 100), joint('J2', 400, 100)), true);
    splitTracksIntoSections(graph.getDataModel());
    commands.clearHistory();
    graph.moveCells([cell('j1')], 50, 0);
    expect(sections().map((s) => [s.id, s.x1, s.x2])).toEqual([
      ['TS1', 0, 250],
      ['TS2', 250, 400],
      ['TS3', 400, 600],
    ]);
    graph.removeCells([cell('j2')]);
    // the merged piece keeps the section it overlaps most (TS3: 200 of 350)
    expect(sections().map((s) => [s.id, s.x1, s.x2])).toEqual([
      ['TS1', 0, 250],
      ['TS3', 250, 600],
    ]);
    commands.undo();
    expect(sections()).toHaveLength(3);
    commands.undo();
    expect(sections().map((s) => s.x2)).toEqual([200, 400, 600]);
  });

  it('moving a joint off its track to another splits both', async () => {
    const { graph, cell, sections } = await setup(model(track('T1', 0, 600, 100), track('T2', 0, 600, 300), joint('J1', 300, 100)), true);
    splitTracksIntoSections(graph.getDataModel());
    graph.moveCells([cell('j1')], 0, 200);
    expect(sections().map((s) => [s.track, s.x1, s.x2]).sort()).toEqual([
      ['T1', 0, 600],
      ['T2', 0, 300],
      ['T2', 300, 600],
    ]);
  });

  it('leaves edits alone that insert sections (templates) or touch no detection point; off switch', async () => {
    const { graph, cell, sections } = await setup(model(track('T1', 0, 600, 100), joint('J1', 300, 100)), true);
    graph.moveCells([cell('t1')], 0, 0);
    expect(classifySectionEdit([])).toBeNull();
    const tmp = createTestGraph();
    importDrawioXmlIntoModel(model(section('N1', 0, 600, 100), joint('J7', 100, 100)), tmp.getDataModel());
    graph.importCells(tmp.getDataModel().getCell('1')!.children!.slice(), 0, 0, graph.getDataModel().getCell('1'));
    cleanupTestGraph(tmp);
    expect(sections().map((s) => s.id)).toEqual(['N1']);
    toggleAutoSections(graph.getDataModel());
    graph.moveCells([cell('j1')], 10, 0);
    expect(sections().map((s) => s.id)).toEqual(['N1']);
  });
});
