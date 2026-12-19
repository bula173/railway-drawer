/**
 * Batched label measuring (engine/label-measure.ts): labels drawn while view.validate runs are measured together
 * after the drawing, before the graph bounds; outside a validation they measure at once.
 */
import { describe, expect, it } from 'vitest';
import type { Graph, TextShape } from '@maxgraph/core';
import { deferLabelMeasure, installBatchedLabelMeasure } from '../label-measure';

/** A label that logs its (real) measurements, like DrawioTextShape. */
function label(log: string[], name: string): TextShape {
  const shape = {
    node: {},
    bounds: { clone: () => ({ name }) },
    boundingBox: null as unknown,
    updateBoundingBox(): void {
      if (!deferLabelMeasure(shape as unknown as TextShape)) log.push(`measure ${name}`);
    },
  };
  return shape as unknown as TextShape;
}

/** A view whose validate draws, then asks for the graph bounds (as GraphView.validate does). */
function fakeGraph(log: string[], draw: () => void): Graph {
  const view = {
    validate(): void {
      draw();
      log.push('drawn');
      view.getBoundingBox();
    },
    getBoundingBox(): null {
      log.push('bounds');
      return null;
    },
  };
  return { view } as unknown as Graph;
}

describe('batched label measuring', () => {
  it('puts off measuring while validate draws, then measures all before the graph bounds', () => {
    const log: string[] = [];
    const a = label(log, 'a');
    const b = label(log, 'b');
    const graph = fakeGraph(log, () => {
      a.updateBoundingBox();
      b.updateBoundingBox();
      // provisional box: the text bounds
      expect(a.boundingBox).toEqual({ name: 'a' });
    });
    installBatchedLabelMeasure(graph);
    installBatchedLabelMeasure(graph);
    graph.view.validate();
    expect(log).toEqual(['drawn', 'measure a', 'measure b', 'bounds']);
  });

  it('measures at once outside a validation', () => {
    const log: string[] = [];
    label(log, 'a').updateBoundingBox();
    expect(log).toEqual(['measure a']);
  });

  it('a validation inside another (another graph) measures its own labels', () => {
    const log: string[] = [];
    const inner = label(log, 'inner');
    const outer = label(log, 'outer');
    const innerGraph = fakeGraph(log, () => inner.updateBoundingBox());
    installBatchedLabelMeasure(innerGraph);
    const outerGraph = fakeGraph(log, () => {
      outer.updateBoundingBox();
      innerGraph.view.validate();
    });
    installBatchedLabelMeasure(outerGraph);
    outerGraph.view.validate();
    expect(log).toEqual(['drawn', 'measure inner', 'bounds', 'drawn', 'measure outer', 'bounds']);
  });
});
