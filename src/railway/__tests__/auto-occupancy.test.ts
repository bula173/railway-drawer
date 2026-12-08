/**
 * Auto-occupy under trains (auto-occupancy-hook.ts + auto-occupancy.ts): moving / inserting a train
 * occupies the sections under it and gives the sections it left their previous state back, in the
 * SAME undo step; occupancy set by hand is kept; consists; edits that set section states themselves
 * (MCP follow) only get the markers; the setting switches it off; moved trains with a km follow.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RootChange } from '@maxgraph/core';
import type { Cell, Graph } from '@maxgraph/core';
import { importDrawioXmlIntoModel } from '../../services/drawio-xml';
import { GraphCommandService } from '../../services/graph-command-service';
import { cleanupTestGraph, createTestGraph } from '../../__tests__/setup';
import { readAttr, setRailwayData } from '../object-data';
import { applyObjectStates, resetAllStates, setStateOnCells } from '../state-apply';
import { AUTO_OCCUPIED_ATTR } from '../states';
import {
  classifyEdit,
  installAutoOccupancy,
  isAutoOccupancyOn,
  loadAutoOccupancy,
  resetAutoOccupancyCache,
  setAutoOccupancyOn,
} from '../auto-occupancy-hook';
import { sectionsUnderAllTrains } from '../auto-occupancy';

const obj = (id: string, attrs: string, cell: string): string => `<object label="" id="${id}" ${attrs}>${cell}</object>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const SECTION = 'edgeStyle=none;endArrow=none;html=1;strokeColor=#000000;strokeWidth=4;';
const section = (id: string, x1: number, x2: number, y: number, extra = ''): string =>
  obj(id.toLowerCase(), `rdKind="trackSection" rdId="${id}"${extra}`, `<mxCell style="${SECTION}" edge="1" parent="1">${line(x1, y, x2, y)}</mxCell>`);
const train = (id: string, x: number, extra = '', y = 80): string =>
  obj(id.toLowerCase(), `rdKind="train" rdId="${id}"${extra}`, `<mxCell style="rounded=0;" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="100" height="16" as="geometry"/></mxCell>`);

/**
 *   [TR1]                                 y = 80..96
 *   ====TC1==========|=======TC2=======|====TC4====    y = 100   (0-200, 200-500, 500-800)
 *   ===============TC3 (parallel)================      y = 125   (25 below: never taken for TR1)
 */
