/**
 * @file test-spec-pdf.ts
 * @brief Test specification as PDF, on the scenario PDF infrastructure (jsPDF + svg2pdf.js lazy,
 *        PdfFlow text layout, DejaVu fonts for Polish letters, pdf-table.ts tables). The section
 *        renderer `renderTestSpecSection` is shared with the design report.
 */
import { needsUnicodeFont, PdfFlow } from './pdf-layout';
import type { PdfFontFiles } from './pdf-fonts';
import { drawPdfTable } from './pdf-table';
import { drawUml, rasterizeSvgMarkup, registerFonts, STANDARD_FONTS } from './scenario-pdf';
import type { JsPdfConstructor, PdfImage, Svg2Pdf } from './scenario-pdf';
import { renderStepUml } from './step-uml';
import type { UmlRenderResult } from './step-uml';
import { RESULT_COLUMN, thenText, whenText } from './test-spec-export';
import type { TestCase, TestSpec } from './test-spec';

export interface TestSpecPdfDeps {
  loadJsPdf?(): Promise<JsPdfConstructor>;
  /** Unicode fonts (default: pdf-fonts.ts); null = standard fonts only. */
  loadFonts?(): Promise<PdfFontFiles | null>;
  loadSvg2Pdf?: (() => Promise<Svg2Pdf>) | null;
  renderUml?(source: string): Promise<UmlRenderResult>;
  rasterizeSvg?(svg: string): Promise<PdfImage>;
}

export interface TestSpecSectionContext {
  svg2pdf: Svg2Pdf | null;
  rasterize: (svg: string) => Promise<PdfImage>;
  /** Rendered UML per test case id / step number (`${caseId}#${no}`), when the spec includes UML. */
  uml: Map<string, UmlRenderResult>;
  /** Every test case starts a page (the first one too unless `firstOnCurrentPage`). */
  caseOnNewPage?: boolean;
  firstOnCurrentPage?: boolean;
}

const STEP_COLUMNS = ['#', 'Given', 'When', 'Then', 'Expected result', 'Req.', RESULT_COLUMN, 'Comment'];
const STEP_WEIGHTS = [3, 16, 19, 17, 14, 7, 7, 10];

/** All text of the spec (font choice). */
export function testSpecText(spec: TestSpec): string {
  return [
    spec.title,
    ...spec.cases.flatMap((c) => [c.id, c.title, c.objective, ...c.preconditions, ...c.requirements, ...c.steps.flatMap((s) => [s.name, s.given, s.when, ...s.changes, ...s.then, s.expected, ...s.requirements])]),
  ].join('\n');
}

/** Renders the UML diagrams of the spec's steps (only when it includes UML). */
export async function renderTestSpecUml(spec: TestSpec, renderUml: (source: string) => Promise<UmlRenderResult> = (s) => renderStepUml(s)): Promise<Map<string, UmlRenderResult>> {
  const out = new Map<string, UmlRenderResult>();
  if (!spec.includeUml) return out;
  for (const c of spec.cases) {
    for (const s of c.steps) if (s.uml.trim()) out.set(`${c.id}#${s.no}`, await renderUml(s.uml));
  }
  return out;
}

function label(flow: PdfFlow, name: string, value: string): void {
  flow.paragraph(
    [
      { text: `${name}: `, style: { size: 9.5, bold: true, color: '#444444' } },
      { text: value, style: { size: 9.5, color: '#222222' } },
    ],
    { size: 9.5 }
  );
}

async function renderCase(flow: PdfFlow, c: TestCase, ctx: TestSpecSectionContext): Promise<void> {
  flow.paragraph([{ text: `${c.id} ${c.title}`, style: { size: 14, bold: true, color: '#1b1b1b' } }], { size: 14 });
  flow.space(2);
  flow.doc.setDrawColor('#f9a825');
  flow.doc.setLineWidth(1);
  flow.doc.line(flow.left, flow.y, flow.right, flow.y);
  flow.space(6);
  label(flow, 'Objective', c.objective);
  if (c.requirements.length) label(flow, 'Requirements', c.requirements.join(', '));
  flow.space(3);
  flow.paragraph([{ text: 'Preconditions', style: { size: 9.5, bold: true, color: '#444444' } }], { size: 9.5 });
  for (const p of c.preconditions) {
    flow.paragraph([{ text: p, style: { size: 9, color: '#222222' } }], { size: 9, indent: 12, marker: { text: '•', style: { size: 9, color: '#555555' } } });
  }
  flow.space(6);
  drawPdfTable(
    flow,
    STEP_COLUMNS,
    c.steps.map((s) => [String(s.no), s.given, whenText(s), thenText(s), s.expected, s.requirements.join(', '), '', '']),
    { size: 8, weights: STEP_WEIGHTS }
  );
  flow.space(8);
  for (const s of c.steps) {
    const uml = ctx.uml.get(`${c.id}#${s.no}`);
    if (!uml || uml.status === 'empty') continue;
    flow.ensure(60);
    flow.paragraph([{ text: `Step ${s.no} — UML`, style: { size: 9.5, bold: true, color: '#444444' } }], { size: 9.5 });
    flow.space(3);
    if (uml.status === 'ok') await drawUml(flow, uml.svg, ctx.svg2pdf, ctx.rasterize);
    else flow.paragraph([{ text: uml.message, style: { size: 9, italic: true, color: '#b71c1c' } }], { size: 9 });
    flow.space(8);
  }
}

