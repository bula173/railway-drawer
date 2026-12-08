/**
 * The train as the app draws it (train-symbol.ts): the ERTMS library pictogram "Train Connected"
 * with its exact cells, the level text, the radio mark only for L2 / L3, the length bar, the
 * mirrored reverse train (built and orientTrain on a drawn one, also an older capsule train), the
 * Railway Script placement (standing on the line, nose at the km, length to scale) and the migration
 * of an older capsule train when the script is applied again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Cell as CellClass, Geometry, GraphDataModel } from '@maxgraph/core';
import { parseDrawioStyle } from '../../format/drawio-xml';
import type { Cell } from '@maxgraph/core';
import { ertmsEntries } from '../../railml/__tests__/helpers';
import { importDrawioXmlIntoModel, registerDrawioCodecs } from '../../services/drawio-xml';
import { parseScript } from '../../railway-script/parse';
import { buildScriptModel, scriptCellId } from '../../railway-script/build';
import { executeAiTool } from '../../ai/tools';
import type { TestTarget } from '../../ai/__tests__/helpers';
import { createTestTarget } from '../../ai/__tests__/helpers';
import { styleOf } from '../layout-lint';
import { Symbols } from '../schematic';
import { standardSize } from '../symbol-sizes';
import { orientTrain } from '../train-follow';
import { collectObjects } from '../validation';
import { TRAIN_ABOVE_TRACK, TRAIN_BAR_KEY, TRAIN_ENTRY, TRAIN_MAX_W, pictogramFacing, stretchTrain, trainLevelText, trainSymbol } from '../train-symbol';

const entry = (): { title: string; xml: string; w: number; h: number } => new Symbols(ertmsEntries()).get(TRAIN_ENTRY)!;

/** The symbol's XML imported into a model; returns the train group. */
function drawn(values: Record<string, string>): { model: GraphDataModel; cell: Cell } {
  registerDrawioCodecs();
  const model = new GraphDataModel();
  importDrawioXmlIntoModel(trainSymbol(entry(), values)!.xml, model);
  const cell = model.getRoot()!.getChildAt(0).getChildAt(0);
  return { model, cell };
}

const descendants = (c: Cell): Cell[] => (c.getChildren?.() ?? []).flatMap((k) => [k, ...descendants(k)]);
const geometries = (c: Cell): string => JSON.stringify(descendants(c).map((k) => { const g = k.getGeometry(); return g ? [g.x, g.y, g.width, g.height, g.sourcePoint?.x ?? null, g.targetPoint?.x ?? null] : null; }));
const textOf = (c: Cell): string => descendants(c).map((k) => k.getValue()).find((v) => typeof v === 'string' && v.length > 0) as string;
const barOf = (c: Cell): Cell => (c.getChildren?.() ?? []).find((k) => styleOf(k)[TRAIN_BAR_KEY] === '1')!;

