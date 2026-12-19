/**
 * @file label-measure.ts
 * @brief Batched label measuring. maxGraph measures every label right after drawing it
 *        (`TextShape.updateBoundingBox`: `offsetWidth` / `offsetHeight` of an HTML label, `getBBox` of an SVG one).
 *        A read after a DOM write forces a layout, so a view revalidation (zoom, scroll, undo, a big edit) laid the
 *        page out once per label: about 4 s for 1500 labels. While `view.validate` runs, labels keep their text
 *        bounds for the moment and are measured together just before the first bounding box is needed (graph bounds
 *        at the end of validate), after all writes: one layout for all labels.
 *        The same for the background / border box of an SVG label (`SvgCanvas2D.addTextBackground` measures the text
 *        with `getBBox` while drawing): its rectangle is added hidden and sized in the same pass, before the labels are
 *        measured (they include it, as before).
 */
import { SvgCanvas2D } from '@maxgraph/core';
import { createInstallScope, installOnce } from '../../core/install-once';
import type { Graph, GraphView, TextShape } from '@maxgraph/core';

/** Labels drawn in the running validation, waiting to be measured (null: measure at once). */
let pending: TextShape[] | null = null;

interface PendingBackground {
  /** The label's `<g>` (its text, without the hidden rectangle). */
  node: SVGGraphicsElement;
  rect: SVGRectElement;
  /** Draws the background the normal way (the text has no box: maxGraph measures it with a hidden div). */
  redo(): void;
}

/** Label backgrounds drawn in the running validation, waiting to be sized. */
let backgrounds: PendingBackground[] | null = null;

/** Called by the label shape: true when its measuring was put off (its bounding box is its text bounds for now). */
export function deferLabelMeasure(shape: TextShape): boolean {
  if (!pending) return false;
  shape.boundingBox = shape.bounds.clone();
  pending.push(shape);
  return true;
}

/** Sizes the backgrounds, then measures the labels put off so far (reads together: one layout each pass). */
function flushLabelMeasures(): void {
  const shapes = pending;
  const bgs = backgrounds;
  if ((!shapes || shapes.length === 0) && (!bgs || bgs.length === 0)) return;
  pending = null;
  backgrounds = null;
  try {
    if (bgs) {
      // hidden rectangles do not count in getBBox: the text alone, as maxGraph measures it before adding the box
      const boxes = bgs.map(({ node }) => node.getBBox());
      bgs.forEach(({ rect, redo }, i) => {
        const b = boxes[i];
        if (b.width === 0 && b.height === 0) {
          rect.remove();
          redo();
          return;
        }
        // SvgCanvas2D.addTextBackground: bbox (x, y + 1, w, h), rect (floor(x - 1), floor(y - 1), ceil(w + 2), ceil(h))
        rect.setAttribute('x', String(Math.floor(b.x - 1)));
        rect.setAttribute('y', String(Math.floor(b.y)));
        rect.setAttribute('width', String(Math.ceil(b.width + 2)));
        rect.setAttribute('height', String(Math.ceil(b.height)));
        rect.style.removeProperty('display');
      });
    }
    if (shapes) for (const shape of shapes) if (shape.node) shape.updateBoundingBox();
  } finally {
    pending = shapes;
    backgrounds = bgs;
    if (shapes) shapes.length = 0;
    if (bgs) bgs.length = 0;
  }
}

type AddTextBackground = (this: SvgCanvas2D, node: SVGElement, str: string, x: number, y: number, w: number, h: number, align: string, valign: string, overflow: string) => void;
const PAGE = createInstallScope();

/** SvgCanvas2D.addTextBackground with the text's box measured later (only while a validation runs). */
function patchTextBackground(): void {
  if (!installOnce(PAGE, 'label-measure.text-background')) return;
  const proto = SvgCanvas2D.prototype as unknown as { addTextBackground: AddTextBackground };
  const base = proto.addTextBackground;
  proto.addTextBackground = function (this: SvgCanvas2D, node, str, x, y, w, h, align, valign, overflow): void {
    const s = this.state;
    const node2 = node as SVGGraphicsElement;
    if (
      !backgrounds ||
      (s.fontBackgroundColor == null && s.fontBorderColor == null) ||
      overflow === 'fill' ||
      overflow === 'width' ||
      typeof node2.getBBox !== 'function' ||
      this.root?.ownerDocument !== document
    ) {
      base.call(this, node, str, x, y, w, h, align, valign, overflow);
      return;
    }
    const before = node.firstChild;
    // a provisional box: maxGraph adds the rectangle, sized in flushLabelMeasures
    const own = node2 as SVGGraphicsElement & { getBBox: () => DOMRect };
    own.getBBox = () => ({ x: 0, y: 0, width: 1, height: 1 }) as DOMRect;
    try {
      base.call(this, node, str, x, y, w, h, align, valign, overflow);
    } finally {
      delete (own as Partial<typeof own>).getBBox;
    }
    const first = node.firstChild;
    if (first === before || first?.nodeName !== 'rect') return;
    const rect = first as SVGRectElement;
    rect.style.display = 'none';
    backgrounds.push({ node: node2, rect, redo: () => base.call(this, node, str, x, y, w, h, align, valign, overflow) });
  };
}

/** Batches label measuring in `graph.view.validate` (idempotent). */
export function installBatchedLabelMeasure(graph: Graph): void {
  const view = graph.view;
  if (!installOnce(view, 'label-measure')) return;
  patchTextBackground();

  const baseValidate = view.validate.bind(view);
  view.validate = (cell?: Parameters<GraphView['validate']>[0]): void => {
    const outer = pending;
    const outerBackgrounds = backgrounds;
    pending = [];
    backgrounds = [];
    try {
      baseValidate(cell);
      flushLabelMeasures();
    } finally {
      pending = outer;
      backgrounds = outerBackgrounds;
    }
  };

  // validate's graph bounds include the labels: measure them first
  const baseGetBoundingBox = view.getBoundingBox.bind(view);
  view.getBoundingBox = (...args: Parameters<GraphView['getBoundingBox']>): ReturnType<GraphView['getBoundingBox']> => {
    flushLabelMeasures();
    return baseGetBoundingBox(...args);
  };
}
