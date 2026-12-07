/**
 * @file pdf-table.ts
 * @brief Data tables on a PdfFlow (pdf-layout.ts): header row repeated on every page, wrapped cell
 *        text, column widths from the content (or given weights), a font that shrinks for wide
 *        tables (conflict matrices), rows taller than a page split over pages. Used by the test
 *        specification PDF and the design report.
 */
import type { PdfFlow, TextStyle } from './pdf-layout';

export type PdfCell = string | number;

export interface PdfTableOptions {
  /** Font size (pt; default 8.5, shrunk down to `minSize` when the columns do not fit). */
  size?: number;
  minSize?: number;
  /** Relative column widths (default: from the content). */
  weights?: number[];
  /** Fill colour per body row (e.g. pass/fail shading); null = none. */
  rowFill?(row: PdfCell[], index: number): string | null;
  /** Columns drawn centred (matrix cells). */
  center?: (col: number) => boolean;
  /** Bold first column (row headers of a matrix). */
  boldFirstColumn?: boolean;
}

const PAD = 2.5;
const HEADER_FILL = '#eceff1';
const BORDER = '#b0b7bd';

function text(value: PdfCell): string {
  return typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : value;
}

/** Natural (one-line) widths of the columns at `size`, capped at `cap`. */
function naturalWidths(flow: PdfFlow, columns: string[], rows: PdfCell[][], size: number, cap: number): number[] {
  const out = columns.map((c) => Math.min(cap, longestWord(flow, c, { size, bold: true }) + 2 * PAD + 1, flow.measure(flow.clean(c), { size, bold: true }) + 2 * PAD + 1));
  for (const row of rows.slice(0, 400)) {
    row.forEach((cell, i) => {
      if (i >= out.length) return;
      const lines = text(cell).split('\n');
      const w = Math.max(...lines.map((l) => flow.measure(flow.clean(l), { size }))) + 2 * PAD + 1;
      out[i] = Math.max(out[i], Math.min(w, cap));
    });
  }
  return out;
}

function longestWord(flow: PdfFlow, value: string, style: TextStyle): number {
  return Math.max(0, ...flow.clean(value).split(/\s+/).map((w) => flow.measure(w, style)));
}

/** Column widths (pt) that fill `available`, and the font size used. */
export function tableLayout(flow: PdfFlow, columns: string[], rows: PdfCell[][], options: PdfTableOptions = {}): { widths: number[]; size: number } {
  const available = flow.width;
  const minSize = options.minSize ?? 5;
  let size = options.size ?? 8.5;
  if (options.weights && options.weights.length === columns.length) {
    const total = options.weights.reduce((a, b) => a + b, 0) || 1;
    return { widths: options.weights.map((w) => (w / total) * available), size };
  }
  // shrink the font until the longest words of every column fit
  for (;;) {
    const minimum = columns.map((c, i) =>
      Math.max(longestWord(flow, c, { size, bold: true }), ...rows.slice(0, 400).map((r) => longestWord(flow, text(r[i] ?? ''), { size }))) + 2 * PAD + 1
    );
    if (minimum.reduce((a, b) => a + b, 0) <= available || size <= minSize) break;
    size = Math.max(minSize, size - 0.5);
  }
  const natural = naturalWidths(flow, columns, rows, size, available * 0.45);
  const total = natural.reduce((a, b) => a + b, 0);
  if (total <= available) {
    // spread the rest over the text-heavy columns
    const extra = available - total;
    const heavy = natural.map((w) => (w > 60 ? w : 0));
    const heavyTotal = heavy.reduce((a, b) => a + b, 0);
    return { widths: natural.map((w, i) => w + (heavyTotal > 0 ? (extra * heavy[i]) / heavyTotal : extra / natural.length)), size };
  }
  const scale = available / total;
  return { widths: natural.map((w) => w * scale), size };
}

/** Draws the table at the flow's cursor (page breaks repeat the header row). */
export function drawPdfTable(flow: PdfFlow, columns: string[], rows: PdfCell[][], options: PdfTableOptions = {}): void {
  if (columns.length === 0) return;
  const { widths, size } = tableLayout(flow, columns, rows, options);
  const lineHeight = size * 1.28;
  const doc = flow.doc;
  const layRow = (cells: PdfCell[], header: boolean): Array<ReturnType<PdfFlow['wrap']>> =>
    widths.map((w, i) => flow.wrap([{ text: text(cells[i] ?? ''), style: { size, bold: header || (options.boldFirstColumn === true && i === 0), color: '#1d1d1d' } }], Math.max(8, w - 2 * PAD)));
  const header = layRow(columns, true);
  const headerHeight = Math.max(...header.map((l) => l.length)) * lineHeight + 2 * PAD;

  const drawCells = (laid: Array<ReturnType<PdfFlow['wrap']>>, from: number, count: number, top: number, height: number, fill: string | null): void => {
    let x = flow.left;
    widths.forEach((w, i) => {
      if (fill) {
        doc.setFillColor(fill);
        doc.rect(x, top, w, height, 'F');
      }
      doc.setDrawColor(BORDER);
      doc.setLineWidth(0.4);
      doc.rect(x, top, w, height, 'S');
      laid[i].slice(from, from + count).forEach((segs, k) => {
        const lineW = segs.reduce((s, g) => s + g.width, 0);
        const dx = options.center?.(i) ? Math.max(0, (w - 2 * PAD - lineW) / 2) : 0;
        flow.drawLine(segs, x + PAD + dx, top + PAD + k * lineHeight, size, lineHeight);
      });
      x += w;
    });
  };
  const drawHeader = (): void => {
    flow.ensure(headerHeight + lineHeight + 2 * PAD);
    drawCells(header, 0, Infinity, flow.y, headerHeight, HEADER_FILL);
    flow.y += headerHeight;
  };
  drawHeader();
  rows.forEach((row, r) => {
    const laid = layRow(row, false);
    const lines = Math.max(1, ...laid.map((l) => l.length));
    const fill = options.rowFill?.(row, r) ?? null;
    let from = 0;
    while (from < lines) {
      const fit = Math.floor((flow.limit - flow.y - 2 * PAD) / lineHeight);
      if (fit < Math.min(lines - from, 1) || (fit < lines - from && fit < 3 && flow.y > flow.top + headerHeight + 1)) {
        flow.newPage();
        drawHeader();
        continue;
      }
      const count = Math.min(lines - from, Math.max(1, fit));
      const height = count * lineHeight + 2 * PAD;
      drawCells(laid, from, count, flow.y, height, fill);
      flow.y += height;
      from += count;
      if (from < lines) {
        flow.newPage();
        drawHeader();
      }
    }
  });
}
