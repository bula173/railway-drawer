/**
 * @file speed-profile.spec.ts
 * @brief Railway > Speed Profile…: a layout with sections TC1-TC4 (200 m each, speed limits 100 /
 *        60 / 80 / 40 km/h, gradients), signals S1-S3, routes R1 + R2 and a balise group is
 *        loaded with document.load; with R1 + R2 selected the dialog shows the SSP steps, the
 *        gradient bars, the markers (EoA, SvL, signals, balise group) and the braking curves;
 *        changing the train preset moves the curves; the profile / curves CSV, SVG and PNG
 *        downloads are checked; "Save train in diagram" stores rdTrainParams (one undo step);
 *        the two braking rules are listed (off) in Rule Settings. Any port; screenshots in
 *        test-results/speed-profile/.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { clickMenuItem } from './menu-helpers';

const SHOT_DIR = 'test-results/speed-profile';

async function inGraph<T>(page: Page, body: string, arg?: unknown): Promise<T> {
  return page.evaluate(async ({ body, arg }) => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    return new Function('graph', 'tab', 'arg', body)(tab.graph, tab, arg);
  }, { body, arg }) as Promise<T>;
}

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

async function openApp(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('rd.theme', 'light');
  });
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1, { timeout: 30_000 });
  await inGraph(page, 'tab.document.load(arg); tab.graphCommandService.clearHistory();', LAYOUT);
}

/** RFC 4180 lines of a CSV without quoted commas (enough for these tables). */
const csvRows = (text: string): string[][] => text.replace(/^﻿/, '').trim().split(/\r\n/).map((l) => l.split(','));

