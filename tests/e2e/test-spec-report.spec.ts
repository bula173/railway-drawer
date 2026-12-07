/**
 * @file test-spec-report.spec.ts
 * @brief Test specification and design report end to end: the "Level transition L1 → L2"
 *        template with a 3-step scenario and a Polish title block (set up through the app's AI
 *        tools) -> File > Export > Scenario > Test Specification… as XLSX (the workbook parsed:
 *        summary sheet + one sheet per test case with Given / When / Then rows) -> File > Export >
 *        Design Report (PDF)… with the speed profiles switched on and "Rule check results" moved
 *        up (the PDF parsed: page count, contents entries with page numbers, every section on its
 *        page, Polish letters, headers / footers) -> Cancel during a run -> the AI tool
 *        export_design_report. REPORT_OUT=<dir> keeps the files. Any port.
 */
import { test, expect } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pdfPageTexts, readZipText } from '../../src/scenarios/__tests__/pdf-text-helper';
import { clickMenuItem } from './menu-helpers';

const OUT = process.env.REPORT_OUT ?? '';

async function keep(download: Download, name: string): Promise<Buffer> {
  const path = await download.path();
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    copyFileSync(path, join(OUT, name));
  }
  return readFileSync(path);
}

/** Runs AI tools on the active tab (the in-app tool core). */
async function tools(page: Page, calls: Array<[string, Record<string, unknown>]>): Promise<Array<{ ok: boolean; text: string }>> {
  return page.evaluate(async (list) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const { activeTabTarget } = await import('/src/ai/app-target.ts' as string);
    const { executeAiTool } = await import('/src/ai/tools.ts' as string);
    const out: Array<{ ok: boolean; text: string }> = [];
    for (const [name, input] of list) {
      const target = activeTabTarget(registry.ServiceRegistry.getTabManager());
      const r = await executeAiTool(target, name, input);
      out.push({ ok: r.ok, text: r.ok ? JSON.stringify(r.result) : `${r.summary}: ${JSON.stringify(r.result)}` });
    }
    return out;
  }, calls);
}

// a small layout with two routes, speed limits and gradients (as in speed-profile.spec.ts)
const obj = (id: string, attrs: string, style: string, geo: string, edge = false, parent = '1'): string =>
  `<object label="" id="${id}" ${attrs}><mxCell style="${style}" ${edge ? 'edge="1"' : 'vertex="1"'} parent="${parent}">${geo}</mxCell></object>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const SECTION = 'edgeStyle=none;endArrow=none;html=1;strokeColor=#000000;strokeWidth=6;';
const SIGNAL = 'triangle;whiteSpace=wrap;html=1;fillColor=#000000;';
const section = (id: string, x1: number, x2: number, extra: string): string => obj(id.toLowerCase(), `rdKind="trackSection" rdId="${id}" rdLength="200" ${extra}`, SECTION, line(x1, 100, x2, 100), true);
const signal = (id: string, cx: number): string => obj(id.toLowerCase(), `rdKind="signal" rdId="${id}" rdDirection="nominal"`, SIGNAL, `<mxGeometry x="${cx - 10}" y="110" width="20" height="20" as="geometry"/>`);

/**
 *  S1>   TC1 100   TC2 60    S2>  TC3 80     S3>  TC4 40
 *  |===========|===========|===========|===========|   y = 100, 200 m each; BG1 at x 160
 *  60         260         460         660         860
 */
const LAYOUT = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
${section('TC1', 60, 260, 'rdSpeedLimit="100" rdGradient="4"')}
${section('TC2', 260, 460, 'rdSpeedLimit="60" rdGradient="-6"')}
${section('TC3', 460, 660, 'rdSpeedLimit="80" rdGradient="0"')}
${section('TC4', 660, 860, 'rdSpeedLimit="40" rdGradient="2"')}
${signal('S1', 60)}
${signal('S2', 460)}
${signal('S3', 660)}
${obj('bg1', 'rdKind="baliseGroup" rdId="BG1" rdNidBg="1" rdDirection="nominal"', 'rounded=0;whiteSpace=wrap;html=1;', '<mxGeometry x="150" y="90" width="20" height="20" as="geometry"/>')}
<mxCell id="rd-routes" value="Routes" parent="0"/>
${obj('r1', 'rdKind="route" rdId="R1" rdEntrySignal="S1" rdExitSignal="S2" rdSections="TC1, TC2" rdOverlap="TC3"', 'edgeStyle=none;endArrow=block;strokeColor=#ff8f00;strokeWidth=5;opacity=60;movable=0;', line(60, 60, 460, 60), true, 'rd-routes')}
${obj('r2', 'rdKind="route" rdId="R2" rdEntrySignal="S2" rdExitSignal="S3" rdSections="TC3" rdOverlap="TC4"', 'edgeStyle=none;endArrow=block;strokeColor=#ff8f00;strokeWidth=5;opacity=60;movable=0;', line(460, 60, 660, 60), true, 'rd-routes')}
</root></mxGraphModel>`;

