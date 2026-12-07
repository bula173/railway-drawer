/**
 * @file review-export.ts
 * @brief The review record (comments and status history per object) as CSV, .xlsx and PDF (A4
 *        landscape, on the scenario PDF infrastructure: jsPDF lazy, DejaVu fonts for Polish
 *        letters, pdf-table.ts).
 */
import { fileBaseName, tableToCsv } from '../../railway/report';
import { buildXlsx } from '../../railway/xlsx';
import { needsUnicodeFont, PdfFlow } from '../../scenarios/pdf-layout';
import { drawPdfTable } from '../../scenarios/pdf-table';
import { registerFonts, STANDARD_FONTS } from '../../scenarios/scenario-pdf';
import type { JsPdfConstructor } from '../../scenarios/scenario-pdf';
import type { PdfFontFiles } from '../../scenarios/pdf-fonts';
import { REVIEW_STATUS_LABELS, REVIEW_STATUSES } from '../../review/review-model';
import { RECORD_COLUMNS, formatReviewTime, reviewCounts, reviewRecordTable, type ReviewItem } from '../../review/review-items';

export type ReviewExportFormat = 'csv' | 'xlsx' | 'pdf';

export interface ReviewExportMeta {
  /** Diagram name. */
  title: string;
  /** ISO time of the export. */
  at: string;
}

export function reviewRecordCsv(items: readonly ReviewItem[]): string {
  return tableToCsv(reviewRecordTable(items));
}

function summaryRows(items: readonly ReviewItem[], meta: ReviewExportMeta): Array<[string, string | number]> {
  const counts = reviewCounts(items);
  return [
    ['Diagram', meta.title],
    ['Exported', formatReviewTime(meta.at)],
    ['Open threads', counts.open],
    ['Resolved threads', counts.resolved],
    ...REVIEW_STATUSES.map((s): [string, number] => [REVIEW_STATUS_LABELS[s], counts.statuses[s]]),
  ];
}

/** Workbook: "Review record" + "Summary". */
export function reviewRecordXlsx(items: readonly ReviewItem[], meta: ReviewExportMeta): Uint8Array {
  return buildXlsx([reviewRecordTable(items), { title: 'Summary', columns: ['Item', 'Value'], rows: summaryRows(items, meta) }]);
}

export interface ReviewPdfDeps {
  loadJsPdf?(): Promise<JsPdfConstructor>;
  loadFonts?(): Promise<PdfFontFiles | null>;
}

const WEIGHTS = [4, 10, 12, 8, 7, 9, 9, 13, 11, 30];

export async function reviewRecordPdf(items: readonly ReviewItem[], meta: ReviewExportMeta, deps: ReviewPdfDeps = {}): Promise<ArrayBuffer> {
  const table = reviewRecordTable(items);
  const JsPdf = await (deps.loadJsPdf ?? (async () => (await import('jspdf')).jsPDF as unknown as JsPdfConstructor))();
  const doc = new JsPdf({ orientation: 'landscape', unit: 'pt', format: 'a4', compress: true, putOnlyUsedFonts: true });
  let fonts = STANDARD_FONTS;
  const allText = [meta.title, ...table.rows.flat().map(String)].join('\n');
  if (needsUnicodeFont(allText)) {
    const files = await (deps.loadFonts ?? (async () => (await import('../../scenarios/pdf-fonts')).loadPdfFonts()))().catch(() => null);
    if (files) fonts = registerFonts(doc, files);
  }
  const title = `Review record — ${meta.title}`;
  doc.setProperties({ title, subject: 'Review record', creator: 'Railway Drawer', keywords: 'review, comments, approval' });
  const flow = new PdfFlow(doc, fonts, { margin: 36, bottom: 30 });
  flow.paragraph([{ text: title, style: { size: 18, bold: true, color: '#1b1b1b' } }], { size: 18 });
  flow.space(4);
  for (const [k, v] of summaryRows(items, meta).slice(1)) {
    flow.paragraph([{ text: `${k}: `, style: { size: 9.5, bold: true, color: '#444444' } }, { text: String(v), style: { size: 9.5, color: '#222222' } }], { size: 9.5 });
  }
  flow.space(10);
  if (table.rows.length) drawPdfTable(flow, RECORD_COLUMNS, table.rows, { size: 8, weights: WEIGHTS });
  else flow.paragraph([{ text: 'No comments or review statuses.', style: { size: 10, italic: true, color: '#555555' } }], { size: 10 });
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    const y = flow.pageHeight - 20;
    const style = { size: 8, color: '#666666' };
    const label = `Page ${p} of ${total}`;
    const w = flow.measure(label, style);
    flow.drawLine([{ text: flow.clean(title), style, width: 0 }], flow.left, y, 8, 12);
    flow.drawLine([{ text: label, style, width: w }], flow.right - w, y, 8, 12);
  }
  return doc.output('arraybuffer');
}

/** The file of `format` (name without folder). */
export async function reviewRecordFile(format: ReviewExportFormat, items: readonly ReviewItem[], meta: ReviewExportMeta, deps: ReviewPdfDeps = {}): Promise<{ blob: Blob; fileName: string }> {
  const base = `${fileBaseName(meta.title || 'diagram')}-review`;
  if (format === 'csv') return { blob: new Blob([reviewRecordCsv(items)], { type: 'text/csv;charset=utf-8' }), fileName: `${base}.csv` };
  if (format === 'xlsx') {
    const bytes = reviewRecordXlsx(items, meta);
    return { blob: new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName: `${base}.xlsx` };
  }
  return { blob: new Blob([await reviewRecordPdf(items, meta, deps)], { type: 'application/pdf' }), fileName: `${base}.pdf` };
}
