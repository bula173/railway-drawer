/**
 * @file report-pdf.ts
 * @brief File > Export > Design Report (PDF): one PDF of the chosen sections in the chosen order,
 *        built on the scenario PDF infrastructure (jsPDF + svg2pdf.js lazy, PdfFlow, pdf-table.ts,
 *        DejaVu fonts so Polish letters print and extract) and the print sheets renderer.
 *
 * Pages: cover (A4 portrait, no header), contents (reserved pages, filled once the page numbers
 * are known, with links), then each section from a new page: drawing sheets in their own paper
 * size (sheet-export.ts `drawSheetPage`), wide tables (interlocking, routes, balises) on A4
 * landscape, the rest A4 portrait. Every page but the cover gets a header (project, report,
 * drawing number) and a footer (date, revision, "page x of y"); sheet pages only a small page
 * number inside the margin (their title block is the header). Progress per unit of work; an
 * AbortSignal cancels between units.
 */
import type { SheetPlan } from '../../print/sheet-plan';
import { LABELS, type TitleField } from '../../print/title-block';
import type { Table } from '../../railway/report';
import { PdfFlow } from '../../scenarios/pdf-layout';
import type { PdfFontFiles } from '../../scenarios/pdf-fonts';
import { drawPdfTable, type PdfCell } from '../../scenarios/pdf-table';
import { drawUml, formatDate, prepareScenarioParts, rasterizeSvgMarkup, registerFonts, renderScenarioSteps, STANDARD_FONTS } from '../../scenarios/scenario-pdf';
import type { JsPdfConstructor, PdfImage, Svg2Pdf } from '../../scenarios/scenario-pdf';
import type { UmlRenderResult } from '../../scenarios/step-uml';
import { renderTestSpecSection } from '../../scenarios/test-spec-pdf';
import type { SpeedAnalysis } from '../../railway/speed-profile/analysis';
import type { ReportData } from './report-data';
import { pageLabel, paginateToc, planReport, REPORT_TEXT, resolveTocPages, sectionDef, tocEntries, tocPageCount } from './report-plan';
import type { ReportSectionId, TocEntry } from './report-plan';

type Doc = InstanceType<JsPdfConstructor>;

export interface DesignReportDeps {
  loadJsPdf?(): Promise<JsPdfConstructor>;
  /** Unicode fonts (default: scenarios/pdf-fonts.ts); null = standard fonts (transliterated). */
  loadFonts?(): Promise<PdfFontFiles | null>;
  /** svg2pdf.js (default: dynamic import); null = sheets and UML as images. */
  loadSvg2Pdf?: (() => Promise<Svg2Pdf>) | null;
  /** `<mxGraphModel>` -> PNG (scenario step drawings). */
  renderDrawingPng(xml: string): Promise<PdfImage>;
  renderUml?(source: string): Promise<UmlRenderResult>;
  rasterizeSvg?(svg: string): Promise<PdfImage>;
  /** Draws a sheet on the current page (default: print/ui/sheet-export.ts drawSheetPage). */
  drawSheet?(pdf: Doc, plan: SheetPlan, svg2pdf: Svg2Pdf | null, fontFamily: string, size: { width: number; height: number }): Promise<unknown>;
  /** Speed profile chart as SVG markup (default: report-speed.ts). */
  speedChartSvg?(a: SpeedAnalysis): Promise<string> | string;
  now?: Date;
}

export interface DesignReportRun {
  /** Enabled sections in order. */
  sections: ReportSectionId[];
  signal?: AbortSignal;
  onProgress?(done: number, total: number, label: string): void;
}

export interface DesignReportResult {
  bytes: ArrayBuffer;
  pages: number;
  toc: Array<TocEntry & { page: number }>;
}

const MARGIN = 50;
const FOOTER = 36;
const TOC_LINE = 17;
const MM = 72 / 25.4;

export class ReportCancelled extends Error {
  constructor() {
    super('The design report was cancelled');
    this.name = 'AbortError';
  }
}

/** Progress units of a run (for the progress bar). */
export function progressTotal(data: ReportData, sections: ReportSectionId[]): number {
  let n = 2;
  for (const id of sections) {
    if (id === 'sheets') n += 1 + data.sheets.length;
    else if (id === 'scenarios') n += 1 + data.scenarios.reduce((sum, s) => sum + s.steps.length, 0);
    else if (id === 'speed') n += 1 + data.speed.profiles.length;
    else n += 1;
  }
  return n;
}

