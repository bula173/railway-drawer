/**
 * @file scenario-from-description.spec.ts
 * @brief Extras > Scenario from Description… end to end, offline (Anthropic Messages API mocked with
 *        page.route, no real key): a pasted Polish description -> mocked tool calls draw the layout
 *        (Railway Script with signals, balise groups, RBC, train) in a new tab and build a 3-step
 *        scenario with states and the ETCS overlay -> the dialog closes, the scenario view plays step
 *        1, the notification's Undo removes the whole run. Also: progress log while running, Cancel,
 *        no provider (explains, opens the AI tab), the Scenarios panel entry. Light and dark
 *        screenshots (SFD_SHOT_DIR, default: the test output folder). Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { sseBody } from '../../src/ai/__tests__/sse';
import type { FakeReply } from '../../src/ai/__tests__/sse';
import { DESCRIPTION_EXAMPLE, TRANSITION_SCRIPT } from '../../src/ai/skills/skills-description';
import { clickMenuItem } from './menu-helpers';

const KEY = 'sk-ant-e2e-fake-key-0123456789abcdef';
const SCN = 'TR1 stacja A - L1/L2';
type Theme = 'light' | 'dark';

interface Mock {
  bodies: Array<Record<string, unknown>>;
  /** Releases the reply held by `holdAt` (index into the replies). */
  release(): void;
}

async function mockAnthropic(page: Page, replies: FakeReply[], holdAt = -1): Promise<Mock> {
  const bodies: Array<Record<string, unknown>> = [];
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const index = bodies.length;
    bodies.push(req.postDataJSON() as Record<string, unknown>);
    if (index === holdAt) await held;
    const reply = replies[index];
    if (!reply) return route.fulfill({ status: 500, headers: { ...cors, 'content-type': 'application/json' }, body: '{"type":"error","error":{"type":"api_error","message":"no reply scripted"}}' }).catch(() => undefined);
    // the page may have aborted the request meanwhile (Cancel)
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sseBody(reply) }).catch(() => undefined);
  });
  return { bodies, release: () => release() };
}

async function openApp(page: Page, theme: Theme, withKey: boolean): Promise<void> {
  await page.goto('/');
  await page.evaluate(
    async ({ t, key }) => {
      localStorage.clear();
      localStorage.setItem('rd.theme', t);
      if (key) {
        const s = await import('/src/ai/chat/settings.ts' as string);
        s.writeSettings(s.withProvider(s.defaultSettings(), 'anthropic', { apiKey: key }));
      }
    },
    { t: theme, key: withKey ? KEY : '' }
  );
  await page.reload();
  await page.locator('#graph-container').waitFor();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function openDialog(page: Page): Promise<void> {
  await clickMenuItem(page, 'extras', 'scenarioFromDescription');
  await expect(page.getByTestId('scenario-from-description')).toBeVisible();
}

function shotDir(): string {
  return process.env.SFD_SHOT_DIR ?? test.info().outputPath();
}

/** Scenario names / steps of the active tab (read from the app). */
async function scenarios(page: Page): Promise<Array<{ name: string; steps: Array<{ name: string; occupied: number; overlay: boolean; xml: string }> }>> {
  return page.evaluate(async () => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    return tab.document.scenarios.list().map((s: { name: string; steps: Array<{ name: string; xml: string }> }) => ({
      name: s.name,
      steps: s.steps.map((st) => ({ name: st.name, occupied: (st.xml.match(/rdState="occupied"/g) ?? []).length, overlay: st.xml.includes('rd-etcs-overlay'), xml: st.xml })),
    }));
  });
}

const step = (n: number, name: string, states: Array<Record<string, unknown>>, etcs: Record<string, unknown>, text: string): FakeReply => ({
  blocks: [
    { type: 'tool_use', id: `toolu_s${n}a`, name: 'set_states', input: { items: states } },
    { type: 'tool_use', id: `toolu_s${n}b`, name: 'show_etcs_state', input: { train: 'TR1', ...etcs } },
    { type: 'tool_use', id: `toolu_s${n}c`, name: 'add_scenario_step', input: { scenario: SCN, name, text, uml: '@startuml\nparticipant "TR1 (OBU)" as T\nparticipant RBC1 as R\nT -> R: M136 Position report\n@enduml' } },
  ],
});

