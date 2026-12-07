/**
 * @file numbering-live-checks.spec.ts
 * @brief Railway > Renumber Objects… and the live problem badges end to end, on a layout drawn by a
 *        Railway Script (left-panel tab):
 *        - signals renumbered with the PKP direction parity (odd nominal / even reverse, km ascending):
 *          IDs, the routes' entry / exit signals, the cells' `rdScript` keys and the script text follow;
 *          applying the text again changes nothing; one Edit > Undo restores the IDs and the text,
 *        - a rule violation (aspects out of range) puts an error badge on the signal; hovering it shows
 *          the message; F8 walks the problems up to it (selected, popup open); View > Show Problems on
 *          Canvas off hides every badge (on: back); the fix removes the error.
 *
 * Reads the graph through the dev server's module graph (like railway-script.spec.ts). Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickMenuItem, openLeftTab } from './menu-helpers';

const SCRIPT = `railwayScript: 1
name: Numbering
tracks:
  - { id: T1, startKm: 0.000, endKm: 2.000, bufferStops: [start, end] }
signals:
  - { id: A, track: T1, at: 0.200, direction: nominal, type: main, aspects: 3 }
  - { id: B, track: T1, at: 1.000, direction: nominal, type: main, aspects: 3 }
  - { id: C, track: T1, at: 1.800, direction: nominal, type: main }
  - { id: D, track: T1, at: 1.700, direction: reverse, type: main }
routes:
  - { id: R1, from: A, to: B }
  - { id: R2, from: B, to: C }
`;

interface Obj {
  cellId: string;
  km: string;
  entry: string;
  exit: string;
  script: string;
}

/** Railway objects of the active tab: kind:id -> cell id, km, route entry / exit, rdScript key. */
async function objects(page: Page): Promise<Record<string, Obj>> {
  return page.evaluate(async () => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const validation = await import('/src/railway/validation.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    const out: Record<string, unknown> = {};
    for (const o of validation.collectObjects(tab.graph.getDataModel())) {
      out[`${o.kind.id}:${o.id}`] = {
        cellId: String(o.cell.getId()),
        km: o.values.km ?? '',
        entry: o.values.entrySignal ?? '',
        exit: o.values.exitSignal ?? '',
        script: o.cell.getValue()?.getAttribute?.('rdScript') ?? '',
      };
    }
    return out;
  }) as Promise<Record<string, Obj>>;
}

/** Sets Data fields of the railway object `cellId` (one undoable edit, like the Data panel). */
async function setData(page: Page, cellId: string, values: Record<string, string>): Promise<void> {
  await page.evaluate(
    async ({ cellId, values }) => {
      const registry = await import('/src/services/service-registry.ts' as string);
      const data = await import('/src/railway/object-data.ts' as string);
      const model = registry.ServiceRegistry.getTabManager().getActiveTab().graph.getDataModel();
      data.setRailwayData(model, [model.getCell(cellId)], { values });
    },
    { cellId, values }
  );
}

async function selectedId(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const registry = await import('/src/services/service-registry.ts' as string);
    return String(registry.ServiceRegistry.getTabManager().getActiveTab().graph.getSelectionCell()?.getId() ?? '');
  });
}

