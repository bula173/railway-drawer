/**
 * Panning like draw.io (src/ui/pan.ts): a plain left press on the background is left to the rubber
 * band (never a panning trigger); a right press is a panning trigger anywhere, also on a shape,
 * consumed before any other handler (no selection); Ctrl/Cmd(+Shift)+arrow resizing (edit.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Graph, InternalEvent, InternalMouseEvent, PanningHandler, RubberBandHandler } from '@maxgraph/core';
import { installPanning } from '../../ui/pan';
import { resizeSelectionBy } from '../../ui/commands/edit';

let container: HTMLDivElement;
let graph: Graph;
let band: RubberBandHandler;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  graph = new Graph(container);
  band = new RubberBandHandler(graph);
  installPanning(graph);
});

afterEach(() => {
  graph.destroy();
  container.remove();
});

const press = (button: number, x: number, y: number, init: MouseEventInit = {}): InternalMouseEvent => {
  const evt = new MouseEvent('mousedown', { button, clientX: x, clientY: y, ...init });
  Object.defineProperty(evt, 'target', { value: container });
  const cell = graph.getCellAt(x, y);
  const me = new InternalMouseEvent(evt, cell ? graph.getView().getState(cell) : null);
  graph.fireMouseEvent(InternalEvent.MOUSE_DOWN, me);
  return me;
};
const panning = (): PanningHandler => graph.getPlugin('PanningHandler') as PanningHandler;
const rubberBand = (): RubberBandHandler => band;

describe('draw.io panning rules', () => {
  it('a plain left press on the background starts the rubber band, not panning', () => {
    graph.insertVertex({ parent: graph.getDefaultParent(), value: 'A', position: [10, 10], size: [80, 40] });
    press(0, 300, 300);
    expect(panning().panningTrigger).toBe(false);
    expect(rubberBand().first).not.toBeNull();
  });

  it('a right press is a panning trigger, also on a shape, and selects nothing', () => {
    const a = graph.insertVertex({ parent: graph.getDefaultParent(), value: 'A', position: [10, 10], size: [80, 40] });
    expect(graph.getCellAt(50, 30)).toBe(a);
    const me = press(2, 50, 30);
    expect(me.isConsumed()).toBe(true);
    expect(panning().panningTrigger).toBe(true);
    // not active before the pointer moved beyond the click tolerance
    expect(panning().active).toBe(false);
    expect(graph.getSelectionCount()).toBe(0);
    expect(rubberBand().first).toBeNull();
  });

  it('the middle button force-pans from the press on', () => {
    press(1, 300, 300);
    expect(panning().active).toBe(true);
  });
});

describe('Ctrl/Cmd+arrow resize', () => {
  it('grows / shrinks the selected vertices (at least 1 px), one undoable edit', () => {
    const a = graph.insertVertex({ parent: graph.getDefaultParent(), value: 'A', position: [10, 10], size: [80, 40] });
    graph.setSelectionCell(a);
    expect(resizeSelectionBy(graph, 1, 0)).toBe(true);
    expect([a.getGeometry()!.width, a.getGeometry()!.height]).toEqual([81, 40]);
    resizeSelectionBy(graph, 0, -100);
    expect(a.getGeometry()!.height).toBe(1);
    graph.clearSelection();
    expect(resizeSelectionBy(graph, 1, 0)).toBe(false);
  });
});
