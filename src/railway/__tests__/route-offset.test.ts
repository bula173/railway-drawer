/** Routes drawn beside their tracks (route-store.ts offsetLine / routeGeometry) and the ID shown after an in-place rename (object-data.ts showIdIfUnlabelled). */
import { describe, expect, it } from 'vitest';
import { Cell, Geometry, GraphDataModel } from '@maxgraph/core';
import { ROUTE_OFFSET, offsetLine, routeGeometry } from '../route-store';
import { buildDataValue, labelShowsId, showIdIfUnlabelled } from '../object-data';

const near = (pts: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> => pts.map((p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 }));

describe('offsetLine', () => {
  it.each([
    ['left to right: below', [{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 0, y: 10 }, { x: 100, y: 10 }]],
    ['right to left: above', [{ x: 100, y: 0 }, { x: 0, y: 0 }], [{ x: 100, y: -10 }, { x: 0, y: -10 }]],
    ['downwards: on its left of the screen', [{ x: 0, y: 0 }, { x: 0, y: 100 }], [{ x: -10, y: 0 }, { x: -10, y: 100 }]],
  ])('%s', (_name, line, expected) => {
    expect(near(offsetLine(line, 10))).toEqual(expected);
  });

  it('joins a corner where the moved segments meet', () => {
    // right, then down: the corner moves down-left by the mitre
    expect(near(offsetLine([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 10))).toEqual([
      { x: 0, y: 10 },
      { x: 90, y: 10 },
      { x: 90, y: 100 },
    ]);
  });

  it('a route edge lies ROUTE_OFFSET below a left-to-right track, its label below it', () => {
    const geo = routeGeometry([{ x: 10, y: 50 }, { x: 60, y: 50 }, { x: 210, y: 50 }]);
    expect(geo.sourcePoint?.y).toBe(50 + ROUTE_OFFSET);
    expect(geo.targetPoint?.y).toBe(50 + ROUTE_OFFSET);
    expect(geo.points).toEqual([]);
    expect(geo.offset?.y).toBeGreaterThan(0);
    expect(routeGeometry([{ x: 210, y: 50 }, { x: 10, y: 50 }]).offset?.y).toBeLessThan(0);
  });
});

describe('showIdIfUnlabelled', () => {
  const object = (label: string, w = 12, h = 12): { model: GraphDataModel; cell: Cell } => {
    const model = new GraphDataModel();
    const cell = new Cell(buildDataValue(label, { kind: 'balise', values: { id: 'BG2' } }), new Geometry(0, 0, w, h), { baseStyleNames: ['triangle'] });
    cell.setVertex(true);
    model.add(model.getRoot()!.getChildAt(0), cell);
    return { model, cell };
  };

  it('an unlabelled small symbol shows its ID below itself', () => {
    const { model, cell } = object('');
    showIdIfUnlabelled(model, cell);
    expect(labelShowsId(cell)).toBe(true);
    expect(cell.getStyle()).toMatchObject({ baseStyleNames: ['triangle'], verticalLabelPosition: 'bottom', verticalAlign: 'top' });
  });

  it('a label of its own and a big shape keep their label / style', () => {
    const labelled = object('Balise A');
    showIdIfUnlabelled(labelled.model, labelled.cell);
    expect(labelShowsId(labelled.cell)).toBe(false);
    const big = object('', 80, 40);
    showIdIfUnlabelled(big.model, big.cell);
    expect(labelShowsId(big.cell)).toBe(true);
    expect(big.cell.getStyle().verticalLabelPosition).toBeUndefined();
  });
});