const happyReplies = (): FakeReply[] => [
  { blocks: [{ type: 'text', text: 'Szukam szablonu.' }, { type: 'tool_use', id: 'toolu_1', name: 'list_templates', input: { query: 'przejście poziomu L1 L2', limit: 5 } }] },
  { blocks: [{ type: 'text', text: 'Rysuję układ.' }, { type: 'tool_use', id: 'toolu_2', name: 'apply_railway_script', input: { data: TRANSITION_SCRIPT } }] },
  { blocks: [{ type: 'tool_use', id: 'toolu_3', name: 'create_scenario', input: { name: SCN, description: DESCRIPTION_EXAMPLE } }] },
  step(1, '1 Start w SR', [{ id: 'TR1', at: 10.4 }, { id: 'TSA', state: 'occupied' }], { mode: 'SR', level: '1', confidence: false, message: 'Start w SR' }, 'TR1 rusza ze stacji A.\n\n**Expected:** TSA zajęty.'),
  step(2, '2 Mija BG1', [{ id: 'TR1', at: 10.8 }, { id: 'TS0', state: 'occupied' }, { id: 'TSA', state: '' }], { mode: 'SR', level: '1', message: 'LRBG BG1' }, '**Expected:** LRBG = BG1.'),
  {
    blocks: [
      { type: 'tool_use', id: 'toolu_r1', name: 'routes', input: { action: 'set', id: 'R1' } },
      ...step(3, '3 MA do S4, L2 od km 12.3', [{ id: 'TR1', at: 12.4 }, { id: 'TS1', state: 'occupied' }, { id: 'TS0', state: '' }], { routes: ['R1'], mode: 'FS', level: '2', speedKmh: 100, message: 'MA do S4; poziom 2' }, '**Expected:** EoA S4, L2.').blocks,
    ],
  },
  {
    blocks: [
      { type: 'tool_use', id: 'toolu_c1', name: 'check_drawing', input: {} },
      { type: 'tool_use', id: 'toolu_c2', name: 'check_layout', input: {} },
    ],
  },
  { blocks: [{ type: 'tool_use', id: 'toolu_v', name: 'view_scenario', input: { scenario: SCN, step: 1 } }] },
  { blocks: [{ type: 'text', text: `Gotowe: scenariusz **${SCN}** z 3 krokami.` }] },
];

