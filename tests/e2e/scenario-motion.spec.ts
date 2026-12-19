/**
 * @file scenario-motion.spec.ts
 * @brief Scenario view motion on a SUBSET-026 template (5.x Entry into Full Supervision): the UML messages of
 *        a step play one by one in the side panel and run on the drawing between the systems (Interlocking ->
 *        RBC1 along the RBC–IXL line, RBC1 -> TR1 along the radio link), the train and the ETCS overlay glide
 *        to the next step (the braking curve starts at the train front), and "Animate" off shows the steps at
 *        once (remembered).
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openLeftTab } from './menu-helpers';

async function openTemplate(page: Page, name: RegExp): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
  await openLeftTab(page, 'templates');
  const tile = page.locator('#templates-panel [data-section="builtin-1"] .rd-tpl-tile').filter({ has: page.locator('.rd-tpl-name', { hasText: name }) });
  await tile.click();
  await page.locator('.rd-tpl-popover [data-action="open"]').click();
}

async function present(page: Page): Promise<void> {
  await page.locator('[data-right-panel="scenarios"]').click();
  await page.locator('.rd-scn-play').first().click();
  await expect(page.getByTestId('scenario-view')).toBeVisible();
}

test.describe('scenario view motion', () => {
  test('UML messages play one by one, also on the drawing; the next step glides; Animate off shows it at once', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await openTemplate(page, /Entry into Full Supervision$/);
    await present(page);
    const view = page.getByTestId('scenario-view');
    const banner = page.locator('.rd-scn-banner-title');
    await expect(banner).toContainText('step 1/4');
    await expect(page.locator('.rd-scn-animate')).toBeChecked();

    // step 1: one message (TR1 -> RBC1), played in the panel and on the drawing
    const uml = page.locator('.rd-scn-side-uml');
    await expect(uml.locator('g.rd-uml-msg')).toHaveCount(1);
    await expect(view).toHaveAttribute('data-playing-messages', 'true');
    await expect(page.locator('g.rd-scn-msg-overlay[data-message*="M136"] circle.rd-scn-msg-dot')).toHaveCount(1);
    // a radio message (from the train): dashed, with waves; the ERTMS message name under the text
    const radio = page.locator('g.rd-scn-msg-overlay[data-message*="M136"]');
    await expect(radio).toHaveAttribute('data-link', 'radio');
    await expect(radio.locator('circle.rd-scn-msg-wave')).toHaveCount(2);
    await expect(radio.locator('text.rd-scn-msg-note')).toHaveText('Train Position Report');
    await expect(view).not.toHaveAttribute('data-playing-messages', 'true', { timeout: 5000 });
    await expect(page.locator('g.rd-scn-msg-overlay circle')).toHaveCount(0);

    // step 2: the interlocking tells the RBC, then the RBC sends the MA: two messages one after the other
    await page.locator('.rd-scn-next').click();
    await expect(banner).toContainText('step 2/4');
    await expect(uml.locator('g.rd-uml-msg')).toHaveCount(2);
    await expect(uml.locator('g.rd-uml-msg-pending')).toHaveCount(1);
    await expect(page.locator('g.rd-scn-msg-overlay[data-message="routes R1, R2 set"][data-link="wired"]')).toHaveCount(1);
    await expect(page.locator('g.rd-scn-msg-overlay[data-message="routes R1, R2 set"] text.rd-scn-msg-note')).toHaveCount(0);
    await expect(page.locator('g.rd-scn-msg-overlay[data-message^="M3 MA"]')).toHaveCount(1, { timeout: 5000 });
    await expect(page.locator('g.rd-scn-msg-overlay[data-message^="M3 MA"]')).toHaveAttribute(
      'data-ertms',
      'Movement Authority · P15 Level 2/3 Movement Authority · P21 Gradient Profile · P27 International Static Speed Profile'
    );
    await expect(uml.locator('g.rd-uml-msg-pending')).toHaveCount(0);
    await expect(view).not.toHaveAttribute('data-playing-messages', 'true', { timeout: 5000 });

    // step 3 -> 4: the train runs on; the move takes a while, then ends on the step's drawing
    await page.locator('.rd-scn-next').click();
    await expect(banner).toContainText('step 3/4');
    await expect(view).not.toHaveAttribute('data-playing-messages', 'true', { timeout: 5000 });
    await page.locator('.rd-scn-next').click();
    await expect(view).toHaveAttribute('data-step-moving', 'true');
    // the train, its radio link end, the overlay's front, MA arrow, curves, texts, …
    expect(Number(await view.getAttribute('data-moved-cells'))).toBeGreaterThan(5);
    await expect(view).not.toHaveAttribute('data-step-moving', 'true', { timeout: 3000 });

    // Animate off: no move, no messages; remembered over a reload
    await page.locator('.rd-scn-animate').uncheck();
    await page.locator('.rd-scn-prev').click();
    await expect(banner).toContainText('step 3/4');
    await expect(view).not.toHaveAttribute('data-step-moving', 'true');
    await expect(view).not.toHaveAttribute('data-playing-messages', 'true');
    await expect(uml.locator('g.rd-uml-msg-pending')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('rd.scenario.animate'))).toBe('0');
    expect(pageErrors).toEqual([]);
  });
});
