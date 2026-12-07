/**
 * Design report: the data of a tab built on the "Level transition" template with a 3-step
 * scenario (report-data.ts), then the real PDF (report-pdf.ts, jsPDF + the real DejaVu fonts):
 * page count, contents entries on the pages where their sections start, Polish letters extracted,
 * headers / footers with the drawing number and "Strona x z y", sections off, cancelling.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { executeAiTool } from '../../../ai/tools';
import { createTestTarget, type TestTarget } from '../../../ai/__tests__/helpers';
import { dejaVuFiles, pdfPageTexts } from '../../../scenarios/__tests__/pdf-text-helper';
import type { DiagramDocument } from '../../../document/diagram-document';
import { emptyTitleBlock } from '../../../print/title-block';
import { appendixTable, collectReportData, type ReportSource } from '../report-data';
import { buildDesignReportPdf, progressTotal, type DesignReportDeps } from '../report-pdf';
import type { ReportSectionId } from '../report-plan';

const PNG_1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let t: TestTarget | null = null;
afterEach(() => {
  t?.destroy();
  t = null;
});

async function source(): Promise<ReportSource> {
  t = createTestTarget();
  expect((await executeAiTool(t, 'insert_template', { id: 'ertms-tpl-22', mode: 'intoTab' })).ok).toBe(true);
  expect(
    (
      await executeAiTool(t, 'build_scenario', {
        name: 'Wjazd pociągu',
        steps: [
          { name: 'Stan początkowy' },
          { name: 'Sygnał zezwala', states: [{ id: 'TC1', state: 'reserved' }, { id: 'S2', aspect: 'proceed' }], text: '## Expected\nS2 wyświetla zezwolenie' },
          { name: 'Pociąg w TC2', states: [{ id: 'TC2', state: 'occupied' }] },
        ],
      })
    ).ok
  ).toBe(true);
  const set = t.scenarioSet;
  const titleBlock = { ...emptyTitleBlock(), project: 'Węzeł Łódź Kaliska', title: 'Schemat zależności', drawingNumber: 'RD-ŁÓDŹ-001', revision: 'B', designed: 'Żaneta Ślęzak' };
  const doc = {
    getProjectName: () => 'Węzeł Łódź',
    titleBlock: { get: () => titleBlock, revisions: () => [{ rev: 'A', date: '2026-11-01', description: 'Pierwsze wydanie — zażółć gęślą jaźń', author: 'ŻŚ', checked: 'MK' }] },
    scenarios: set,
  };
  return { name: 'Test diagram', document: doc as unknown as DiagramDocument, graph: t.graph };
}

function deps(extra: Partial<DesignReportDeps> = {}): DesignReportDeps {
  return {
    loadSvg2Pdf: null,
    renderDrawingPng: async () => ({ dataUrl: PNG_1x1, width: 400, height: 200 }),
    rasterizeSvg: async () => ({ dataUrl: PNG_1x1, width: 960, height: 470 }),
    speedChartSvg: () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 470"><rect width="960" height="470" fill="#fff"/></svg>',
    now: new Date('2026-12-07T10:00:00Z'),
    ...extra,
  };
}

const ALL: ReportSectionId[] = ['cover', 'toc', 'interlocking', 'routes', 'balises', 'checks', 'speed', 'scenarios', 'testSpec', 'appendix'];

describe('collectReportData', () => {
  it('collects the railway tables, scenarios, test cases and object lists of the wanted sections', async () => {
    const src = await source();
    const data = await collectReportData(src, new Set(ALL), 'pl');
    expect(data.projectName).toBe('Węzeł Łódź');
    expect(data.scenarios.map((s) => s.name)).toEqual(['Wjazd pociągu']);
    expect(data.testSpec.cases).toHaveLength(1);
    expect(data.testSpec.cases[0].steps).toHaveLength(3);
    expect(data.appendix.map((a) => a.title)).toEqual(['Sygnalizatory', 'Rozjazdy', 'Odcinki torowe']);
    expect(data.appendix[0].rows.length).toBeGreaterThan(0);
    expect(data.appendix[0].columns.some((c) => /\bID$/.test(c))).toBe(true);
    expect(data.appendix[0].columns.length).toBeLessThanOrEqual(8);
    expect(data.checks.errors + data.checks.warnings).toBe(data.checks.issues.length);
    expect(data.speed.profiles.length).toBe(Math.min(24, data.interlocking.routes));

    const none = await collectReportData(src, new Set(['cover']), 'en');
    expect(none.scenarios).toEqual([]);
    expect(none.testSpec.cases).toEqual([]);
    expect(none.appendix).toEqual([]);
    expect(none.speed.profiles).toEqual([]);
  });

  it('appendixTable keeps the identifying and km columns', () => {
    const tbl = appendixTable({ title: 'x', columns: ['Signal ID', 'Name', 'Colour', 'km [km]', 'Cell ID'], rows: [['S1', 'Wjazdowy', 'red', '12.345', 'n']] }, 'Sygnalizatory');
    expect(tbl).toEqual({ title: 'Sygnalizatory', columns: ['Signal ID', 'Name', 'km [km]'], rows: [['S1', 'Wjazdowy', '12.345']] });
  });
});

describe('buildDesignReportPdf', () => {
  it('writes every section with contents page numbers, headers, footers and Polish letters', async () => {
    const data = await collectReportData(await source(), new Set(ALL), 'pl');
    const progress: number[] = [];
    const files = await dejaVuFiles();
    const out = await buildDesignReportPdf(data, { sections: ALL, onProgress: (done) => progress.push(done) }, deps({ loadFonts: async () => files }));
    const pages = pdfPageTexts(out.bytes);
    expect(pages.length).toBe(out.pages);
    expect(out.pages).toBeGreaterThanOrEqual(10);
    expect(progress.at(-1)).toBe(progressTotal(data, ALL));

    // cover: project, title block values and the revision table, no header
    expect(pages[0]).toContain('Węzeł Łódź Kaliska');
    expect(pages[0]).toContain('Żaneta Ślęzak');
    expect(pages[0]).toContain('zażółć gęślą jaźń');
    expect(pages[0]).not.toContain('Nr rysunku: RD');
    // contents on page 2
    expect(pages[1]).toContain('Spis treści');
    const titles = ['Tablica zależności i macierz konfliktów', 'Zestawienie przebiegów', 'Dane balis (ETCS)', 'Wyniki sprawdzeń reguł', 'Profile prędkości', 'Scenariusze', 'Specyfikacja testów', 'Załącznik: wykazy obiektów'];
    const top = out.toc.filter((e) => e.level === 0);
    expect(top.map((e) => e.title)).toEqual(titles);
    for (const e of out.toc) {
      expect(pages[1]).toContain(e.title.slice(0, 20));
      // the section / sub-entry starts on its page
      expect(pages[e.page - 1]).toContain(e.title.slice(0, 20));
    }
    expect(out.toc.find((e) => e.title === 'Wjazd pociągu')).toMatchObject({ level: 1, number: '6.1' });
    // pages in order, sections from a new page
    const starts = top.map((e) => e.page);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    // headers / footers
    for (let p = 2; p <= out.pages; p++) {
      expect(pages[p - 1]).toContain(`Strona ${p} z ${out.pages}`);
      expect(pages[p - 1]).toContain('Nr rysunku: RD-ŁÓDŹ-001');
    }
    expect(pages[0]).toContain(`Strona 1 z ${out.pages}`);
    // rule checks with counts; test specification and appendix tables
    const checks = pages[top[3].page - 1];
    expect(checks).toMatch(/Błędy: \d+/);
    expect(checks).toMatch(/Ostrzeżenia: \d+/);
    expect(pages.slice(top[6].page - 1).join('\n')).toContain('Given');
    expect(pages[top[7].page - 1]).toContain('Sygnalizatory');
  });

  it('leaves out switched-off sections and the contents', async () => {
    const data = await collectReportData(await source(), new Set(['checks']), 'en');
    const out = await buildDesignReportPdf(data, { sections: ['checks'] }, deps({ loadFonts: async () => null }));
    expect(out.pages).toBe(1);
    expect(out.toc.map((e) => `${e.number} ${e.title}@${e.page}`)).toEqual(['1 Rule check results@1']);
    const [page] = pdfPageTexts(out.bytes);
    expect(page).toContain('1. Rule check results');
    expect(page).toContain('Page 1 of 1');
    expect(page).not.toContain('Contents');
  });

  it('stops when cancelled', async () => {
    const data = await collectReportData(await source(), new Set(ALL), 'pl');
    const controller = new AbortController();
    const run = buildDesignReportPdf(
      data,
      {
        sections: ALL,
        signal: controller.signal,
        onProgress: (done) => {
          if (done === 3) controller.abort();
        },
      },
      deps({ loadFonts: async () => null })
    );
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });
});