test.describe('Scenario from Description', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme}: a pasted description is drawn in a new tab and plays as a scenario; Undo removes the run`, async ({ page }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      const mock = await mockAnthropic(page, happyReplies(), 4);
      await openApp(page, theme, true);
      const tabsBefore = await page.locator('#tabs-container .tab-button').count();
      await openDialog(page);
      const dialog = page.getByTestId('scenario-from-description');
      await expect(dialog.getByTestId('sfd-no-provider')).toBeHidden();
      await expect(dialog).toContainText('Anthropic');
      await dialog.getByTestId('sfd-text').fill(DESCRIPTION_EXAMPLE);
      await dialog.getByTestId('sfd-language').selectOption('pl');
      await page.screenshot({ path: `${shotDir()}/${theme}-sfd-dialog.png` });
      await dialog.getByTestId('sfd-draw').click();

      // progress: the tool log grows while the run is held at step 2
      const log = dialog.getByTestId('sfd-log');
      await expect(log.locator('.rd-sfd-tool[data-tool="add_scenario_step"]')).toHaveCount(1, { timeout: 30_000 });
      await expect(log.locator('.rd-sfd-tool[data-tool="apply_railway_script"]')).toHaveAttribute('data-status', 'ok');
      await expect(dialog.getByTestId('sfd-cancel')).toHaveText('Cancel');
      await expect(dialog.getByTestId('sfd-text')).toBeDisabled();
      await page.screenshot({ path: `${shotDir()}/${theme}-sfd-progress.png` });
      mock.release();

      // done: the dialog closes, the scenario view plays step 1 in the new tab
      await expect(dialog).toHaveCount(0, { timeout: 30_000 });
      await expect(page.locator('#tabs-container .tab-button')).toHaveCount(tabsBefore + 1);
      const banner = page.locator('.rd-scn-banner-title');
      await expect(banner).toContainText(`${SCN} — step`);
      await expect(page.locator('.rd-scn-play-btn')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.notification', { hasText: `Scenario "${SCN}" (3 steps) is playing in a new tab.` })).toBeVisible();
      await page.screenshot({ path: `${shotDir()}/${theme}-sfd-playing.png` });

      const list = await scenarios(page);
      expect(list.map((s) => s.name)).toEqual([SCN]);
      expect(list[0].steps.map((s) => s.name)).toEqual(['1 Start w SR', '2 Mija BG1', '3 MA do S4, L2 od km 12.3']);
      expect(list[0].steps.map((s) => s.occupied)).toEqual([1, 1, 1]);
      expect(list[0].steps.every((s) => s.overlay)).toBe(true);
      expect(list[0].steps[0].xml).toContain('Start w SR');
      expect(list[0].steps[2].xml).toContain('MA do S4; poziom 2');
      // the request: dedicated system prompt + the description, the key only in the header
      expect(JSON.stringify(mock.bodies[0].system)).toContain('scenario-from-description');
      expect(JSON.stringify(mock.bodies[0].messages)).toContain(DESCRIPTION_EXAMPLE);
      expect(JSON.stringify(mock.bodies[0].messages)).toContain('Polish');
      expect(JSON.stringify(mock.bodies)).not.toContain(KEY);

      // one Undo for the whole run: scenario and layout gone, view closed
      await page.locator('.notification', { hasText: SCN }).locator('.notification-action').click();
      await expect(page.getByTestId('scenario-view')).toBeHidden();
      expect(await scenarios(page)).toEqual([]);
      const cells = await page.evaluate(async () => {
        const registry = await import('/src/services/service-registry.ts' as string);
        return (registry.ServiceRegistry.getTabManager().getActiveTab().document.serializeToXml() as string).includes('rdId="BG1"');
      });
      expect(cells).toBe(false);
      expect(pageErrors).toEqual([]);
    });
  }

  test('Cancel stops a running request; the dialog stays usable', async ({ page }) => {
    test.setTimeout(60_000);
    const mock = await mockAnthropic(page, happyReplies(), 1);
    await openApp(page, 'light', true);
    await openDialog(page);
    const dialog = page.getByTestId('scenario-from-description');
    await dialog.getByTestId('sfd-example').click();
    await dialog.getByTestId('sfd-new-tab').uncheck();
    await dialog.getByTestId('sfd-draw').click();
    await expect(dialog.getByTestId('sfd-log').locator('.rd-sfd-tool[data-tool="list_templates"]')).toHaveAttribute('data-status', 'ok', { timeout: 30_000 });
    await expect.poll(() => mock.bodies.length).toBe(2);
    await dialog.getByTestId('sfd-cancel').click();
    await expect(dialog.getByTestId('sfd-status')).toHaveText('Cancelled.');
    await expect(dialog.getByTestId('sfd-cancel')).toHaveText('Close');
    await expect(dialog.getByTestId('sfd-draw')).toBeEnabled();
    await expect(dialog.getByTestId('sfd-undo')).toBeHidden();
    mock.release();
    await dialog.getByTestId('sfd-cancel').click();
    await expect(dialog).toHaveCount(0);
    expect(await scenarios(page)).toEqual([]);
  });

  test('no AI provider: the dialog explains it and opens the AI tab; the Scenarios panel has the entry', async ({ page }) => {
    await openApp(page, 'light', false);
    await page.locator('[data-right-panel="scenarios"]').click();
    await page.locator('#scenarios-panel .rd-scn-from-description').click();
    const dialog = page.getByTestId('scenario-from-description');
    await expect(dialog.getByTestId('sfd-no-provider')).toContainText('No AI provider is ready: add your API key in the AI tab');
    await expect(dialog.getByTestId('sfd-draw')).toBeDisabled();
    await dialog.getByTestId('sfd-open-ai').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('ai-panel')).toBeVisible();
    await expect(page.getByTestId('ai-key-hint')).toBeVisible();
  });
});