describe('train symbol from the ERTMS library', () => {
  it('is the "Train Connected" pictogram with its exact styles, at the standard size, plus the length bar', () => {
    const lib = entry();
    const sym = trainSymbol(lib, { etcsLevel: '2' })!;
    expect({ w: sym.w, h: sym.h }).toEqual(standardSize('train'));
    const styles = (xml: string): string[] => Array.from(new DOMParser().parseFromString(xml, 'application/xml').getElementsByTagName('mxCell')).map((c) => c.getAttribute('style') ?? '').filter(Boolean);
    const generated = styles(sym.xml);
    // every library cell is there with its style unchanged (L2: the radio mark too) and one bar more
    for (const st of styles(lib.xml)) expect(generated).toContain(st);
    expect(generated.length).toBe(styles(lib.xml).length + 1);
    expect(generated.filter((s) => s.includes(`${TRAIN_BAR_KEY}=1`))).toHaveLength(1);
    expect(sym.title).toBe('train etcs l2 right');
  });

  it('shows the ETCS level; the radio mark only for a radio level', () => {
    expect(trainLevelText('2')).toBe('ETCS L2');
    expect(trainLevelText('0')).toBe('ETCS L0');
    expect(trainLevelText('NTC')).toBe('NTC');
    expect(trainLevelText('')).toBe('ETCS');
    const radio = (values: Record<string, string>): boolean => trainSymbol(entry(), values)!.xml.includes('wireless_connection');
    expect(radio({ etcsLevel: '2' })).toBe(true);
    expect(radio({ etcsLevel: '3' })).toBe(true);
    expect(radio({ etcsLevel: '1' })).toBe(false);
    expect(radio({ etcsLevel: 'NTC' })).toBe(false);
    expect(radio({})).toBe(false);
    expect(textOf(drawn({ etcsLevel: '1' }).cell)).toBe('ETCS L1');
    expect(textOf(drawn({ etcsLevel: 'NTC' }).cell)).toBe('NTC');
  });

  it('a reverse train is the mirror image: arrow west, pictures flipped, the radio mark rotated the other way', () => {
    const { cell } = drawn({ etcsLevel: '2', direction: 'reverse' });
    expect(pictogramFacing(cell)).toBe('west');
    const xml = trainSymbol(entry(), { etcsLevel: '2', direction: 'reverse' })!.xml;
    expect(xml).toMatch(/wireless_connection[^"]*rotation=45/);
    expect(xml).toMatch(/shape=stencil\([^)]*\)[^"]*flipH=1/);
    // texts only move (the level stays readable)
    expect(xml).not.toMatch(/text;[^"]*flipH/);
    expect(pictogramFacing(drawn({ etcsLevel: '2' }).cell)).toBe('east');
  });

  it('orientTrain mirrors a drawn pictogram train and back to the same drawing', () => {
    const { model, cell } = drawn({ etcsLevel: '2' });
    const before = geometries(cell);
    const reverse = drawn({ etcsLevel: '2', direction: 'reverse' });
    model.beginUpdate();
    try {
      expect(orientTrain(model, cell, 'reverse')).toBe(true);
      expect(orientTrain(model, cell, 'reverse')).toBe(false);
    } finally {
      model.endUpdate();
    }
    expect(pictogramFacing(cell)).toBe('west');
    // the same as the symbol built reverse
    expect(geometries(cell)).toBe(geometries(reverse.cell));
    expect(styleOf(descendants(cell).find((k) => styleOf(k).shape?.includes('wireless'))!).rotation).toBe('45');
    model.beginUpdate();
    try {
      orientTrain(model, cell, 'nominal');
    } finally {
      model.endUpdate();
    }
    expect(geometries(cell)).toBe(before);
    expect(styleOf(descendants(cell).find((k) => styleOf(k).shape?.includes('wireless'))!).flipH ?? '0').not.toBe('1');
  });

  it('orientTrain still turns an older generated train (body + nose triangle)', () => {
    registerDrawioCodecs();
    const model = new GraphDataModel();
    importDrawioXmlIntoModel(
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
        '<object label="%rdId% ▶" rdKind="train" rdId="TR1" id="t"><mxCell style="group;" vertex="1" parent="1"><mxGeometry x="100" y="100" width="50" height="12" as="geometry"/></mxCell></object>' +
        '<mxCell id="b" value="" style="rounded=1;arcSize=30;fillColor=#1565c0;" vertex="1" parent="t"><mxGeometry width="41" height="12" as="geometry"/></mxCell>' +
        '<mxCell id="n" value="" style="triangle;direction=east;fillColor=#1565c0;" vertex="1" parent="t"><mxGeometry x="40" y="1" width="10" height="10" as="geometry"/></mxCell>' +
        '</root></mxGraphModel>',
      model
    );
    const cell = model.getCell('t')!;
    model.beginUpdate();
    try {
      expect(orientTrain(model, cell, 'reverse')).toBe(true);
    } finally {
      model.endUpdate();
    }
    expect(styleOf(model.getCell('n')!).direction).toBe('west');
    expect(model.getCell('n')!.getGeometry()!.x).toBe(0);
  });

  it('stretchTrain: the pictogram stays at the front, the bar runs back to the tail', () => {
    for (const direction of ['nominal', 'reverse']) {
      const { model, cell } = drawn({ etcsLevel: '2', direction });
      const picture = (cell.getChildren() ?? []).find((k) => k !== barOf(cell) && k.getChildCount() > 0 && descendants(k).some((d) => d.isEdge()))!;
      model.beginUpdate();
      try {
        expect(stretchTrain(model, cell, 150)).toBe(true);
        const g = cell.getGeometry()!.clone();
        g.width = 150;
        model.setGeometry(cell, g);
      } finally {
        model.endUpdate();
      }
      const bar = barOf(cell).getGeometry()!;
      const pg = picture.getGeometry()!;
      expect(pg.width).toBe(50);
      if (direction === 'nominal') {
        expect(pg.x).toBe(100);
        expect([bar.x, bar.width]).toEqual([0, 110]);
      } else {
        expect(pg.x).toBe(0);
        expect([bar.x, bar.width]).toEqual([40, 110]);
      }
      expect(pictogramFacing(cell)).toBe(direction === 'reverse' ? 'west' : 'east');
    }
  });
});

describe('Railway Script trains', () => {
  const SCRIPT = (trains: string): string => `railwayScript: 1
name: Trains
tracks:
  - { id: T1, startKm: 0.000, endKm: 2.000 }
trains:
${trains}`;

  it('stand on the track line with the nose at the km, drawn to their length (pictogram minimum, capped)', () => {
    const parsed = parseScript(
      SCRIPT(`  - { id: TR1, track: T1, at: 0.500, direction: nominal, etcsLevel: '2', length: 200 }
  - { id: TR2, track: T1, at: 0.700, direction: reverse, etcsLevel: '1', length: 400 }
  - { id: TR3, track: T1, at: 1.500, direction: nominal, etcsLevel: '2', length: 30 }
  - { id: TR4, track: T1, at: 1.990, direction: nominal, etcsLevel: '2', length: 900 }`)
    );
    expect(parsed.model, JSON.stringify(parsed.diagnostics)).toBeTruthy();
    const { model } = buildScriptModel(parsed.model!, ertmsEntries());
    const objs = new Map(collectObjects(model).map((o) => [o.id, o]));
    const track = objs.get('T1')!.cell.getGeometry()!;
    const y0 = track.sourcePoint!.y;
    const x0 = track.sourcePoint!.x;
    const xAt = (km: number): number => x0 + km * 1000 * 0.5;
    const box = (id: string) => objs.get(id)!.cell.getGeometry()!;
    for (const id of ['TR1', 'TR2', 'TR3', 'TR4']) expect(box(id).y + box(id).height, id).toBeCloseTo(y0 - TRAIN_ABOVE_TRACK, 1);
    // 200 m at 0.5 units/m: 100 units, the nose (right edge) at km 0.5
    expect(box('TR1').width).toBeCloseTo(100, 1);
    expect(box('TR1').x + box('TR1').width).toBeCloseTo(xAt(0.5), 1);
    // reverse: the nose on the left at its km, the pictogram there, the bar behind (right)
    expect(box('TR2').width).toBeCloseTo(200, 1);
    expect(box('TR2').x).toBeCloseTo(xAt(0.7), 1);
    expect(pictogramFacing(objs.get('TR2')!.cell)).toBe('west');
    expect(barOf(objs.get('TR2')!.cell).getGeometry()!.x).toBe(40);
    // a train drawn as just the pictogram keeps its bar hidden under the rear car
    expect([barOf(objs.get('TR3')!.cell).getGeometry()!.x, barOf(objs.get('TR3')!.cell).getGeometry()!.width]).toEqual([7, 3]);
    // shorter than the pictogram: the pictogram; longer than the cap: capped
    expect(box('TR3').width).toBe(standardSize('train').w);
    expect(box('TR4').width).toBe(TRAIN_MAX_W);
    expect(textOf(objs.get('TR2')!.cell)).toBe('ETCS L1');
    expect((objs.get('TR1')!.cell.getValue() as Element).getAttribute('rdScriptShape')).toBe('symbol:train etcs l2 right');
  });
});

describe('older drawings', () => {
  let t: TestTarget | null = null;
  afterEach(() => {
    t?.destroy();
    t = null;
  });

  it('a capsule train of an older Railway Script drawing becomes the pictogram when the script is applied again', async () => {
    t = createTestTarget();
    const script = { railwayScript: 1, name: 'Old', tracks: [{ id: 'T1', startKm: 0, endKm: 1 }], trains: [{ id: 'TR1', track: 'T1', at: 0.5, direction: 'nominal', etcsLevel: '2' }] };
    expect((await executeAiTool(t, 'apply_railway_script', { data: script })).ok).toBe(true);
    const id = scriptCellId('train:TR1');
    const model = t.graph.getDataModel();
    const now = model.getCell(id)!;
    const g = now.getGeometry()!;
    // swap in the old capsule symbol, as an older version drew it
    model.beginUpdate();
    try {
      for (const k of [...(now.getChildren() ?? [])]) model.remove(k);
      const v = (now.getValue() as Element).cloneNode(true) as Element;
      v.setAttribute('rdScriptShape', 'symbol:train right');
      model.setValue(now, v);
    } finally {
      model.endUpdate();
    }
    model.beginUpdate();
    try {
      const part = (cid: string, style: string, x: number, y: number, w: number, h: number): void => {
        const c = new CellClass('', new Geometry(x, y, w, h), parseDrawioStyle(style));
        c.setId(cid);
        c.setVertex(true);
        model.add(now, c);
      };
      part('old-b', 'rounded=1;arcSize=30;fillColor=#1565c0;', 0, 0, 41, 12);
      part('old-n', 'triangle;direction=east;fillColor=#1565c0;', 40, 1, 10, 10);
    } finally {
      model.endUpdate();
    }
    expect(pictogramFacing(model.getCell(id)!)).toBeNull();
    expect((await executeAiTool(t, 'apply_railway_script', { data: script })).ok).toBe(true);
    const train = collectObjects(model).find((o) => o.id === 'TR1')!;
    expect(pictogramFacing(train.cell)).toBe('east');
    expect(train.cell.getGeometry()!.width).toBe(g.width);
    expect(model.getCell('old-n')).toBeFalsy();
  });
});
