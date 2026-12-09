/**
 * Routes between consecutive signals (auto-routes.ts + auto-routes-hook.ts): one route per points
 * path from a train signal to the next one facing the same way, marked auto; inserting a signal
 * between two others replaces the auto route by two, deleting it gives it back, all in the edit's
 * undo step; routes drawn by hand stay unless their signal is deleted; shunting signals and
 * opposite directions get none; the setting switches it off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Cell, Graph } from '@maxgraph/core';
import { importDrawioXmlIntoModel } from '../../services/drawio-xml';
import { GraphCommandService } from '../../services/graph-command-service';
import { cleanupTestGraph, createTestGraph } from '../../__tests__/setup';
import { allCells, getCellKind, readAttr } from '../object-data';
import { AUTO_ROUTE_ATTR, createRoutes } from '../auto-routes';
import { addRoute } from '../route-store';
import { findRoutePaths } from '../routes';
import { buildTopology } from '../topology';
import { collectObjects } from '../validation';
import { classifyRouteEdit, installAutoRoutes, isAutoRoutesOn, loadAutoRoutes, toggleAutoRoutes } from '../auto-routes-hook';
import { readRootAttribute } from '../project-settings';

const obj = (id: string, attrs: string, cell: string): string => `<object label="" id="${id}" ${attrs}>${cell}</object>`;
const line = (kind: string, id: string, pts: Array<[number, number]>): string =>
  obj(
    id.toLowerCase(),
    `rdKind="${kind}" rdId="${id}"`,
    `<mxCell style="endArrow=none;" edge="1" parent="1"><mxGeometry relative="1" as="geometry"><mxPoint x="${pts[0][0]}" y="${pts[0][1]}" as="sourcePoint"/><mxPoint x="${pts[1][0]}" y="${pts[1][1]}" as="targetPoint"/></mxGeometry></mxCell>`
  );
/** A 20x20 signal centred on (cx, cy). */
const signal = (id: string, direction: string, cx: number, cy: number, type = 'main'): string =>
  obj(id.toLowerCase(), `rdKind="signal" rdId="${id}" rdDirection="${direction}" rdSignalType="${type}"`, `<mxCell style="rounded=0;" vertex="1" parent="1"><mxGeometry x="${cx - 10}" y="${cy - 10}" width="20" height="20" as="geometry"/></mxCell>`);