const LAYOUT = (trains = train('TR1', 40)): string => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
${section('TC1', 0, 200, 100)}
${section('TC2', 200, 500, 100)}
${section('TC4', 500, 800, 100)}
${section('TC3', 0, 800, 125)}
${trains}
</root></mxGraphModel>`;

let graph: Graph | null = null;
let commands: GraphCommandService | null = null;
let uninstall: (() => void) | null = null;

async function setup(xml = LAYOUT()): Promise<{ graph: Graph; cell: (id: string) => Cell; commands: GraphCommandService; state: (id: string) => string; marker: (id: string) => string }> {
  graph = createTestGraph();
  importDrawioXmlIntoModel(xml, graph.getDataModel());
  commands = new GraphCommandService(graph);
  uninstall = installAutoOccupancy(graph);
  await loadAutoOccupancy();
  const model = graph.getDataModel();
  const cell = (id: string): Cell => model.getCell(id)!;
  return {
    graph,
    commands,
    cell,
    state: (id) => readAttr(cell(id), 'rdState'),
    marker: (id) => readAttr(cell(id), AUTO_OCCUPIED_ATTR),
  };
}

beforeEach(() => {
  localStorage.clear();
  resetAutoOccupancyCache();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  commands?.destroy();
  commands = null;
  if (graph) cleanupTestGraph(graph);
  graph = null;
});

describe('auto-occupy under trains', () => {
  it('is on by default and persisted', () => {
    expect(isAutoOccupancyOn()).toBe(true);
    setAutoOccupancyOn(false);
    resetAutoOccupancyCache();
    expect(isAutoOccupancyOn()).toBe(false);
    expect(localStorage.getItem('rd.railway.autoOccupancy')).toBe('0');
  });

  it('finds the sections under the drawn train (nearest line, no touching neighbour)', async () => {
    const { graph, cell } = await setup(LAYOUT(train('TR1', 100)));
    expect([...sectionsUnderAllTrains(graph)].map((c) => c.getId())).toEqual(['tc1']);
    graph.moveCells([cell('tr1')], 97, 0); // 197..297: 3 units on TC1 (< MIN_OVERLAP) -> TC2 only
    expect([...sectionsUnderAllTrains(graph)].map((c) => c.getId()).sort()).toEqual(['tc2']);
    graph.moveCells([cell('tr1')], -5, 0); // 192..292: 8 units on TC1, the rest on TC2
    expect([...sectionsUnderAllTrains(graph)].map((c) => c.getId()).sort()).toEqual(['tc1', 'tc2']);
  });

  it('a moved train occupies the new sections and frees the ones it left, one undo step', async () => {
    const { graph, cell, commands, state, marker } = await setup();
    graph.moveCells([cell('tr1')], 1, 0); // a nudge: TC1 becomes occupied (train already there)
    expect(state('tc1')).toBe('occupied');
    expect(marker('tc1')).toBe('none');
    expect(state('tc3')).toBe('');
    commands.clearHistory();

    graph.moveCells([cell('tr1')], 260, 0); // 301..401: on TC2
    expect(state('tc1')).toBe('');
    expect(marker('tc1')).toBe('');
    expect(state('tc2')).toBe('occupied');
    expect(marker('tc2')).toBe('none');
    // the drawn look came back exactly
    expect(readAttr(cell('tc1'), 'rdBaseStyle')).toBe('');

    commands.undo();
    expect(cell('tr1').getGeometry()!.x).toBe(41);
    expect(state('tc1')).toBe('occupied');
    expect(state('tc2')).toBe('');
    expect(commands.canUndo()).toBe(false);
    commands.redo();
    expect(state('tc1')).toBe('');
    expect(state('tc2')).toBe('occupied');
  });

  it('an inserted train occupies the sections under it; deleting it frees them', async () => {
    const { graph, cell, commands, state } = await setup(LAYOUT(''));
    const model = graph.getDataModel();
    const tmp = createTestGraph();
    importDrawioXmlIntoModel(LAYOUT(train('TR9', 600)), tmp.getDataModel());
    const t = tmp.getDataModel().getCell('tr9')!;
    graph.importCells([t], 0, 0, model.getCell('1'));
    cleanupTestGraph(tmp);
    expect(state('tc4')).toBe('occupied');
    const inserted = graph.getChildVertices(model.getCell('1')).find((c) => readAttr(c, 'rdId') === 'TR9')!;
    graph.removeCells([inserted]);
    expect(state('tc4')).toBe('');
    commands.undo();
    expect(state('tc4')).toBe('occupied');
    expect(cell('tc1')).toBeTruthy();
  });

  it('a drawing inserted with its sections (template, pasted layout) keeps its states as drawn', async () => {
    const { graph, state } = await setup(LAYOUT(''));
    const model = graph.getDataModel();
    const tmp = createTestGraph();
    importDrawioXmlIntoModel(LAYOUT(train('TR9', 600)).replace(/id="(tc\d|tr9)"/g, 'id="n$1"').replace(/rdId="TC/g, 'rdId="NTC'), tmp.getDataModel());
    const cells = tmp.getDataModel().getCell('1')!.children!.slice();
    const inserted = graph.importCells(cells, 0, 300, model.getCell('1')); // 300 below the existing one
    cleanupTestGraph(tmp);
    const byRdId = (id: string): Cell => inserted.find((c) => readAttr(c, 'rdId') === id)!;
    expect(readAttr(byRdId('NTC4'), 'rdState')).toBe('');
    expect(state('tc4')).toBe('');
    // the next move of its train takes over
    graph.moveCells([byRdId('TR9')], 1, 0);
    expect(readAttr(byRdId('NTC4'), 'rdState')).toBe('occupied');
  });

  it('keeps occupancy set by hand and gives back the previous state (route reserved)', async () => {
    const { graph, cell, state, marker } = await setup();
    setStateOnCells(graph, [cell('tc4')], 'state', 'occupied'); // no train there: kept
    setStateOnCells(graph, [cell('tc2')], 'state', 'reserved');
    graph.moveCells([cell('tr1')], 260, 0);
    expect(state('tc2')).toBe('occupied');
    expect(marker('tc2')).toBe('reserved');
    graph.moveCells([cell('tr1')], 400, 0); // 700..800: TC4 (already occupied by hand)
    expect(state('tc2')).toBe('reserved');
    expect(marker('tc2')).toBe('');
    expect(state('tc4')).toBe('occupied');
    expect(marker('tc4')).toBe('');
    graph.moveCells([cell('tr1')], -700, 0); // back on TC1: TC4 stays occupied (set by hand)
    expect(state('tc4')).toBe('occupied');
    expect(state('tc1')).toBe('occupied');
  });

  it('a section changed by hand while auto-occupied is no longer the train\'s', async () => {
    const { graph, cell, state, marker } = await setup();
    graph.moveCells([cell('tr1')], 260, 0);
    expect(marker('tc2')).toBe('none');
    setStateOnCells(graph, [cell('tc2')], 'state', 'disturbed');
    graph.moveCells([cell('tr1')], -260, 0);
    expect(state('tc2')).toBe('disturbed');
    expect(marker('tc2')).toBe('');
  });

  it('consist: sections stay occupied while another vehicle still covers them', async () => {
    const { graph, cell, state } = await setup(LAYOUT(`${train('TR1', 210, ' rdCoupledTo="TR2"')}${train('TR2', 320)}`));
    graph.moveCells([cell('tr1'), cell('tr2')], 1, 0);
    expect(state('tc2')).toBe('occupied');
    graph.moveCells([cell('tr2')], 300, 0); // TR2 to 621..721 (TC4), TR1 still on TC2
    expect(state('tc2')).toBe('occupied');
    expect(state('tc4')).toBe('occupied');
    graph.moveCells([cell('tr1')], 300, 0); // TR1 to 511..611 (TC4)
    expect(state('tc2')).toBe('');
    expect(state('tc4')).toBe('occupied');
  });

  it('switched off: moving a train changes no state', async () => {
    setAutoOccupancyOn(false);
    const { graph, cell, state } = await setup();
    graph.moveCells([cell('tr1')], 260, 0);
    expect(state('tc1')).toBe('');
    expect(state('tc2')).toBe('');
  });

  it('an edit that sets section states itself (MCP follow) only gets the markers', async () => {
    const { graph, cell, state, marker } = await setup();
    const model = graph.getDataModel();
    model.beginUpdate();
    try {
      graph.moveCells([cell('tr1')], 260, 0);
      // the follow plan decided otherwise (e.g. by km): TC2 + TC4 occupied, TC1 untouched
      applyObjectStates(graph, [{ cell: cell('tc2'), change: { state: 'occupied' } }, { cell: cell('tc4'), change: { state: 'occupied' } }]);
    } finally {
      model.endUpdate();
    }
    expect(state('tc2')).toBe('occupied');
    expect(marker('tc2')).toBe('none'); // under the train: adopted
    expect(state('tc4')).toBe('occupied');
    expect(marker('tc4')).toBe(''); // not under it: left as the edit set it
    expect(state('tc1')).toBe('');
    graph.moveCells([cell('tr1')], -260, 0); // a drag later frees the adopted section
    expect(state('tc2')).toBe('');
    expect(state('tc4')).toBe('occupied');
    expect(state('tc1')).toBe('occupied');
  });

  it('a moved train with a km gets rdKm / rdTrackId from its new position', async () => {
    const track = obj('t1', 'rdKind="track" rdId="T1" rdKmStart="10" rdKmEnd="10.8"', `<mxCell style="endArrow=none;" edge="1" parent="1">${line(0, 100, 800, 100)}</mxCell>`);
    const { graph, cell, commands } = await setup(LAYOUT(`${track}${train('TR1', 40, ' rdKm="10.14" rdTrackId="T1" rdLength="100"')}`));
    graph.moveCells([cell('tr1')], 300, 0); // 340..440 -> front (nominal) km 10.44
    expect(readAttr(cell('tr1'), 'rdKm')).toBe('10.44');
    expect(readAttr(cell('tr1'), 'rdTrackId')).toBe('T1');
    commands.undo();
    expect(readAttr(cell('tr1'), 'rdKm')).toBe('10.14');
    // an edit that sets the km itself keeps its value
    const model = graph.getDataModel();
    model.beginUpdate();
    try {
      graph.moveCells([cell('tr1')], 300, 0);
      setRailwayData(model, [cell('tr1')], { attrs: { rdKm: '10.5' } });
    } finally {
      model.endUpdate();
    }
    expect(readAttr(cell('tr1'), 'rdKm')).toBe('10.5');
  });

  it('reset all states drops the markers; loading a model (RootChange) is left alone', async () => {
    const { graph, cell, marker } = await setup();
    graph.moveCells([cell('tr1')], 1, 0);
    expect(marker('tc1')).toBe('none');
    resetAllStates(graph);
    expect(marker('tc1')).toBe('');
    expect(classifyEdit([new RootChange(graph.getDataModel(), null)])).toBeNull();
  });
});