/**
 * The test cases of `spec` on `flow`; resolves the page number where each case starts.
 */
export async function renderTestSpecSection(flow: PdfFlow, spec: TestSpec, ctx: TestSpecSectionContext): Promise<Array<{ id: string; title: string; page: number }>> {
  const pages: Array<{ id: string; title: string; page: number }> = [];
  for (const [i, c] of spec.cases.entries()) {
    if (ctx.caseOnNewPage && (i > 0 || !ctx.firstOnCurrentPage)) flow.newPage();
    else flow.ensure(160);
    pages.push({ id: c.id, title: c.title, page: flow.doc.getNumberOfPages() });
    await renderCase(flow, c, ctx);
  }
  if (spec.cases.length === 0) {
    flow.paragraph([{ text: 'No scenario with steps: no test case.', style: { size: 10, italic: true, color: '#666666' } }], { size: 10 });
  }
  return pages;
}

const MARGIN = 36;
const FOOTER = 30;

/** Standalone PDF (A4 landscape): title + summary table on page 1, then one page (or more) per test case. */
export async function buildTestSpecPdf(spec: TestSpec, deps: TestSpecPdfDeps = {}): Promise<ArrayBuffer> {
  const uml = await renderTestSpecUml(spec, deps.renderUml);
  const JsPdf = await (deps.loadJsPdf ?? (async () => (await import('jspdf')).jsPDF as unknown as JsPdfConstructor))();
  const doc = new JsPdf({ orientation: 'landscape', unit: 'pt', format: 'a4', compress: true, putOnlyUsedFonts: true });
  let fonts = STANDARD_FONTS;
  if (needsUnicodeFont(testSpecText(spec))) {
    const files = await (deps.loadFonts ?? (async () => (await import('./pdf-fonts')).loadPdfFonts()))().catch(() => null);
    if (files) fonts = registerFonts(doc, files);
  }
  let svg2pdf: Svg2Pdf | null = null;
  if ([...uml.values()].some((u) => u.status === 'ok')) {
    const loader = deps.loadSvg2Pdf === undefined ? async () => (await import('svg2pdf.js')).svg2pdf as unknown as Svg2Pdf : deps.loadSvg2Pdf;
    svg2pdf = loader ? await loader().catch(() => null) : null;
  }
  doc.setProperties({ title: spec.title, subject: 'Test specification', creator: 'Railway Drawer', keywords: 'test specification, scenario, railway' });
  const flow = new PdfFlow(doc, fonts, { margin: MARGIN, bottom: FOOTER });
  flow.paragraph([{ text: spec.title, style: { size: 20, bold: true, color: '#1b1b1b' } }], { size: 20 });
  flow.space(4);
  label(flow, 'Date', spec.date);
  label(flow, 'Test cases', String(spec.cases.length));
  flow.space(10);
  drawPdfTable(
    flow,
    ['Test ID', 'Title', 'Steps', 'Requirements', RESULT_COLUMN],
    spec.cases.map((c) => [c.id, c.title, c.steps.length, c.requirements.join(', '), '']),
    { size: 9, weights: [12, 40, 6, 26, 14] }
  );
  await renderTestSpecSection(flow, spec, {
    svg2pdf,
    rasterize: deps.rasterizeSvg ?? ((svg) => rasterizeSvgMarkup(svg, 2)),
    uml,
    caseOnNewPage: true,
  });
  const total = doc.getNumberOfPages();
  const footer = flow.clean(spec.title);
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    const y = flow.pageHeight - FOOTER + 10;
    doc.setDrawColor('#dddddd');
    doc.setLineWidth(0.5);
    doc.line(flow.left, y, flow.right, y);
    const style = { size: 8, color: '#777777' };
    const pageLabel = `Page ${p} of ${total}`;
    const pw = flow.measure(pageLabel, style);
    flow.drawLine([{ text: footer, style, width: 0 }], flow.left, y + 3, 8, 12);
    flow.drawLine([{ text: pageLabel, style, width: pw }], flow.right - pw, y + 3, 8, 12);
  }
  return doc.output('arraybuffer');
}