const model = (...cells: string[]): string => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('\n')}</root></mxGraphModel>`;

/**
 *   S1>       W1                S2>
 *   T1 =========*======================  y=100, x 0..600
 *                \
 *   T2            *====================  y=200, x 300..800, S3> at x=700
 */
const STATION = [
  line('track', 'T1', [[0, 100], [600, 100]]),
  line('track', 'T2', [[300, 200], [800, 200]]),
  line('points', 'W1', [[200, 100], [300, 200]]),
  signal('S1', 'nominal', 50, 115),
  signal('S2', 'nominal', 550, 115),
  signal('S3', 'nominal', 700, 215),
];

let graph: Graph | null = null;
let commands: GraphCommandService | null = null;
let uninstall: (() => void) | null = null;

interface Route {
  id: string;
  from: string;
  to: string;
  points: string;
  auto: string;
}

async function setup(xml: string, auto = false): Promise<{ graph: Graph; cell: (id: string) => Cell; commands: GraphCommandService; routes: () => Route[]; insert: (cellXml: string) => void }> {
  graph = createTestGraph();
  importDrawioXmlIntoModel(xml, graph.getDataModel());
  commands = new GraphCommandService(graph);
  if (auto) {
    uninstall = installAutoRoutes(graph);
    await loadAutoRoutes();
  }
  const g = graph;
  const m = g.getDataModel();
  const cell = (id: string): Cell => allCells(m).find((c) => readAttr(c, 'rdId') === id)!;
  const routes = (): Route[] =>
    allCells(m)
      .filter((c) => getCellKind(c) === 'route')
      .map((c) => ({ id: readAttr(c, 'rdId'), from: readAttr(c, 'rdEntrySignal'), to: readAttr(c, 'rdExitSignal'), points: readAttr(c, 'rdPoints'), auto: readAttr(c, AUTO_ROUTE_ATTR) }))
      .sort((a, b) => `${a.from}${a.to}${a.points}`.localeCompare(`${b.from}${b.to}${b.points}`));
  const insert = (cellXml: string): void => {
    const tmp = createTestGraph();
    importDrawioXmlIntoModel(model(cellXml), tmp.getDataModel());
    g.importCells(tmp.getDataModel().getCell('1')!.children!.slice(), 0, 0, m.getCell('1'));
    cleanupTestGraph(tmp);
  };
  return { graph: g, cell, commands, routes, insert };
}

const pairs = (routes: Route[]): string[] => routes.map((r) => `${r.from}>${r.to}${r.points ? ` ${r.points}` : ''}`);


afterEach(() => {
  uninstall?.();
  uninstall = null;
  commands?.destroy();
  commands = null;
  if (graph) cleanupTestGraph(graph);
  graph = null;
});

describe('create routes', () => {
  it('one route per points path to the next signal facing the same way, marked auto, one undo step', async () => {
    const { graph, cell, routes, commands } = await setup(model(...STATION));
    commands.clearHistory();
    const r = createRoutes(graph);
    expect(r.created).toEqual(['R1', 'R2']);
    expect(pairs(routes())).toEqual(['S1>S2 W1:normal', 'S1>S3 W1:reverse']);
    expect(routes().every((x) => x.auto === '1')).toBe(true);
    expect(readAttr(cell('S1'), 'rdRoutes')).toBe('R1, R2');
    // up to date
    expect(createRoutes(graph)).toEqual({ created: [], updated: [], removed: [] });
    commands.undo();
    expect(routes()).toEqual([]);
    expect(readAttr(cell('S1'), 'rdRoutes')).toBe('');
    expect(commands.canUndo()).toBe(false);
  });

  it('no routes from shunting signals, none against the direction; hand-drawn routes are kept', async () => {
    const { graph, routes } = await setup(
      model(
        line('track', 'T1', [[0, 100], [800, 100]]),
        signal('S1', 'nominal', 50, 115),
        signal('S2', 'reverse', 400, 85),
        signal('SH1', 'nominal', 300, 115, 'shunting'),
        signal('S3', 'nominal', 700, 115),
        obj('r9', 'rdKind="route" rdId="R9" rdEntrySignal="S3" rdExitSignal="S1"', '<mxCell vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>')
      )
    );
    createRoutes(graph);
    // S1 -> S3 past the shunting signal; S2 (reverse) has no signal ahead; R9 (no path) stays
    expect(pairs(routes())).toEqual(['S1>S3', 'S3>S1']);
    expect(routes().find((x) => x.id === 'R9')!.auto).toBe('');
  });

  it('adding the same route by hand (Route tool, AI, suggestion) adopts the auto route: new ID, no marker, no duplicate', async () => {
    const { graph, cell, routes } = await setup(model(...STATION));
    createRoutes(graph);
    const objects = collectObjects(graph.getDataModel());
    const s1 = objects.find((o) => o.id === 'S1')!;
    const s3 = objects.find((o) => o.id === 'S3')!;
    const path = findRoutePaths(buildTopology(objects), s1, s3).paths[0];
    addRoute(graph, path, s1, s3, 'R7');
    expect(routes().map((r) => [r.id, r.from, r.to, r.auto])).toEqual([
      ['R1', 'S1', 'S2', '1'],
      ['R7', 'S1', 'S3', ''],
    ]);
    expect(readAttr(cell('S1'), 'rdRoutes')).toBe('R1, R7');
  });

  it('routes naming a deleted signal are removed, also hand-drawn ones', async () => {
    const { graph, cell, routes } = await setup(
      model(...STATION, obj('r9', 'rdKind="route" rdId="R9" rdEntrySignal="S1" rdExitSignal="S7"', '<mxCell vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>'))
    );
    createRoutes(graph);
    expect(routes().map((x) => x.id)).not.toContain('R9');
    expect(readAttr(cell('S1'), 'rdRoutes')).toBe('R1, R2');
  });
});

describe('auto-create routes on signal edits', () => {
  it('is a per-diagram setting: on by default, off = rdAutoRoutes="0" on the root cell', async () => {
    const { graph } = await setup(model(...STATION));
    const m = graph.getDataModel();
    expect(isAutoRoutesOn(m)).toBe(true);
    toggleAutoRoutes(m);
    expect(isAutoRoutesOn(m)).toBe(false);
    expect(readRootAttribute(m, 'rdAutoRoutes')).toBe('0');
  });

  it('signals of a Railway Script get no routes (the script owns them)', async () => {
    const { graph, routes } = await setup(model(...STATION.map((c) => c.replace('rdKind="signal"', 'rdKind="signal" rdScript="x"'))));
    expect(createRoutes(graph).created).toEqual([]);
    expect(routes()).toEqual([]);
  });

  it('a signal inserted between two: the auto route is replaced by two, in the same undo step', async () => {
    const { graph, cell, routes, commands, insert } = await setup(model(...STATION), true);
    createRoutes(graph);
    commands.clearHistory();
    insert(signal('S4', 'nominal', 450, 115));
    expect(pairs(routes())).toEqual(['S1>S3 W1:reverse', 'S1>S4 W1:normal', 'S4>S2']);
    expect(readAttr(cell('S1'), 'rdRoutes')).toBe('R2, R1');
    expect(readAttr(cell('S4'), 'rdRoutes')).toBe('R3');
    commands.undo();
    expect(pairs(routes())).toEqual(['S1>S2 W1:normal', 'S1>S3 W1:reverse']);
    expect(commands.canUndo()).toBe(false);
  });

  it('deleting the signal between gives the route back; a hand-drawn blocked route stays', async () => {
    const { graph, cell, routes, insert } = await setup(model(...STATION, signal('S4', 'nominal', 450, 115)), true);
    createRoutes(graph);
    expect(pairs(routes())).toEqual(['S1>S3 W1:reverse', 'S1>S4 W1:normal', 'S4>S2']);
    graph.removeCells([cell('S4')]);
    expect(pairs(routes())).toEqual(['S1>S2 W1:normal', 'S1>S3 W1:reverse']);
    // a route drawn by hand (no auto marker) whose path a new signal blocks is kept
    for (const c of allCells(graph.getDataModel()).filter((x) => getCellKind(x) === 'route')) c.getValue().removeAttribute(AUTO_ROUTE_ATTR);
    insert(signal('S5', 'nominal', 450, 115));
    expect(pairs(routes())).toEqual(['S1>S2 W1:normal', 'S1>S3 W1:reverse', 'S1>S5 W1:normal', 'S5>S2']);
  });

  it('moving a signal updates the geometry of its routes; edits without signals or with routes are left alone; off switch', async () => {
    const { graph, cell, routes, insert } = await setup(model(...STATION), true);
    createRoutes(graph);
    const before = cell('S2').getGeometry()!.x;
    graph.moveCells([cell('S2')], -100, 0);
    expect(cell('S2').getGeometry()!.x).toBe(before - 100);
    const r1 = allCells(graph.getDataModel()).find((c) => readAttr(c, 'rdId') === 'R1')!;
    expect(Math.round(r1.getGeometry()!.targetPoint!.x)).toBe(450);
    expect(classifyRouteEdit([])).toBeNull();
    insert(obj('r8', 'rdKind="route" rdId="R8" rdEntrySignal="S2" rdExitSignal="S1"', '<mxCell vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>') + signal('S6', 'nominal', 500, 215));
    expect(routes().map((x) => x.id)).toContain('R8');
    expect(pairs(routes())).not.toContain('S6>S3');
    toggleAutoRoutes(graph.getDataModel());
    insert(signal('S7', 'nominal', 600, 215));
    expect(pairs(routes())).not.toContain('S7>S3');
  });
});