test.describe('speed profile', () => {
  test('dialog: SSP, gradients, markers, curves; preset moves the curves; exports; train saved', async ({ page }) => {
    test.slow();
    await openApp(page);
    await inGraph(page, "graph.setSelectionCells(['r1', 'r2'].map((id) => graph.getDataModel().getCell(id)));");
    await clickMenuItem(page, 'railway', 'railwayRoute:speedProfile');
    const dialog = page.locator('[data-testid="speed-profile-dialog"]');
    await expect(dialog).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await expect(dialog.locator('.rd-sp-routes')).toHaveValue('R1, R2');
    const chart = dialog.locator('svg.rd-sp-chart');
    // SSP 100 / 60 / 80 / 40, gradients +4 / -6 / 0 / +2
    await expect(chart.locator('g.rd-sp-ssp')).toHaveAttribute('data-steps', '4');
    expect(await chart.locator('line.rd-sp-ssp-step[data-value]').evaluateAll((els) => els.map((e) => e.getAttribute('data-value')))).toEqual(['100', '60', '80', '40']);
    expect(await chart.locator('.rd-sp-gradient rect').evaluateAll((els) => els.map((e) => e.getAttribute('data-value')))).toEqual(['4', '-6', '0', '2']);
    expect(await chart.locator('g.rd-sp-marker').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-kind')}:${e.getAttribute('data-id')}@${e.getAttribute('data-m')}`))).toEqual([
      'signal:S1@0',
      'baliseGroup:BG1@100',
      'signal:S2@400',
      'signal:S3@600',
      'eoa:S3@600',
      'svl:TC4@800',
    ]);
    for (const id of ['ebd', 'ebi', 'sbd', 'sbi', 'permitted', 'indication']) await expect(chart.locator(`path[data-curve="${id}"]`)).toHaveCount(1);
    await expect(dialog.locator('.rd-sp-warning[data-kind="indication-before-signal"]')).toContainText('previous signal S2');
    await page.screenshot({ path: `${SHOT_DIR}/dialog-etcs.png` });

    // another preset moves the curves (a freight train brakes earlier)
    const before = { m: Number(await dialog.getAttribute('data-indication-m')), d: await chart.locator('path[data-curve="permitted"]').getAttribute('d') };
    await dialog.locator('.rd-sp-preset').selectOption('freight');
    await expect(dialog.locator('[data-param="vMaxKmh"]')).toHaveValue('100');
    await expect.poll(async () => Number(await dialog.getAttribute('data-indication-m'))).toBeLessThan(before.m);
    const after = await dialog.locator('svg.rd-sp-chart path[data-curve="permitted"]').getAttribute('d');
    expect(after).not.toBe(before.d);
    // a hand-edited value makes it a custom train
    await dialog.locator('[data-param="tDriver"]').fill('6');
    await dialog.locator('[data-param="tDriver"]').press('Tab');
    await expect(dialog.locator('.rd-sp-preset')).toHaveValue('custom');
    await page.screenshot({ path: `${SHOT_DIR}/dialog-freight.png` });

    // Profile CSV: SSP / gradient / marker / key rows
    const [csv] = await Promise.all([page.waitForEvent('download'), dialog.locator('.rd-sp-csv').click()]);
    expect(csv.suggestedFilename()).toMatch(/-speed-profile-R1_R2\.csv$/);
    const rows = csvRows(await readFile((await csv.path())!, 'utf8'));
    expect(rows[0]).toEqual(['table', 'from_m', 'to_m', 'km_from', 'km_to', 'value', 'unit', 'source', 'label']);
    expect(rows.filter((r) => r[0] === 'ssp').map((r) => [r[1], r[2], r[5]])).toEqual([
      ['0', '200', '100'],
      ['200', '400', '60'],
      ['400', '600', '80'],
      ['600', '800', '40'],
    ]);
    expect(rows.filter((r) => r[0] === 'gradient').map((r) => r[5])).toEqual(['4', '-6', '0', '2']);
    expect(rows.find((r) => r[0] === 'key' && r[8] === 'SvL')?.[5]).toBe('800');
    // Curves CSV
    const [curves] = await Promise.all([page.waitForEvent('download'), dialog.locator('.rd-sp-curves-csv').click()]);
    const crow = csvRows(await readFile((await curves.path())!, 'utf8'));
    expect(crow[0]).toEqual(['s_m', 'km', 'mrsp_kmh', 'ebd_kmh', 'ebi_kmh', 'sbd_kmh', 'sbi_kmh', 'warning_kmh', 'permitted_kmh', 'indication_kmh']);
    expect(crow.length).toBeGreaterThan(100);
    // SVG and PNG
    const [svg] = await Promise.all([page.waitForEvent('download'), dialog.locator('.rd-sp-svg').click()]);
    const svgText = await readFile((await svg.path())!, 'utf8');
    expect(svgText).toContain('<svg');
    expect(svgText).toMatch(/stroke:\s*rgb/);
    const [png] = await Promise.all([page.waitForEvent('download'), dialog.locator('.rd-sp-png').click()]);
    expect(png.suggestedFilename()).toMatch(/\.png$/);
    const pngBytes = await readFile((await png.path())!);
    expect(pngBytes.subarray(1, 4).toString()).toBe('PNG');
    expect(pngBytes.length).toBeGreaterThan(5000);

    // Save train in diagram: rdTrainParams on the root, one undo step
    await dialog.locator('.rd-sp-save-train').click();
    expect(await inGraph<string>(page, "return graph.getDataModel().getCell('0').value?.getAttribute?.('rdTrainParams') ?? '';")).toContain('"tDriver":6');
    await dialog.locator('.rd-route-dialog-close').click();
    await expect(dialog).toHaveCount(0);
    await inGraph(page, 'tab.graphCommandService.undo();');
    expect(await inGraph<string>(page, "return graph.getDataModel().getCell('0').value?.getAttribute?.('rdTrainParams') ?? '';")).toBe('');

    // between two selected signals
    await inGraph(page, "graph.setSelectionCells(['s3', 's1'].map((id) => graph.getDataModel().getCell(id)));");
    await clickMenuItem(page, 'railway', 'railwayRoute:speedProfile');
    await expect(dialog).toHaveAttribute('data-state', 'ready');
    await expect(dialog.locator('.rd-sp-title')).toContainText('S1 → S3');
    // an unknown route -> error, exports disabled
    await dialog.locator('.rd-sp-routes').fill('R9');
    await dialog.locator('.rd-sp-routes').press('Enter');
    await dialog.locator('.rd-sp-routes').blur();
    await expect(dialog).toHaveAttribute('data-state', 'error');
    await expect(dialog.locator('.rd-sp-error')).toContainText('Route "R9" not found');
    await expect(dialog.locator('.rd-sp-csv')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // the braking rules are listed in Rule Settings, off by default
    await clickMenuItem(page, 'railway', 'railwayRoute:ruleSettings');
    const rules = page.locator('[data-testid="rule-settings-dialog"]');
    for (const id of ['overlap-braking', 'indication-before-signal']) await expect(rules.locator(`tr[data-rule="${id}"] [data-field="enabled"]`)).not.toBeChecked();
    await page.keyboard.press('Escape');
  });
});