test.describe('test specification and design report', () => {
  test('template + 3-step scenario -> test spec XLSX and design report PDF', async ({ page }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto('/');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);

    const results = await tools(page, [
      ['insert_template', { id: 'ertms-tpl-22', mode: 'intoTab' }],
      [
        'build_scenario',
        {
          name: 'Wjazd pociągu',
          description: 'Pociąg przejeżdża granicę L1/L2',
          steps: [
            { name: 'Stan początkowy', text: 'Wszystkie odcinki **wolne**.' },
            { name: 'Przebieg ustawiony', states: [{ id: 'TC2', state: 'reserved' }, { id: 'S2', aspect: 'proceed' }], text: '## Expected\nS2 wyświetla sygnał zezwalający' },
            { name: 'Pociąg w TC2', states: [{ id: 'TC2', state: 'occupied' }] },
          ],
        },
      ],
      ['set_title_block', { project: 'Węzeł Łódź Kaliska', title: 'Przejście L1/L2', drawingNumber: 'RD-ŁÓDŹ-007', designed: 'Żaneta Ślęzak', revisions: [{ rev: 'A', date: '2026-12-01', description: 'Wydanie do uzgodnień', author: 'ŻŚ' }] }],
    ]);
    for (const r of results) expect(r.ok, r.text).toBe(true);

    // ---- test specification (XLSX) ----------------------------------------------------------
    await clickMenuItem(page, 'file', 'exportTestSpec');
    const spec = page.getByTestId('test-spec-dialog');
    await expect(spec.locator('.rd-ts-case')).toHaveCount(1);
    await spec.locator('input[name="format"][value="xlsx"]').check();
    const xlsxDownload = page.waitForEvent('download');
    await spec.locator('.rd-ts-export').click();
    const xlsx = await xlsxDownload;
    expect(xlsx.suggestedFilename()).toMatch(/\.xlsx$/);
    const entries = await readZipText(new Uint8Array(await keep(xlsx, 'test-spec.xlsx')));
    const sheets = [...entries.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));
    expect(sheets.length).toBe(2);
    const strings = entries.get('xl/sharedStrings.xml') ?? '';
    const all = strings + sheets.map((k) => entries.get(k)).join('');
    for (const text of ['Wjazd pociągu', 'Given', 'When', 'Then', 'TC2', 'S2 wyświetla sygnał zezwalający']) expect(all).toContain(text);
    await expect(spec).toHaveCount(0);

    // ---- design report dialog -----------------------------------------------------------------
    await clickMenuItem(page, 'file', 'exportDesignReport');
    const dialog = page.getByTestId('design-report-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('design-report-lang')).toHaveValue('pl');
    const rows = dialog.locator('.rd-dr-row');
    await expect(rows).toHaveCount(11);
    // speed profiles: off by default
    const speedBox = dialog.locator('input[data-section="speed"]');
    await expect(speedBox).not.toBeChecked();
    await speedBox.check();
    // cover / contents cannot move; move the rule checks up four places (first)
    await expect(dialog.locator('li[data-section="cover"] button[data-dir="down"]')).toBeDisabled();
    for (let i = 0; i < 4; i++) await dialog.locator('li[data-section="checks"] button[data-dir="up"]').click();
    const order = await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.section));
    expect(order.slice(0, 4)).toEqual(['cover', 'toc', 'checks', 'sheets']);

    const pdfDownload = page.waitForEvent('download');
    await dialog.locator('.rd-dr-create').click();
    const pdf = await pdfDownload;
    expect(pdf.suggestedFilename()).toBe('Węzeł Łódź Kaliska - design report.pdf');
    const pages = pdfPageTexts(await keep(pdf, 'design-report.pdf'));
    await expect(dialog).toHaveCount(0);

    expect(pages.length).toBeGreaterThanOrEqual(10);
    expect(pages[0]).toContain('Węzeł Łódź Kaliska');
    expect(pages[0]).toContain('Żaneta Ślęzak');
    expect(pages[0]).toContain('Wydanie do uzgodnień');
    expect(pages[1]).toContain('Spis treści');
    const titles = ['Wyniki sprawdzeń reguł', 'Arkusze rysunkowe', 'Tablica zależności i macierz konfliktów', 'Zestawienie przebiegów', 'Dane balis (ETCS)', 'Profile prędkości', 'Scenariusze', 'Specyfikacja testów', 'Załącznik: wykazy obiektów'];
    // contents: "<n>. <title> ... <page>" in the chosen order, each section heading on its page
    const toc = pages[1];
    let last = -1;
    for (const [i, title] of titles.entries()) {
      const at = toc.indexOf(`${i + 1}. ${title}`);
      expect(at, title).toBeGreaterThan(last);
      last = at;
      const m = new RegExp(`${i + 1}\\. ${title.replace(/[()]/g, '\\$&')}\\s*\\n(\\d+)`).exec(toc);
      expect(m, `page number of ${title}`).not.toBeNull();
      const n = Number(m![1]);
      expect(pages[n - 1], `${title} on page ${n}`).toContain(`${i + 1}. ${title}`);
    }
    expect(toc).toContain('Wjazd pociągu');
    // drawing sheet: the title block with the drawing number; headers / footers elsewhere
    expect(pages.some((p) => p.includes('RD-ŁÓDŹ-007') && p.includes('Przejście L1/L2'))).toBe(true);
    for (let p = 2; p <= pages.length; p++) expect(pages[p - 1]).toContain(`Strona ${p} z ${pages.length}`);
    expect(pages[2]).toContain('Nr rysunku: RD-ŁÓDŹ-007');
    expect(pages.join('\n')).toMatch(/Błędy: \d+/);

    // ---- Cancel during a run (the fonts load slowly here, so the run is still going) ------------
    await page.evaluate(async () => {
      const m = await import('/src/ui/design-report/design-report.ts' as string);
      m.setDesignReportDeps({ loadFonts: () => new Promise((resolve) => setTimeout(() => resolve(null), 2500)) });
    });
    await clickMenuItem(page, 'file', 'exportDesignReport');
    await expect(dialog).toBeVisible();
    await dialog.locator('.rd-dr-create').click();
    await expect(page.getByTestId('design-report-progress')).toBeVisible();
    await expect(dialog.locator('.rd-dr-create')).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog.locator('.rd-dr-status')).toHaveText('Cancelled.');
    await expect(dialog.locator('.rd-dr-create')).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await page.evaluate(async () => {
      const m = await import('/src/ui/design-report/design-report.ts' as string);
      m.setDesignReportDeps(null);
    });

    // ---- AI tool -------------------------------------------------------------------------------
    const aiDownload = page.waitForEvent('download');
    const [ai] = await tools(page, [['export_design_report', { sections: ['cover', 'toc', 'testSpec', 'appendix'], lang: 'en' }]]);
    expect(ai.ok, ai.text).toBe(true);
    const aiPages = pdfPageTexts(await keep(await aiDownload, 'design-report-ai.pdf'));
    expect(aiPages[1]).toContain('Contents');
    expect(aiPages[1]).toContain('1. Test specification');
    expect(aiPages[1]).toContain('2. Appendix: object lists');
    expect(aiPages.join('\n')).not.toContain('Rule check results');
    expect(JSON.parse(ai.text).pages).toBe(aiPages.length);

    expect(pageErrors).toEqual([]);
  });

  test('routes layout -> design report with interlocking, routes, balises and speed profiles', async ({ page }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto('/');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
    await page.evaluate(async (xml) => {
      const registry = await import('/src/services/service-registry.ts' as string);
      const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
      tab.document.load(xml);
      tab.graphCommandService.clearHistory();
    }, LAYOUT);
    const download = page.waitForEvent('download');
    const [ai] = await tools(page, [['export_design_report', { sections: ['cover', 'toc', 'interlocking', 'routes', 'balises', 'speed', 'appendix'], lang: 'en' }]]);
    expect(ai.ok, ai.text).toBe(true);
    const pages = pdfPageTexts(await keep(await download, 'design-report-routes.pdf'));
    const text = pages.join('\n');
    const toc = pages[1];
    for (const title of ['1. Interlocking table and conflict matrix', '2. Route table', '3. Balise data (ETCS)', '4. Speed profiles', '5. Appendix: object lists']) expect(toc).toContain(title);
    expect(toc).toMatch(/4\.1 .*R1/);
    expect(toc).toMatch(/4\.2 .*R2/);
    expect(text).not.toContain('The drawing has no routes.');
    expect(text).toContain('BG1');
    expect(text).toContain('EoA');
    expect(text).toContain('Simplified ETCS-like braking model');
    expect(pageErrors).toEqual([]);
  });
});