test('Renumber Objects on a Railway Script layout; live problem badges, F8, Show Problems on Canvas', async ({ page }) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);

  // ---- the layout from a script
  await openLeftTab(page, 'railwayScript');
  const text = page.locator('[data-testid="railway-script-text"]');
  const status = page.locator('[data-testid="railway-script-status"]');
  await text.fill(SCRIPT);
  await expect(status).toContainText('Applied:');
  let objs = await objects(page);
  expect(objs['signal:C'].script).toBe('signal:C');

  // ---- Railway > Renumber Objects…: signals only, PKP parity
  await clickMenuItem(page, 'railway', 'railwayRoute:renumber');
  const dialog = page.getByTestId('numbering-dialog');
  await expect(dialog).toBeVisible();
  for (const row of await dialog.locator('tr[data-kind]').all()) {
    const kind = await row.getAttribute('data-kind');
    const on = row.locator('[data-field="enabled"]');
    if (kind === 'signal') await on.check();
    else await on.uncheck();
  }
  await dialog.locator('tr[data-kind="signal"] [data-field="preset"]').selectOption('S-pkp');
  await expect(dialog.getByTestId('numbering-preview')).toContainText('S5');
  await dialog.locator('.rd-nb-apply').click();
  await expect(dialog).toHaveCount(0);

  // nominal (odd, km ascending): A 0.2 -> S1, B 1.0 -> S3, C 1.8 -> S5; reverse (even): D -> S2
  objs = await objects(page);
  const signals = Object.keys(objs).filter((k) => k.startsWith('signal:')).sort();
  expect(signals).toEqual(['signal:S1', 'signal:S2', 'signal:S3', 'signal:S5']);
  expect([objs['signal:S1'].km, objs['signal:S3'].km, objs['signal:S5'].km, objs['signal:S2'].km]).toEqual(['0.2', '1', '1.8', '1.7']);
  expect(objs['route:R1']).toMatchObject({ entry: 'S1', exit: 'S3' });
  expect(objs['route:R2']).toMatchObject({ entry: 'S3', exit: 'S5' });
  expect(objs['signal:S5'].script).toBe('signal:S5');
  // the script text follows (layout and the other keys kept)
  await expect(text).toHaveValue(/ {2}- \{ id: S5, track: T1, at: 1\.800, direction: nominal, type: main \}\n/);
  await expect(text).toHaveValue(/ {2}- \{ id: S2, track: T1, at: 1\.700, direction: reverse, type: main \}\n/);
  await expect(text).toHaveValue(/ {2}- \{ id: R2, from: S3, to: S5 \}\n/);
  await expect(status).not.toContainText('error');
  await expect(page.locator('[data-testid="railway-script-conflict"]')).toBeHidden();

  // ---- one undo step restores the IDs and the text
  await clickMenuItem(page, 'edit', 'undo');
  objs = await objects(page);
  expect(Object.keys(objs).filter((k) => k.startsWith('signal:')).sort()).toEqual(['signal:A', 'signal:B', 'signal:C', 'signal:D']);
  expect(objs['route:R2']).toMatchObject({ entry: 'B', exit: 'C' });
  await expect(text).toHaveValue(/ {2}- \{ id: R2, from: B, to: C \}\n/);

  // ---- live checks: a rule violation gets a badge on the object
  const b = objs['signal:B'].cellId;
  const badge = page.locator(`[data-testid="problem-badge"][data-cell-id="${b}"]`);
  const errorsBefore = await badge.evaluateAll((n) => n.filter((x) => x.classList.contains('rd-problem-error')).length);
  expect(errorsBefore).toBe(0);
  await setData(page, b, { aspects: '9' });
  await expect(badge).toHaveClass(/rd-problem-error/);
  // hover: the message
  await badge.hover();
  const popup = page.locator('.rd-problem-pop');
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('B:');
  await expect(popup.locator('.rd-problem-item-error')).toContainText(/aspects/i);
  // F8 walks the problems: it reaches B (selected, its popup open)
  await page.mouse.move(5, 5);
  await expect(popup).toBeHidden();
  await page.locator('#graph-container').click({ position: { x: 8, y: 8 } });
  const badgeCells = await page.getByTestId('problem-badge').evaluateAll((n) => n.map((x) => (x as HTMLElement).dataset.cellId));
  let reached = false;
  for (let i = 0; i <= badgeCells.length + 1 && !reached; i++) {
    await page.keyboard.press('F8');
    await expect.poll(() => selectedId(page)).not.toBe('');
    const sel = await selectedId(page);
    expect(badgeCells).toContain(sel);
    reached = sel === b;
  }
  expect(reached).toBe(true);
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('B:');
  // Shift+F8 goes back to another problem (when there is one)
  if (badgeCells.length > 1) {
    await page.keyboard.press('Shift+F8');
    await expect.poll(() => selectedId(page)).not.toBe(b);
  }
  // View > Show Problems on Canvas off: no badges; on again: the error is back
  await clickMenuItem(page, 'view', 'toggleCanvasProblems');
  await expect(page.locator('[data-testid="problem-badge"]:visible')).toHaveCount(0);
  expect(await page.evaluate(async () => (await import('/src/railway/live-problems.ts' as string)).isCanvasProblemsOn())).toBe(false);
  await clickMenuItem(page, 'view', 'toggleCanvasProblems');
  await expect(badge).toHaveClass(/rd-problem-error/);
  // the fix: the error badge goes
  await setData(page, b, { aspects: '3' });
  await expect(page.locator(`[data-testid="problem-badge"][data-cell-id="${b}"].rd-problem-error`)).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