export async function buildDesignReportPdf(data: ReportData, run: DesignReportRun, deps: DesignReportDeps): Promise<DesignReportResult> {
  const lang = data.lang;
  const t = REPORT_TEXT[lang];
  const labels = LABELS[lang];
  const now = deps.now ?? new Date();
  const sections = run.sections;
  const total = progressTotal(data, sections);
  let done = 0;
  const step = async (label: string): Promise<void> => {
    if (run.signal?.aborted) throw new ReportCancelled();
    run.onProgress?.(done, total, label);
    done++;
    // let the dialog paint and the Cancel button work
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (run.signal?.aborted) throw new ReportCancelled();
  };

  await step('Loading the PDF modules');
  const JsPdf = await (deps.loadJsPdf ?? (async () => (await import('jspdf')).jsPDF as unknown as JsPdfConstructor))();
  const doc = new JsPdf({ orientation: 'portrait', unit: 'pt', format: 'a4', compress: true, putOnlyUsedFonts: true });
  const files = await (deps.loadFonts ?? (async () => (await import('../../scenarios/pdf-fonts')).loadPdfFonts()))().catch(() => null);
  const fonts = files ? registerFonts(doc, files) : STANDARD_FONTS;
  const fontFamily = files ? 'DejaVuSans' : 'helvetica';
  const wantsVectors =
    (sections.includes('sheets') && data.sheets.length > 0) ||
    (sections.includes('speed') && data.speed.profiles.some((p) => p.analysis)) || (sections.includes('scenarios') && data.scenarios.some((s) => s.steps.some((st) => st.uml.trim())));
  let svg2pdf: Svg2Pdf | null = null;
  if (wantsVectors) {
    const loader = deps.loadSvg2Pdf === undefined ? async () => (await import('svg2pdf.js')).svg2pdf as unknown as Svg2Pdf : deps.loadSvg2Pdf;
    svg2pdf = loader ? await loader().catch(() => null) : null;
  }
  const rasterize = deps.rasterizeSvg ?? ((svg: string) => rasterizeSvgMarkup(svg, 2));
  const drawSheet = deps.drawSheet ?? (async (pdf, plan, s2p, family, size) => (await import('../../print/ui/sheet-export')).drawSheetPage(pdf, plan, s2p, family, size));
  const tb = data.titleBlock;
  const reportTitle = tb.title || t.report;
  doc.setProperties({ title: `${tb.project || data.projectName} — ${reportTitle}`, subject: t.report, creator: 'Railway Drawer', keywords: 'design report, railway, ERTMS' });

  const portrait = new PdfFlow(doc, fonts, { margin: MARGIN, bottom: FOOTER, pageArgs: ['a4', 'portrait'] });
  // page 1 (made by jsPDF) stays unused until something is drawn on it (no cover)
  let fresh = true;
  /** A page in another format (sheets, landscape tables); replaces the unused first page. */
  const addPage = (format: unknown, orientation: 'portrait' | 'landscape'): void => {
    doc.addPage(format, orientation);
    if (fresh) (doc as unknown as { deletePage(n: number): unknown }).deletePage(1);
    fresh = false;
  };
  const landscape = (): PdfFlow => {
    addPage('a4', 'landscape');
    return new PdfFlow(doc, fonts, { margin: MARGIN, bottom: FOOTER, pageArgs: ['a4', 'landscape'] });
  };
  const newPortrait = (): PdfFlow => {
    if (fresh) portrait.y = portrait.top;
    else portrait.newPage();
    fresh = false;
    return portrait;
  };
  const pages = new Map<string, number>();
  const sheetPages = new Set<number>();
  const page = (): number => doc.getNumberOfPages();
  const para = (flow: PdfFlow, text: string, size = 10, extra: { bold?: boolean; italic?: boolean; color?: string } = {}): void => {
    flow.paragraph([{ text, style: { size, color: extra.color ?? '#222222', bold: extra.bold, italic: extra.italic } }], { size });
  };
  const heading = (flow: PdfFlow, number: string, title: string): void => {
    flow.paragraph([{ text: `${number}. ${title}`, style: { size: 17, bold: true, color: '#1b1b1b' } }], { size: 17 });
    flow.space(3);
    doc.setDrawColor('#f9a825');
    doc.setLineWidth(1.4);
    doc.line(flow.left, flow.y, flow.right, flow.y);
    flow.space(12);
  };
  const subheading = (flow: PdfFlow, text: string): void => {
    flow.ensure(70);
    flow.space(4);
    flow.paragraph([{ text, style: { size: 12.5, bold: true, color: '#1b1b1b' } }], { size: 12.5 });
    flow.space(5);
  };
  const table = (flow: PdfFlow, tbl: Table, options: Parameters<typeof drawPdfTable>[3] = {}): void => {
    if (tbl.columns.length === 0 || tbl.rows.length === 0) {
      para(flow, t.none, 10, { italic: true, color: '#666666' });
      flow.space(6);
      return;
    }
    drawPdfTable(flow, tbl.columns, tbl.rows as PdfCell[][], options);
    flow.space(10);
  };

  // ---- contents plan (the number of contents pages must be known before the sections) --------
  const planned = planReport(
    sections,
    {
      sheets: data.sheets.map((p) => `${t.sheet} ${p.values.sheetNumber || p.page.index + 1}: ${p.page.name}`),
      scenarios: data.scenarios.map((s) => s.name),
      testCases: data.testSpec.cases.map((c) => `${c.id} ${c.title}`),
      appendix: data.appendix.map((a) => a.title),
      speed: data.speed.profiles.map((p) => p.analysis?.profile.title || p.route),
    },
    lang
  );
  const entries = tocEntries(planned);
  const tocFirst = Math.floor((portrait.limit - portrait.top - 60) / TOC_LINE);
  const tocPer = Math.floor((portrait.limit - portrait.top) / TOC_LINE);
  const withToc = sections.includes('toc');
  const tocPages = withToc ? tocPageCount(entries.length, tocFirst, tocPer) : 0;

  let coverPage = 0;
  // ---- cover --------------------------------------------------------------------------------
  await step('Cover page');
  if (sections.includes('cover')) {
    const flow = newPortrait();
    coverPage = page();
    flow.space(flow.contentHeight * 0.06);
    if (tb.logo && /^data:image\/(png|jpe?g);base64,/i.test(tb.logo)) {
      try {
        const props = doc.getImageProperties(tb.logo);
        const h = 48;
        const w = Math.min(160, (props.width / Math.max(1, props.height)) * h);
        doc.addImage(tb.logo, /png/i.test(tb.logo.slice(0, 20)) ? 'PNG' : 'JPEG', flow.right - w, flow.y, w, h, undefined, 'FAST');
      } catch {
        // an unreadable logo is left out
      }
    }
    if (tb.company) para(flow, tb.company, 11, { bold: true, color: '#555555' });
    flow.space(40);
    doc.setFillColor('#f9a825');
    doc.rect(flow.left, flow.y, 46, 5, 'F');
    flow.space(16);
    para(flow, t.report.toUpperCase(), 10, { bold: true, color: '#8a6d00' });
    flow.space(4);
    para(flow, tb.project || data.projectName, 24, { bold: true, color: '#1b1b1b' });
    if (tb.title) {
      flow.space(4);
      para(flow, tb.title, 15, { color: '#333333' });
    }
    flow.space(18);
    const fields: TitleField[] = ['drawingNumber', 'revision', 'status', 'date', 'scale', 'designed', 'checked', 'approved', 'company'];
    const rows = fields.filter((f) => tb[f]).map((f) => [labels[f], tb[f]]);
    rows.push([t.generated, formatDate(now)]);
    drawPdfTable(flow, [t.field, t.value], rows, { size: 9.5, weights: [32, 68] });
    flow.space(14);
    if (data.revisions.length) {
      subheading(flow, t.revisions);
      drawPdfTable(
        flow,
        [labels.revRev, labels.revDate, labels.revDescription, labels.revAuthor, labels.revChecked],
        data.revisions.map((r) => [r.rev, r.date, r.description, r.author, r.checked]),
        { size: 9, weights: [8, 16, 46, 15, 15] }
      );
    }
  }

  // ---- contents pages (filled at the end) -----------------------------------------------------
  let tocStart = 0;
  for (let i = 0; i < tocPages; i++) {
    newPortrait();
    if (i === 0) tocStart = page();
  }

  // ---- sections -----------------------------------------------------------------------------
  for (const section of planned) {
    const title = section.title;
    await step(title);
    if (section.id === 'sheets') {
      const flow = newPortrait();
      pages.set('sheets', page());
      heading(flow, section.number, title);
      if (data.sheets.length === 0) para(flow, t.noSheets, 10, { italic: true, color: '#666666' });
      else {
        drawPdfTable(
          flow,
          ['#', t.sheet, t.title, 'Format'],
          data.sheets.map((p, i) => [`${section.number}.${i + 1}`, p.values.sheetNumber || String(p.page.index + 1), p.page.name, `${p.setup.format} ${p.setup.orientation}`]),
          { size: 9.5, weights: [8, 12, 55, 25] }
        );
      }
      for (const [i, plan] of data.sheets.entries()) {
        await step(`${t.sheet} ${i + 1}`);
        const width = plan.geometry.paper.width * MM;
        const height = plan.geometry.paper.height * MM;
        addPage([width, height], width > height ? 'landscape' : 'portrait');
        pages.set(`sheets/${i}`, page());
        sheetPages.add(page());
        await drawSheet(doc, plan, svg2pdf, fontFamily, { width, height });
      }
    } else if (section.id === 'interlocking') {
      const flow = landscape();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      if (data.interlocking.routes === 0) para(flow, t.noRoutes, 10, { italic: true, color: '#666666' });
      else {
        subheading(flow, data.interlocking.table.title);
        table(flow, data.interlocking.table, { size: 7.5 });
        para(flow, data.interlocking.legend, 8.5, { color: '#555555' });
        flow.space(6);
        subheading(flow, data.interlocking.matrix.title);
        table(flow, data.interlocking.matrix, { size: 8, center: (c) => c > 0, boldFirstColumn: true });
        if (data.interlocking.pairs.rows.length) {
          subheading(flow, data.interlocking.pairs.title || t.conflictPairs);
          table(flow, data.interlocking.pairs, { size: 7.5 });
        }
      }
    } else if (section.id === 'routes') {
      const flow = landscape();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      if (data.routes.rows.length === 0) para(flow, t.noRoutes, 10, { italic: true, color: '#666666' });
      else table(flow, data.routes, { size: 8 });
    } else if (section.id === 'balises') {
      const flow = landscape();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      if (!data.balises) para(flow, t.noBalises, 10, { italic: true, color: '#666666' });
      else table(flow, data.balises, { size: 7.5 });
    } else if (section.id === 'checks') {
      const flow = newPortrait();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      const c = data.checks;
      flow.paragraph(
        [
          { text: `${t.errors}: ${c.errors}`, style: { size: 11, bold: true, color: c.errors ? '#b71c1c' : '#2e7d32' } },
          { text: `   ${t.warnings}: ${c.warnings}`, style: { size: 11, bold: true, color: c.warnings ? '#8a5a00' : '#2e7d32' } },
          { text: `   ${t.notes}: ${c.notes.length}`, style: { size: 11, bold: true, color: '#444444' } },
        ],
        { size: 11 }
      );
      flow.space(8);
      if (c.issues.length === 0) para(flow, t.noIssues, 10, { italic: true, color: '#2e7d32' });
      else {
        drawPdfTable(
          flow,
          [t.severity, t.rule, t.object, t.message],
          c.issues.map((i) => [i.severity === 'error' ? t.error : t.warning, i.rule, i.objectId ?? i.cellId, i.message]),
          { size: 8, weights: [11, 17, 13, 59], rowFill: (row) => (row[0] === t.error ? '#fdecea' : '#fff8e1') }
        );
      }
      if (c.notes.length) {
        subheading(flow, t.notes);
        for (const n of c.notes) flow.paragraph([{ text: `${n.rule}: ${n.message}`, style: { size: 9, color: '#333333' } }], { size: 9, indent: 12, marker: { text: '•', style: { size: 9 } } });
      }
    } else if (section.id === 'speed') {
      let flow = newPortrait();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      para(flow, t.speedModel, 8.5, { italic: true, color: '#666666' });
      flow.space(6);
      if (data.speed.profiles.length === 0) para(flow, t.noSpeed, 10, { italic: true, color: '#666666' });
      const chartSvg = deps.speedChartSvg ?? (async (a: SpeedAnalysis) => (await import('./report-speed')).speedChartMarkup(a));
      for (const [k, entry] of data.speed.profiles.entries()) {
        await step(`${title}: ${entry.route}`);
        // a chart (about 250 pt), its key points and warnings: two profiles per page at most
        if (k > 0) {
          if (flow.y + 330 > flow.limit) flow = newPortrait();
          else flow.space(14);
        }
        pages.set(`speed/${k}`, page());
        const a = entry.analysis;
        subheading(flow, `${section.number}.${k + 1} ${a?.profile.title || entry.route}`);
        if (!a) {
          para(flow, entry.error ?? t.none, 9.5, { italic: true, color: '#b71c1c' });
          continue;
        }
        await drawUml(flow, await chartSvg(a), svg2pdf, rasterize);
        flow.space(4);
        const kp = a.braking.keyPoints;
        const r1 = (v: number, unit: string): string => (Number.isFinite(v) ? `${Math.round(v * 10) / 10} ${unit}` : '–');
        const facts: Array<[string, string]> = [
          ['EoA', r1(a.profile.eoaM, 'm')],
          ['SvL', r1(a.profile.svlM, 'm')],
          ['Overlap', r1(kp.overlapM, 'm')],
          ['Line speed', r1(kp.lineSpeedKmh, 'km/h')],
          ['Indication', r1(kp.indicationM, 'm')],
          ['Permitted', r1(kp.permittedM, 'm')],
          ['SBI', r1(kp.sbiM, 'm')],
          ['EBI', r1(kp.ebiM, 'm')],
          ['EB stop', r1(kp.ebStopDistanceM, 'm')],
          ['Release', r1(kp.releaseKmh, 'km/h')],
        ];
        // key points as one compact 4-column table (label, value, label, value)
        const half = Math.ceil(facts.length / 2);
        const rows = facts.slice(0, half).map((f, i) => [f[0], f[1], facts[half + i]?.[0] ?? '', facts[half + i]?.[1] ?? '']);
        drawPdfTable(flow, [t.keyPoints, '', '', ''], rows, { size: 8, weights: [22, 28, 22, 28] });
        flow.space(6);
        const warnings = [...a.warnings.map((w) => w.message), ...a.profile.warnings];
        for (const w of warnings) flow.paragraph([{ text: w, style: { size: 8.5, color: '#8a5a00' } }], { size: 8.5, indent: 12, marker: { text: '•', style: { size: 8.5 } } });
      }
      if (data.speed.skipped) para(flow, `${t.moreRoutes}: ${data.speed.skipped}`, 9, { italic: true, color: '#666666' });
    } else if (section.id === 'scenarios') {
      let flow = newPortrait();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      if (data.scenarios.length === 0) para(flow, t.noScenarios, 10, { italic: true, color: '#666666' });
      for (const [k, scenario] of data.scenarios.entries()) {
        if (k > 0) flow = newPortrait();
        pages.set(`scenarios/${k}`, page());
        subheading(flow, `${section.number}.${k + 1} ${scenario.name}`);
        if (scenario.description) para(flow, scenario.description, 10, { color: '#555555' });
        para(flow, `${scenario.steps.length} ${t.steps}`, 9, { color: '#777777' });
        flow.space(6);
        const parts = await prepareScenarioParts(scenario, { renderDrawingPng: deps.renderDrawingPng, renderUml: deps.renderUml }, false);
        for (const st of scenario.steps) await step(`${scenario.name}: ${st.name}`);
        await renderScenarioSteps(flow, scenario, parts, { svg2pdf, rasterize, orientation: 'portrait', showChanges: false, firstOnCurrentPage: true });
      }
    } else if (section.id === 'testSpec') {
      const flow = newPortrait();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      const spec = data.testSpec;
      if (spec.cases.length) {
        drawPdfTable(
          flow,
          [t.testId, t.title, t.stepCount, t.requirements, t.result],
          spec.cases.map((c) => [c.id, c.title, c.steps.length, c.requirements.join(', '), '']),
          { size: 8.5, weights: [14, 40, 8, 22, 16] }
        );
        flow.space(14);
      }
      const casePages = await renderTestSpecSection(flow, spec, { svg2pdf, rasterize, uml: new Map(), caseOnNewPage: false });
      casePages.forEach((c, k) => pages.set(`testSpec/${k}`, c.page));
    } else if (section.id === 'appendix') {
      const flow = newPortrait();
      pages.set(section.id, page());
      heading(flow, section.number, title);
      for (const [k, tbl] of data.appendix.entries()) {
        if (k > 0) flow.ensure(120);
        pages.set(`appendix/${k}`, page());
        subheading(flow, `${section.number}.${k + 1} ${tbl.title}`);
        table(flow, tbl, { size: 8 });
      }
    }
  }

  // ---- contents -----------------------------------------------------------------------------
  await step('Contents');
  const toc = resolveTocPages(entries, pages);
  if (withToc) {
    const chunks = paginateToc(toc, tocFirst, tocPer);
    chunks.forEach((chunk, i) => {
      doc.setPage(tocStart + i);
      let y = portrait.top;
      if (i === 0) {
        portrait.drawLine([{ text: portrait.clean(sectionDef('toc').title[lang]), style: { size: 18, bold: true, color: '#1b1b1b' }, width: 0 }], portrait.left, y, 18, 26);
        y += 40;
      }
      for (const e of chunk) {
        const style = { size: e.level === 0 ? 11 : 10, bold: e.level === 0, color: '#222222' };
        const indent = e.level === 0 ? 0 : 22;
        const pageText = String(e.page);
        const pw = portrait.measure(pageText, style);
        let text = portrait.clean(`${e.number}${e.level === 0 ? '.' : ''} ${e.title}`);
        while (text.length > 4 && portrait.measure(text, style) > portrait.width - indent - pw - 30) text = `${text.slice(0, -2)}…`;
        portrait.drawLine([{ text, style, width: 0 }], portrait.left + indent, y, style.size, TOC_LINE);
        portrait.drawLine([{ text: pageText, style, width: pw }], portrait.right - pw, y, style.size, TOC_LINE);
        doc.setDrawColor('#c8c8c8');
        doc.setLineDashPattern([1, 2], 0);
        doc.setLineWidth(0.5);
        doc.line(portrait.left + indent + portrait.measure(text, style) + 6, y + TOC_LINE * 0.72, portrait.right - pw - 6, y + TOC_LINE * 0.72);
        doc.setLineDashPattern([], 0);
        doc.link(portrait.left, y, portrait.width, TOC_LINE, { pageNumber: e.page });
        y += TOC_LINE;
      }
    });
  }

  // ---- headers and footers ------------------------------------------------------------------
  const count = page();
  const header = `${tb.project || data.projectName} — ${reportTitle}`;
  const drawing = tb.drawingNumber ? `${t.drawingNumber}: ${tb.drawingNumber}` : '';
  const footerLeft = `${formatDate(now)}${tb.revision || data.revisions.length ? ` · ${t.revision} ${tb.revision || data.revisions[data.revisions.length - 1].rev}` : ''}`;
  for (let p = 1; p <= count; p++) {
    doc.setPage(p);
    const w = doc.internal.pageSize.getWidth();
    const h = doc.internal.pageSize.getHeight();
    const style = { size: 8, color: '#666666' };
    const label = pageLabel(lang, p, count);
    const lw = portrait.measure(label, style);
    if (sheetPages.has(p)) {
      portrait.drawLine([{ text: label, style: { size: 6.5, color: '#666666' }, width: 0 }], w - 30 - portrait.measure(label, { size: 6.5 }), h - 12, 6.5, 9);
      continue;
    }
    if (p !== coverPage) {
      let left = portrait.clean(header);
      const dw = drawing ? portrait.measure(portrait.clean(drawing), style) : 0;
      while (left.length > 4 && portrait.measure(left, style) > w - 2 * MARGIN - dw - 20) left = `${left.slice(0, -2)}…`;
      portrait.drawLine([{ text: left, style, width: 0 }], MARGIN, 18, 8, 12);
      if (drawing) portrait.drawLine([{ text: portrait.clean(drawing), style, width: dw }], w - MARGIN - dw, 18, 8, 12);
      doc.setDrawColor('#dddddd');
      doc.setLineWidth(0.5);
      doc.line(MARGIN, 32, w - MARGIN, 32);
    }
    const y = h - FOOTER + 12;
    doc.setDrawColor('#dddddd');
    doc.setLineWidth(0.5);
    doc.line(MARGIN, y, w - MARGIN, y);
    portrait.drawLine([{ text: portrait.clean(footerLeft), style, width: 0 }], MARGIN, y + 3, 8, 12);
    portrait.drawLine([{ text: label, style, width: lw }], w - MARGIN - lw, y + 3, 8, 12);
  }
  run.onProgress?.(total, total, 'Done');
  return { bytes: doc.output('arraybuffer'), pages: count, toc };
}
