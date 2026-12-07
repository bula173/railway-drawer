/**
 * @file theme-contrast.spec.ts
 * @brief Light and dark theme of the main editor chrome: every visible text-bearing element of
 *        every major surface must have a WCAG 2.x contrast ratio of at least 4.5 between its
 *        computed text color and its effective background (3 for large text and for symbol-only
 *        "icon" text; disabled controls are exempt).
 *
 * The effective background is found by walking up the ancestors and alpha-compositing their
 * background colors until an opaque one is reached. Diagram content (the tab graphs, palette /
 * template / step thumbnails, SVG) is not app chrome and is skipped: cells keep their own styles.
 *
 * The theme is set both ways the app supports: localStorage `rd.theme` before load (with the
 * opposite system preference emulated, so the explicit choice must win) and View > Dark Mode at
 * runtime. Screenshots of both themes go to test-results/theme-contrast/.
 *
 * A second test per theme covers the railway / scenario-document / remote-file features: the
 * Route tool floating panel, the Route Table / Interlocking dialog (all tabs) Rule settings and the ETCS data editor (packets with recompute badges, a mismatch and errors; telegrams) (a small layout loaded into
 * the tab), the scenario view with "Show changes" (legend, Changes list) and autoplay running,
 * the scenario PDF export options dialog, the test specification and design report dialogs, and the remote status menu + Reload confirm dialog
 * (the dev-only fake provider, localStorage `rd.fakeRemote`, like remote-persist.spec.ts).
 *
 * A third test per theme covers the left-panel tab "Railway Script": an example with an error and
 * a warning (problem list, gutter line numbers, inline marks), the conflict banner (the drawing
 * edited while the text has errors) and the toolbar (Apply, Auto-apply, Examples, From drawing).
 * The marks lie on a text-transparent mirror of the textarea (`data-contrast-skip`, see
 * auditInPage); their underline and the editor text over them are checked instead (MarkCheck).
 *
 * A fourth test per theme covers Railway > Renumber Objects… (conventions and the filled preview) and the
 * live problem badges on the canvas (an error badge with its outline, the hover popup with the message).
 * A fifth test per theme covers Extras > Scenario from Description… (the no-provider notice; a run
 * against a mocked AI API with ok / error tool lines, the error status and the reply).
 * Runs on any port.
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { sseBody } from '../../src/ai/__tests__/sse';
import { clickMenuItem, openLeftTab, revealMenuItem } from './menu-helpers';

type Theme = 'light' | 'dark';

interface Offender {
  surface: string;
  selector: string;
  text: string;
  color: string;
  background: string;
  ratio: number;
  required: number;
}

const SHOT_DIR = 'test-results/theme-contrast';
const HEXAGON = '#drawio-palette-container section[data-palette-id="general"] .rd-dp-item[title="Hexagon"]';
const ERTMS_SIGNAL = '#drawio-palette-container section[data-palette-id="ertms"] .rd-dp-item[title="Signal Left 3"]';

/**
 * Inline marks drawn on a text-transparent mirror layer under an editor (Railway Script): the
 * mark's underline must have >= 3:1 against the editor background and against the mark's own
 * background (it is the visible indicator; the tinted background alone is not), and the editor's
 * text (`textFrom`, drawn on top of the mark) >= 4.5:1 against the mark's background.
 */
interface MarkCheck {
  marks: string;
  textFrom: string;
}

/**
 * Runs in the page: contrast offenders inside the elements matched by `roots`, plus `marks`.
 *
 * `[data-contrast-skip]` (only the Railway Script editor's highlight mirror, script-ui.ts): text
 * inside it is skipped only while its computed color is fully transparent (the mirror's glyphs are
 * never painted; the textarea on top paints the text and is audited); anything opaque in it is
 * still audited. Its marks are covered by `marks`.
 */
function auditInPage({ roots: rootSelectors, marks = [] }: { roots: string[]; marks?: MarkCheck[] }): Omit<Offender, 'surface'>[] {
  interface Rgba { r: number; g: number; b: number; a: number }
  const parse = (value: string): Rgba | null => {
    const m = /rgba?\(([^)]+)\)/.exec(value);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top: Rgba, bottom: Rgba): Rgba => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });
  const lum = (c: Rgba): number => {
    const ch = (v: number): number => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
  };
  const ratioOf = (a: Rgba, b: Rgba): number => {
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const hex = (c: Rgba): string =>
    '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

  /** Effective background: ancestors' backgrounds composited until an opaque one; null = image. */
  const effectiveBackground = (el: Element): Rgba | null => {
    const layers: Rgba[] = [];
    for (let n: Element | null = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && n !== document.documentElement) return null;
      const bg = parse(cs.backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 1) break;
      }
    }
    let result: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) result = over(layers[i], result);
    return result;
  };

  const SKIP = [
    '#graph-container > div[id^="graph-tab-"]',
    '.rd-scn-view-host',
    '.rd-dp-thumb',
    '.rd-tpl-thumb',
    '.rd-scn-thumb',
    'svg',
    'canvas',
    'option',
  ].join(',');
  const PICTO_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}️‍\s]+$/u;
  const TEXT_INPUT = /^(text|number|search|email|url|tel|password|)$/;

  const describe = (el: Element): string => {
    const parts: string[] = [];
    for (let n: Element | null = el; n && parts.length < 4 && n !== document.body; n = n.parentElement) {
      let part = n.tagName.toLowerCase();
      if (n.id) {
        parts.unshift(`${part}#${n.id}`);
        break;
      }
      const cls = Array.from(n.classList).slice(0, 2);
      if (cls.length) part += '.' + cls.join('.');
      for (const attr of ['data-action', 'data-tab', 'data-menu', 'name', 'type']) {
        const v = n.getAttribute(attr);
        if (v) {
          part += `[${attr}="${v}"]`;
          break;
        }
      }
      parts.unshift(part);
    }
    return parts.join(' > ');
  };

  const textOf = (el: Element): string => {
    if (el instanceof HTMLInputElement) return TEXT_INPUT.test(el.type) ? el.value : '';
    if (el instanceof HTMLTextAreaElement) return el.value;
    if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.textContent ?? '';
    let text = '';
    for (const child of Array.from(el.childNodes)) if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? '';
    return text;
  };

  const out: Omit<Offender, 'surface'>[] = [];
  const seen = new Set<Element>();
  for (const rootSelector of rootSelectors) {
    for (const root of Array.from(document.querySelectorAll(rootSelector))) {
      for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (el.closest(SKIP)) continue;
        const text = textOf(el).replace(/\s+/g, ' ').trim();
        if (!text || PICTO_ONLY.test(text)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) continue;
        const visible = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility?.({
          checkOpacity: true,
          checkVisibilityCSS: true,
        });
        if (visible === false) continue;
        if (el.closest(':disabled, [aria-disabled="true"], .disabled, [inert]')) continue;

        const cs = getComputedStyle(el);
        const bg = effectiveBackground(el);
        const fgRaw = parse(cs.color);
        if (!bg || !fgRaw) continue;
        if (fgRaw.a === 0 && el.closest('[data-contrast-skip]')) continue;
        let opacity = 1;
        for (let n: Element | null = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity || 1);
        const fg = over({ ...fgRaw, a: fgRaw.a * opacity }, bg);

        const size = parseFloat(cs.fontSize);
        const weight = Number(cs.fontWeight) || 400;
        const large = size >= 24 || (size >= 18.66 && weight >= 700);
        const symbolOnly = !/[\p{L}\p{N}]/u.test(text);
        const required = large || symbolOnly ? 3 : 4.5;
        const ratio = ratioOf(fg, bg);
        if (ratio + 1e-6 < required) {
          out.push({
            selector: describe(el),
            text: text.slice(0, 40),
            color: hex(fg),
            background: hex(bg),
            ratio: Math.round(ratio * 100) / 100,
            required,
          });
        }
      }
    }
  }

  for (const { marks: markSelector, textFrom } of marks) {
    const textEl = document.querySelector(textFrom);
    const textColor = textEl ? parse(getComputedStyle(textEl).color) : null;
    for (const mark of Array.from(document.querySelectorAll(markSelector))) {
      const rect = mark.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1 || !mark.parentElement) continue;
      const cs = getComputedStyle(mark);
      const markBg = effectiveBackground(mark);
      const editorBg = effectiveBackground(mark.parentElement);
      const deco = parse(cs.textDecorationColor);
      if (!markBg || !editorBg) continue;
      const push = (what: string, fg: Rgba, bg: Rgba, required: number): void => {
        const ratio = ratioOf(fg, bg);
        if (ratio + 1e-6 < required) {
          out.push({ selector: `${describe(mark)} (${what})`, text: (mark.textContent ?? '').slice(0, 40), color: hex(fg), background: hex(bg), ratio: Math.round(ratio * 100) / 100, required });
        }
      };
      if (!cs.textDecorationLine.includes('underline') || !deco || deco.a === 0) {
        out.push({ selector: `${describe(mark)} (no underline)`, text: (mark.textContent ?? '').slice(0, 40), color: cs.textDecorationColor, background: hex(markBg), ratio: 0, required: 3 });
        continue;
      }
      push('underline on editor', over(deco, editorBg), editorBg, 3);
      push('underline on mark', over(deco, markBg), markBg, 3);
      if (!textColor) out.push({ selector: `${textFrom} (missing)`, text: '', color: '', background: '', ratio: 0, required: 4.5 });
      else push('editor text on mark', over(textColor, markBg), markBg, 4.5);
    }
  }
  return out;
}

class Auditor {
  readonly offenders: Offender[] = [];
  readonly surfaces: string[] = [];
  constructor(private readonly page: Page, private readonly theme: Theme) {}

  async check(surface: string, ...roots: string[]): Promise<void> {
    await this.checkWith(surface, { roots });
  }

  /** check() with inline-mark checks (see MarkCheck). */
  async checkWith(surface: string, opts: { roots: string[]; marks?: MarkCheck[] }): Promise<void> {
    // Let transitions (hover backgrounds, slide-ins) settle
    await this.page.waitForTimeout(350);
    const found = await this.page.evaluate(auditInPage, { roots: opts.roots.length ? opts.roots : ['#app-container'], marks: opts.marks ?? [] });
    this.surfaces.push(surface);
    for (const o of found) this.offenders.push({ surface: `${this.theme}: ${surface}`, ...o });
  }

  async shot(name: string): Promise<void> {
    await this.page.screenshot({ path: `${SHOT_DIR}/${this.theme}-${name}.png` });
  }

  report(): string {
    return this.offenders
      .map((o) => `${o.surface} | ${o.selector} | "${o.text}" | ${o.color} on ${o.background} = ${o.ratio} (< ${o.required})`)
      .join('\n');
  }
}

async function openApp(page: Page, theme: Theme): Promise<void> {
  // The opposite system preference: the stored choice must win over prefers-color-scheme
  await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
  await page.goto('/');
  await page.evaluate((t) => {
    localStorage.clear();
    localStorage.setItem('rd.theme', t);
  }, theme);
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.locator(HEXAGON).waitFor();
}

async function openMenu(page: Page, menu: string): Promise<void> {
  await page.locator(`.menu-item[data-menu="${menu}"]`).click();
  await expect(page.locator(`.menu-dropdown[data-menu="${menu}"]`)).toBeVisible();
}

async function closeMenus(page: Page): Promise<void> {
  await page.locator('.status-bar').click({ position: { x: 4, y: 4 } });
  await expect(page.locator('.menu-dropdown:visible')).toHaveCount(0);
}

async function fillTemplateDialog(page: Page, name: string): Promise<void> {
  const dialog = page.locator('.rd-tpl-modal');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[name="template-name"]').fill(name);
  await dialog.locator('.rd-tpl-btn-primary').click();
  await expect(dialog).toHaveCount(0);
}

async function auditAllSurfaces(page: Page, a: Auditor): Promise<void> {
  // Start card (not shown to automated browsers unless forced) and the narrow-screen banner
  await page.evaluate(() => localStorage.setItem('rd.startCard.force', '1'));
  await page.reload();
  await expect(page.locator('.rd-start-card')).toBeVisible();
  await a.check('start card', '.rd-start-card');
  await a.shot('start-card');
  await page.evaluate(() => localStorage.removeItem('rd.startCard.force'));
  await page.keyboard.press('Escape');
  await expect(page.locator('.rd-start-card')).toBeHidden();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.rd-narrow-banner')).toBeVisible();
  await a.check('narrow-screen banner', '.rd-narrow-banner');
  await a.shot('narrow-banner');
  if (viewport) await page.setViewportSize(viewport);
  await expect(page.locator('.rd-narrow-banner')).toBeHidden();

  await a.check('main window (Shapes tab, nothing selected)');
  await a.shot('main');

  // Menus
  for (const menu of ['file', 'edit', 'view', 'arrange', 'railway', 'extras', 'help']) {
    await openMenu(page, menu);
    if (menu === 'file') {
      await page.locator('.menu-submenu[data-submenu="import"] > .menu-submenu-title').hover();
      await a.check('File menu + Import submenu', '.menu-dropdown[data-menu="file"]');
      await page.locator('.menu-submenu[data-submenu="export"] > .menu-submenu-title').hover();
      await page.locator('.menu-submenu[data-submenu="export-railway-data"] > .menu-submenu-title').hover();
      await expect(page.locator('[data-action="exportRailway:xlsx"]')).toBeVisible();
      await a.check('File menu + Export > Railway Data submenus', '.menu-dropdown[data-menu="file"]');
      await a.shot('menu-file');
      await page.locator('.menu-submenu[data-submenu="export-scenario"] > .menu-submenu-title').hover();
      await expect(page.locator('[data-action="exportScenarioPdf"]')).toBeVisible();
      await a.check('File menu + Export > Scenario submenus', '.menu-dropdown[data-menu="file"]');
    } else if (menu === 'railway') {
      await a.check('Railway menu', '.menu-dropdown[data-menu="railway"]');
      await a.shot('menu-railway');
    } else {
      await a.check(`${menu} menu`, `.menu-dropdown[data-menu="${menu}"]`);
    }
    await closeMenus(page);
  }

  // Canvas properties (click on the empty canvas)
  await page.locator('#graph-container').click({ position: { x: 20, y: 20 } });
  await a.check('Properties: canvas', '#rightpanel-container');

  // Properties of a selected shape: Text / Style / Arrange
  await page.locator(HEXAGON).click({ modifiers: ['Alt'] }); // Alt: not placed next to / connected to the selection
  await expect(page.locator('#prop-editor')).toBeVisible();
  await page.locator('.prop-tab[data-tab="text"]').click();
  await a.check('Properties: Text tab', '#rightpanel-container');
  await a.shot('properties-text');
  await page.locator('.prop-tab[data-tab="style"]').click();
  await a.check('Properties: Style tab', '#rightpanel-container');
  await a.shot('properties-style');
  await page.locator('.prop-tab[data-tab="arrange"]').click();
  await a.check('Properties: Arrange tab', '#rightpanel-container');

  // Context menu on the selected shape
  const box = await page.locator('#graph-container').boundingBox();
  if (!box) throw new Error('no graph container');
  await page.locator('#graph-container').click({ button: 'right', position: { x: box.width / 2, y: box.height / 2 } });
  await expect(page.locator('#context-menu')).toBeVisible();
  await page.locator('#context-menu [data-action="copy"]').hover();
  await a.check('context menu', '#context-menu');
  await a.shot('context-menu');
  await page.keyboard.press('Escape');
  await page.locator('.status-bar').click({ position: { x: 4, y: 4 } });

  // Left panel tabs
  await openLeftTab(page, 'templates');
  await page.locator('#templates-panel .rd-tpl-tile').first().waitFor();
  await a.check('left: Templates tab', '#leftpanel-container');
  await openLeftTab(page, 'layers');
  await a.check('left: Layers tab', '#leftpanel-container');
  // The compact tab strip (inactive tabs as icons) fits the default panel; a narrow panel (keyboard resize) puts
  // the rest behind the » overflow menu. Then the toolbar's Align / distribute dropdown
  await expect(page.locator('.left-panel-tabbar.rd-tabs-compact')).toBeVisible();
  await a.check('left: compact tab strip', '.left-panel-tabbar');
  const leftHandle = page.locator('#leftpanel-container > .panel-resize-handle');
  await leftHandle.focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.locator('.left-panel-tab-more').click();
  await expect(page.locator('.left-panel-overflow-menu')).toBeVisible();
  await a.check('left: tab overflow (») menu', '#leftpanel-container');
  await a.shot('tab-overflow');
  await page.keyboard.press('Escape');
  await leftHandle.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.locator('#btn-align').click();
  await expect(page.locator('#align-menu')).toBeVisible();
  await page.locator('#btn-align-middle').hover();
  await a.check('toolbar: Align / distribute dropdown', '#align-menu', '#toolbar-container');
  await a.shot('align-menu');
  await page.keyboard.press('Escape');
  await expect(page.locator('#align-menu')).toBeHidden();
  await openLeftTab(page, 'plantuml');
  await a.check('left: PlantUML tab', '#leftpanel-container');
  await a.shot('plantuml');
  await openMenu(page, 'view');
  await page.locator('[data-action="toggleErtmsTab"]').click();
  await page.locator('#ertms-panel .rd-dp-item').first().waitFor();
  await a.check('left: ERTMS tab', '#leftpanel-container');
  await openLeftTab(page, 'shapes');

  // Right panel: Data (railway object selected), Checks, Scenarios
  await page.locator(ERTMS_SIGNAL).click();
  await page.locator('[data-right-panel="data"]').click();
  await expect(page.locator('#railway-data-panel')).toBeVisible();
  await a.check('right: Data panel (signal selected)', '#rightpanel-container');
  await a.shot('data');
  await page.locator('[data-right-panel="checks"]').click();
  await page.locator('#railway-checks-panel button', { hasText: 'Run checks' }).click();
  await a.check('right: Checks panel', '#rightpanel-container');
  await page.locator('[data-right-panel="scenarios"]').click();
  await a.check('right: Scenarios panel (empty)', '#rightpanel-container');

  // Scenario + step editor
  await page.locator('#scenarios-panel .rd-scn-new').click();
  await a.check('scenario name dialog', '.rd-tpl-modal');
  await fillTemplateDialog(page, 'Wjazd pociągu');
  await page.locator('#scenarios-panel .rd-scn-add-step-details').click();
  const editor = page.locator('.rd-scn-editor');
  await expect(editor).toBeVisible();
  await editor.locator('input[name="template-name"]').fill('Krok 1');
  await editor.locator('textarea[name="step-uml"]').fill('@startuml\nAlice -> Bob: MA request\nnote right: km 12+345\n@enduml');
  await editor.locator('textarea[name="step-text"]').fill('# Krok 1\n\n- **Signal** S1 `red`\n- [x] done\n\n> quote');
  await page.waitForTimeout(500);
  await a.check('scenario step editor', '.rd-scn-editor');
  await a.shot('step-editor');
  await editor.locator('.rd-tpl-btn-primary').click();
  await expect(editor).toHaveCount(0);
  await page.locator('#scenarios-panel .rd-scn-toggle').first().click().catch(() => undefined);
  await a.check('right: Scenarios panel (1 scenario, 1 step)', '#rightpanel-container');
  // one-click "+ Add step": inline name editor, then the row's optional details (ux batch 3)
  if (!(await page.locator('#scenarios-panel .rd-scn-add-step').isVisible())) await page.locator('#scenarios-panel .rd-scn-toggle').first().click();
  await page.locator('#scenarios-panel .rd-scn-add-step').click();
  await expect(page.getByTestId('scenario-step-name-input')).toBeFocused();
  await a.check('scenario step: inline name editor', '#scenarios-panel .rd-scn-steps');
  await page.keyboard.press('Enter');
  await page.locator('#scenarios-panel .rd-scn-step-details-toggle').last().click();
  await expect(page.getByTestId('scenario-step-details')).toBeVisible();
  await a.check('scenario step: inline details', '#scenarios-panel .rd-scn-step-details');
  await a.shot('step-inline');
  await page.locator('#scenarios-panel .rd-scn-step-details-toggle').last().click();
  // the scenario's "⋯" action menu
  await page.locator('#scenarios-panel .rd-scn-head .rd-scn-more').first().click();
  await expect(page.locator('#scenarios-panel .rd-scn-menu:not([hidden])')).toBeVisible();
  await a.check('scenario "⋯" menu', '#scenarios-panel .rd-scn-menu:not([hidden])');
  await a.shot('scenario-menu');
  await page.keyboard.press('Escape');
  await expect(page.locator('#scenarios-panel .rd-scn-menu:not([hidden])')).toHaveCount(0);
  // the scenario row's labelled "Export ▾" button and its menu
  await a.check('scenario row (Present, Export ▾, ⋯)', '#scenarios-panel .rd-scn-head');
  await page.locator('#scenarios-panel .rd-scn-head .rd-scn-export-row').first().click();
  await expect(page.locator('#scenarios-panel .rd-scn-menu:not([hidden])')).toBeVisible();
  await a.check('scenario "Export ▾" menu', '#scenarios-panel .rd-scn-menu:not([hidden])');
  await a.shot('scenario-export-menu');
  await page.keyboard.press('Escape');
  await expect(page.locator('#scenarios-panel .rd-scn-menu:not([hidden])')).toHaveCount(0);

  // Scenario view (banner + side panel)
  await page.locator('#scenarios-panel .rd-scn-play').first().click();
  await expect(page.locator('[data-testid="scenario-view"]')).toBeVisible();
  await a.check('scenario view (banner, side panel)', '[data-testid="scenario-view"]', '.rd-scn-side');
  await a.shot('scenario-view');
  // the banner's "Export ▾" menu
  await page.locator('.rd-scn-banner .rd-scn-banner-export').click();
  await expect(page.locator('.rd-scn-banner .rd-scn-menu:not([hidden])')).toBeVisible();
  await a.check('scenario view: banner "Export ▾" menu', '.rd-scn-banner .rd-scn-menu:not([hidden])');
  await a.shot('scenario-view-export-menu');
  await page.keyboard.press('Escape');
  await expect(page.locator('.rd-scn-banner .rd-scn-menu:not([hidden])')).toHaveCount(0);
  await expect(page.locator('[data-testid="scenario-view"]')).toBeVisible();
  await page.locator('.rd-scn-exit').click();
  await expect(page.locator('[data-testid="scenario-view"]')).toBeHidden();
  // AI panel: "Connect AI API" (no key: open; provider, Test key error, Advanced) and "Connect via
  // MCP to local app" (setup script with the pairing controls); groups are opened idempotently (their
  // open state is remembered between theme passes)
  await page.locator('[data-right-panel="ai"]').click();
  await expect(page.getByTestId('ai-panel')).toBeVisible();
  const openGroup = async (id: string): Promise<void> => {
    if (!(await page.getByTestId(id).evaluate((d) => (d as HTMLDetailsElement).open))) await page.getByTestId(`${id}-summary`).click();
  };
  await openGroup('ai-api');
  await expect(page.getByTestId('ai-provider')).toBeVisible();
  await page.getByTestId('ai-api-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.getByTestId('ai-key-test').click();
  await expect(page.getByTestId('ai-key-test-result')).toHaveAttribute('data-status', 'error');
  await openGroup('ai-connect');
  await page.getByTestId('ai-setup-pair').click();
  await expect(page.getByTestId('ai-setup-script')).toBeVisible();
  await a.check('right: AI panel (Connect via MCP, Connect AI API)', '#rightpanel-container');
  await a.shot('ai-panel');
  // MCP setup script: selects, secret warning, script box, Test connection result
  await page.route('**/mcp', (route) => route.fulfill({ status: 302, headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' } }));
  await page.getByTestId('ai-setup-test').click();
  await expect(page.getByTestId('ai-setup-test-result')).toHaveAttribute('data-status', 'blocked');
  await a.check('right: AI panel, MCP setup script (warning, script, Access warning)', '[data-testid="ai-setup"]');
  await page.getByTestId('ai-setup-mode').selectOption('local');
  await expect(page.getByTestId('ai-setup-error')).toBeVisible();
  await a.check('right: AI panel, MCP setup script (local, path error)', '[data-testid="ai-setup"]');
  await a.shot('ai-setup-script');
  await page.getByTestId('ai-setup-mode').selectOption('remote');
  await page.unroute('**/mcp');
  await page.getByTestId('ai-pair-disconnect').click();
  await page.locator('[data-right-panel="properties"]').click();

  // Save as Template dialog, also with its validation error
  await openMenu(page, 'file');
  await page.locator('.menu-dropdown-item[data-action="saveAsTemplate"]').click();
  const tpl = page.locator('.rd-tpl-modal');
  await expect(tpl).toBeVisible();
  await tpl.locator('input[name="template-name"]').fill('');
  await tpl.locator('input[name="template-name"]').press('Enter');
  await expect(tpl.locator('.rd-tpl-modal-error')).toBeVisible();
  await a.check('Save as Template dialog (with error)', '.rd-tpl-modal');
  await a.shot('template-dialog');
  await page.keyboard.press('Escape');
  await expect(tpl).toHaveCount(0);

  // Share dialog
  await page.locator('#share-btn').click();
  const share = page.locator('.rd-share-modal').first();
  await expect(share).toBeVisible();
  await a.check('Share dialog', '.rd-share-modal');
  await a.shot('share');
  await page.keyboard.press('Escape');
  await expect(page.locator('.rd-share-modal')).toHaveCount(0);

  // Help > Keyboard Shortcuts
  await openMenu(page, 'help');
  await page.locator('.menu-dropdown-item[data-action="shortcuts"]').click();
  await page.waitForTimeout(200);
  const shortcutRoots = await page.evaluate(() => {
    const dialogs = Array.from(document.body.children).filter(
      (n) => n instanceof HTMLElement && n.id !== 'app-container' && getComputedStyle(n).position === 'fixed' && /Keyboard/i.test(n.textContent ?? ''),
    );
    dialogs.forEach((d, i) => d.setAttribute('data-rd-audit', `shortcuts-${i}`));
    return dialogs.length;
  });
  if (shortcutRoots > 0) await a.check('Keyboard Shortcuts dialog', '[data-rd-audit^="shortcuts-"]');
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.querySelectorAll('[data-rd-audit^="shortcuts-"]').forEach((n) => n.remove()));

  // Help > About (themed modal with the version and documentation links)
  await openMenu(page, 'help');
  await page.locator('.menu-dropdown-item[data-action="about"]').click();
  await expect(page.locator('[data-testid="about-dialog"]')).toBeVisible();
  await a.check('About dialog', '[data-testid="about-dialog"]');
  await a.shot('about');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="about-dialog"]')).toHaveCount(0);

  // File > Save As (themed modal), also with its validation error
  await openMenu(page, 'file');
  await page.locator('.menu-dropdown-item[data-action="saveAs"]').click();
  const saveAs = page.locator('[data-testid="save-as-dialog"]');
  await expect(saveAs).toBeVisible();
  await saveAs.locator('input').fill('');
  await saveAs.locator('input').press('Enter');
  await expect(saveAs.locator('.rd-tpl-modal-error')).toBeVisible();
  await a.check('Save As dialog (with error)', '[data-testid="save-as-dialog"]');
  await a.shot('save-as');
  await page.keyboard.press('Escape');
  await expect(saveAs).toHaveCount(0);

  // Toolbar / Extras dialogs: custom shape image upload, shape designer
  await page.locator('#btn-upload-image').click();
  await expect(page.locator('#image-upload-modal')).toBeVisible();
  await a.check('Upload Custom Shape Image dialog', '#image-upload-modal');
  await page.locator('#image-upload-modal button', { hasText: 'Close' }).click();
  await expect(page.locator('#image-upload-modal')).toBeHidden();
  await clickMenuItem(page, 'extras', 'designShapes');
  const designer = page.locator('.shape-designer-modal').first();
  await expect(designer).toBeVisible();
  await a.check('Shape designer', '.shape-designer-modal');
  await a.shot('shape-designer');
  await designer.locator('.designer-close').first().click();
  await expect(page.locator('.shape-designer-modal:visible')).toHaveCount(0);

  // Notifications of every type
  await page.evaluate(async () => {
    // Dev server only (like style-edit.spec.ts)
    const registry = await import('/src/services/service-registry.ts' as string);
    const n = registry.ServiceRegistry.getNotificationManager() as {
      info(m: string, o?: object): void;
      success(m: string, o?: object): void;
      warning(m: string, o?: object): void;
      error(m: string, o?: object): void;
    };
    n.info('Info notification', { duration: 0 });
    n.success('Success notification', { duration: 0 });
    n.warning('Warning notification', { duration: 0, action: { label: 'Undo', callback: () => undefined } });
    n.error('Error notification', { duration: 0 });
  });
  await expect(page.locator('.notification')).toHaveCount(4);
  await page.waitForTimeout(400);
  await a.check('notifications', '.notification-container');
  await a.shot('notifications');

  // The whole window once more (status bar, tab bar, toolbar after all the changes)
  await a.check('main window (after the tour)');
}

/** Runs `body` with the active tab's graph and tab (dev server module graph). */
async function inGraph<T>(page: Page, body: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ body, arg }) => {
      const registry = await import('/src/services/service-registry.ts' as string);
      const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
      return new Function('graph', 'tab', 'arg', body)(tab.graph, tab, arg);
    },
    { body, arg }
  ) as Promise<T>;
}

/** Clicks the center of the railway object with this rdId (like ertms-routes.spec.ts). */
async function clickRailwayObject(page: Page, rdId: string): Promise<void> {
  const p = await inGraph<{ x: number; y: number }>(
    page,
    `const cell = graph.getDefaultParent().children.find((c) => c.value && c.value.nodeType === 1 && c.value.getAttribute('rdId') === arg);
     const g = cell.geometry, s = graph.view.scale, t = graph.view.translate, c = graph.container;
     const r = c.getBoundingClientRect();
     return { x: r.left + (g.x + g.width / 2 + t.x) * s - c.scrollLeft, y: r.top + (g.y + g.height / 2 + t.y) * s - c.scrollTop };`,
    rdId
  );
  await page.mouse.click(p.x, p.y);
}

const railObj = (id: string, attrs: string, style: string, geo: string, edge = false): string =>
  `<object label="" id="${id}" ${attrs}><mxCell style="${style}" ${edge ? 'edge="1"' : 'vertex="1"'} parent="1">${geo}</mxCell></object>`;
const railLine = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const railBox = (cx: number, cy: number): string => `<mxGeometry x="${cx - 10}" y="${cy - 10}" width="20" height="20" as="geometry"/>`;
const TRACK = 'endArrow=none;html=1;strokeWidth=4;';
const SIGNAL = 'triangle;whiteSpace=wrap;html=1;fillColor=#000000;';
const BALISE_GROUP = 'rounded=1;fillColor=none;dashed=1;';
/** ETCS data of BG1: packet 5 with a hand-set D_LINK the drawing does not confirm, packet 27 without values (errors). */
const ETCS_BG1 = JSON.stringify({
  v: 1,
  header: {},
  packets: [
    { nid: 5, vars: { Q_DIR: 1, Q_SCALE: 1, D_LINK: 150, Q_NEWCOUNTRY: 0, NID_BG: 2, Q_LINKREACTION: 1, Q_LOCACC: 5, links: [] } },
    { nid: 27, vars: { Q_DIR: 1, Q_SCALE: 1 } },
  ],
}).replace(/"/g, '&quot;');
/** Two tracks, points W1, three signals (the ertms-routes.spec.ts layout), balise groups BG1 (ETCS data) and BG2. */
const RAIL_LAYOUT = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
${railObj('t1', 'rdKind="track" rdId="T1" rdKmStart="10" rdKmEnd="10.5"', TRACK, railLine(0, 100, 500, 100), true)}
${railObj('t2', 'rdKind="track" rdId="T2" rdKmStart="20" rdKmEnd="20.35"', TRACK, railLine(150, 180, 500, 180), true)}
${railObj('w1', 'rdKind="points" rdId="W1" rdPosition="normal" rdTrackId="T1"', TRACK, railLine(150, 100, 230, 180), true)}
${railObj('s1', 'rdKind="signal" rdId="S1" rdDirection="nominal" rdTrackId="T1"', SIGNAL, railBox(40, 114))}
${railObj('s2', 'rdKind="signal" rdId="S2" rdDirection="nominal" rdTrackId="T1"', SIGNAL, railBox(450, 114))}
${railObj('s3', 'rdKind="signal" rdId="S3" rdDirection="nominal" rdTrackId="T2"', SIGNAL, railBox(440, 194))}
${railObj('bg1', `rdKind="baliseGroup" rdId="BG1" rdNidBg="1" rdDirection="nominal" rdTrackId="T1" rdEtcs="${ETCS_BG1}"`, BALISE_GROUP, railBox(100, 100))}
${railObj('bg2', 'rdKind="baliseGroup" rdId="BG2" rdNidBg="2" rdDirection="nominal" rdTrackId="T1"', BALISE_GROUP, railBox(300, 100))}
</root></mxGraphModel>`;

const REMOTE_FILE = 'Station.drawio';
const REMOTE_XML =
  '<mxfile><diagram name="Station" id="page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
  '<mxCell id="2" value="Signal S1" style="rounded=0;whiteSpace=wrap;" vertex="1" parent="1">' +
  '<mxGeometry x="40" y="40" width="120" height="40" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>';

/** Like openApp, with the dev-only fake remote provider enabled and signed in. */
async function openAppWithFakeRemote(page: Page, theme: Theme): Promise<void> {
  await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
  await page.goto('/');
  await page.evaluate(
    ({ t, file, xml }) => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('rd.theme', t);
      localStorage.setItem('rd.fakeRemote', '1');
      localStorage.setItem('rd.fakeRemote.files', JSON.stringify({ [file]: { xml, version: 'v1' } }));
      sessionStorage.setItem('rd.fakeRemote.account', '1');
    },
    { t: theme, file: REMOTE_FILE, xml: REMOTE_XML }
  );
  await page.reload();
  await expect(page.locator('#tabs-container .tab-button.active')).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('#file-menu-remote-items [data-provider="fake-remote"][data-remote-action="open"]')).toHaveCount(1);
  await page.locator(HEXAGON).waitFor();
}

async function auditFeatureSurfaces(page: Page, a: Auditor): Promise<void> {
  // Route tool floating panel (layout loaded like a file)
  await inGraph(page, 'tab.document.load(arg); graph.container.scrollLeft -= 20; graph.container.scrollTop -= 20;', RAIL_LAYOUT);

  // Context menu of points W1 with the railway state submenus (Position ▸ open), states legend
  const w1 = await inGraph<{ x: number; y: number }>(
    page,
    `const s = graph.view.scale, t = graph.view.translate, c = graph.container, r = c.getBoundingClientRect();
     return { x: r.left + (190 + t.x) * s - c.scrollLeft, y: r.top + (140 + t.y) * s - c.scrollTop };`
  );
  await page.mouse.click(w1.x, w1.y, { button: 'right' });
  const positionSub = page.locator('#context-menu .rd-ctx-sub[data-state-submenu="position"]');
  await positionSub.hover();
  await expect(positionSub).toHaveAttribute('aria-expanded', 'true');
  await positionSub.locator('[data-state-cmd="position:reverse"]').hover();
  await a.check('context menu: railway state submenu (Position)', '#context-menu');
  await a.shot('context-state-submenu');
  await page.keyboard.press('Escape');
  await expect(page.locator('#context-menu')).toBeHidden();
  await openMenu(page, 'railway');
  await revealMenuItem(page.locator('.menu-dropdown-item[data-action="railwayState:toggleLegend"]'));
  await a.check('Railway > Object State submenu', '.menu-dropdown[data-menu="railway"]');
  await page.locator('.menu-dropdown-item[data-action="railwayState:toggleLegend"]').click();
  await expect(page.locator('[data-testid="state-legend"]')).toBeVisible();
  await a.check('object states legend', '[data-testid="state-legend"]');
  await a.shot('state-legend');
  await page.locator('[data-testid="state-legend"] .rd-state-legend-close').click();
  await expect(page.locator('[data-testid="state-legend"]')).toHaveCount(0);

  await page.locator('#btn-route-tool').click();
  const tool = page.locator('.rd-route-tool');
  await expect(tool.locator('.rd-route-status')).toHaveText('Click the start (entry) signal.');
  await a.check('Route tool panel (start)', '.rd-route-tool');
  await clickRailwayObject(page, 'S1');
  await expect(tool.locator('.rd-route-status')).toContainText('Start: S1');
  // guidance (ux batch 3): reachable exits outlined in the overlay, the panel names them
  await expect(page.locator('.rd-route-overlay .rd-route-hl-target')).toHaveCount(2);
  await a.check('Route tool panel (reachable exits)', '.rd-route-tool');
  await a.shot('route-guidance');
  // no route in the signal direction (S3 is the last signal of its track), shown before a second click
  await page.keyboard.press('Escape');
  await clickRailwayObject(page, 'S3');
  await expect(tool.locator('.rd-route-status.rd-route-none')).toContainText('no route in the signal direction');
  await a.check('Route tool panel (no route)', '.rd-route-tool');
  await page.keyboard.press('Escape');
  await clickRailwayObject(page, 'S1');
  await clickRailwayObject(page, 'S3');
  await expect(tool.locator('.rd-route-path')).toContainText('W1 reverse');
  await a.check('Route tool panel (path, Create)', '.rd-route-tool');
  await a.shot('route-tool');
  await tool.locator('.rd-route-create').click();
  await expect(tool.locator('.rd-route-status')).toHaveText('Click the start (entry) signal.');
  await page.keyboard.press('Escape');
  await expect(tool).toHaveCount(0);

  // Route Table / Interlocking dialog
  await openMenu(page, 'railway');
  await page.locator('.menu-dropdown[data-menu="railway"] [data-action="railwayRoute:routeTable"]').click();
  const routes = page.locator('.rd-route-dialog');
  await expect(routes.locator('.rd-route-table tbody tr')).toHaveCount(1);
  await a.check('Route Table dialog', '.rd-route-dialog-overlay');
  await a.shot('route-table');
  await routes.locator('.rd-route-tab[data-tab="conflicts"]').click();
  await expect(routes.locator('.rd-route-tab[data-tab="conflicts"]')).toHaveAttribute('aria-selected', 'true');
  await a.check('Interlocking (conflicts) dialog', '.rd-route-dialog-overlay');
  await expect(routes.locator('.rd-il-matrix td[data-row]')).not.toHaveCount(0);
  await routes.locator('.rd-route-tab[data-tab="interlocking"]').click();
  await expect(routes.locator('.rd-il-table tbody tr')).toHaveCount(1);
  await a.check('Interlocking table dialog', '.rd-route-dialog-overlay');
  await a.shot('interlocking-table');
  await page.keyboard.press('Escape');
  await expect(routes).toHaveCount(0);
  // Railway > Rule Settings… dialog
  await openMenu(page, 'railway');
  await page.locator('.menu-dropdown[data-menu="railway"] [data-action="railwayRoute:ruleSettings"]').click();
  const rules = page.locator('[data-testid="rule-settings-dialog"]');
  await expect(rules.locator('tr[data-rule]')).toHaveCount(19);
  await a.check('Rule settings dialog', '.rd-route-dialog-overlay');
  await a.shot('rule-settings');
  await page.keyboard.press('Escape');
  await expect(rules).toHaveCount(0);
  // Railway > ETCS Data… of BG1: recompute (from-drawing badges, a mismatch, errors), the telegram view
  await inGraph(page, "graph.setSelectionCell(graph.getDataModel().getCell('bg1'));");
  await openMenu(page, 'railway');
  await page.locator('.menu-dropdown[data-menu="railway"] [data-action="etcsData"]').click();
  const etcs = page.locator('[data-testid="etcs-dialog"]');
  await etcs.locator('.rd-etcs-recompute').click();
  await etcs.locator('.rd-etcs-packet-item[data-nid="5"]').click();
  await expect(etcs.locator('.rd-etcs-mismatch')).toContainText('drawing: 200 m');
  await expect(etcs.locator('.rd-etcs-auto')).not.toHaveCount(0);
  await expect(etcs.locator('.rd-etcs-problems li')).not.toHaveCount(0);
  await etcs.locator('.rd-etcs-save').click();
  await expect(etcs.locator('.rd-etcs-error')).toContainText('Not saved');
  await a.check('ETCS data dialog (packets, recompute, errors)', '.rd-route-dialog-overlay');
  await a.shot('etcs-data');
  await etcs.locator('.rd-route-tab[data-tab="telegrams"]').click();
  await expect(etcs.locator('.rd-etcs-telegram')).toHaveCount(1);
  await a.check('ETCS data dialog (telegrams)', '.rd-route-dialog-overlay');
  await a.shot('etcs-telegrams');
  await page.keyboard.press('Escape');
  await expect(etcs).toHaveCount(0);

  // Train run panel (R1 just created; W1 has no length: the "approximate" warning is shown), mid-run
  await openMenu(page, 'railway');
  await page.locator('.menu-dropdown[data-menu="railway"] [data-action="railwayRoute:trainRun"]').click();
  const run = page.locator('[data-testid="train-run-view"]');
  await expect(run).toHaveAttribute('data-state', 'ready');
  await expect(run.locator('.rd-trn-message')).toBeVisible();
  for (let i = 0; i < 4; i++) await run.locator('[data-testid="train-run-step"]').click();
  await expect(run.locator('.rd-trn-event-current')).toHaveCount(1);
  await run.locator('.rd-trn-event').first().hover();
  await a.check('Train run panel (settings, playback, warning)', '.rd-trn-bar');
  await a.check('Train run events list', '.rd-trn-side');
  await a.shot('train-run');
  await run.locator('[data-testid="train-run-close"]').click();
  await expect(run).toBeHidden();

  // Speed profile dialog of the same route (chart with curves and markers, data warnings, key points)
  await openMenu(page, 'railway');
  await page.locator('.menu-dropdown[data-menu="railway"] [data-action="railwayRoute:speedProfile"]').click();
  const speed = page.locator('[data-testid="speed-profile-dialog"]');
  await expect(speed).toHaveAttribute('data-state', 'ready');
  await expect(speed.locator('path[data-curve="permitted"]')).toHaveCount(1);
  await a.check('Speed profile dialog (chart, warnings, key points)', '.rd-route-dialog-overlay');
  await a.shot('speed-profile');
  await page.keyboard.press('Escape');
  await expect(speed).toHaveCount(0);

  // Scenario with two steps (S1 moved in step 2), viewed with "Show changes" and autoplay
  await page.locator('[data-right-panel="scenarios"]').click();
  const panel = page.locator('#scenarios-panel');
  await panel.locator('.rd-scn-new').click();
  await fillTemplateDialog(page, 'Przebieg');
  for (const name of ['Start', 'Move']) {
    if (name === 'Move') await inGraph(page, "graph.moveCells([graph.getDataModel().getCell('s2')], 0, 40);");
    await panel.locator('.rd-scn-add-step-details').click();
    const editor = page.locator('[data-testid="scenario-step-editor"]');
    await editor.locator('input[name="template-name"]').fill(name);
    await editor.locator('.rd-tpl-btn-primary').click();
    await expect(editor).toHaveCount(0);
  }
  await panel.locator('.rd-scn-step').nth(1).click();
  const view = page.locator('[data-testid="scenario-view"]');
  await expect(view).toBeVisible();
  await page.locator('.rd-scn-diff-toggle').check();
  const legend = page.locator('[data-testid="scenario-diff-legend"]');
  await expect(legend).toBeVisible();
  await expect(page.locator('[data-testid="scenario-side-panel"] .rd-scn-side-changes li')).not.toHaveCount(0);
  // the legend is chrome over the canvas, not inside the skipped graph area
  expect(await legend.evaluate((n) => !n.closest('.rd-scn-view-host, #graph-container > div[id^="graph-tab-"]'))).toBe(true);
  await a.check('scenario view: Show changes (banner, legend, Changes list)', '[data-testid="scenario-view"]', '.rd-scn-side');
  await a.shot('scenario-changes');
  await page.keyboard.press('Home');
  await page.locator('.rd-scn-banner-title').click();
  await page.keyboard.press('Space');
  await expect(page.locator('.rd-scn-play-btn')).toHaveText('⏸ Pause');
  await a.check('scenario view: autoplay running (banner)', '.rd-scn-banner');
  await page.keyboard.press('Space');
  await expect(page.locator('.rd-scn-play-btn')).toHaveText('▶ Play');
  await page.keyboard.press('Escape');
  await expect(view).toBeHidden();

  // File > Export Scenario (PDF)… options dialog
  await openMenu(page, 'file');
  await revealMenuItem(page.locator('.menu-dropdown-item[data-action="exportScenarioPdf"]'));
  await page.locator('.menu-dropdown-item[data-action="exportScenarioPdf"]').click();
  const exportDialog = page.locator('[data-testid="scenario-doc-export-dialog"]');
  await expect(exportDialog).toBeVisible();
  await a.check('scenario PDF export options dialog', '[data-testid="scenario-doc-export-dialog"]');
  await a.shot('scenario-export');
  await page.keyboard.press('Escape');
  await expect(exportDialog).toHaveCount(0);

  // File > Export > Scenario > Test Specification… (options, test cases, preview)
  await openMenu(page, 'file');
  await revealMenuItem(page.locator('.menu-dropdown-item[data-action="exportTestSpec"]'));
  await page.locator('.menu-dropdown-item[data-action="exportTestSpec"]').click();
  const specDialog = page.locator('[data-testid="test-spec-dialog"]');
  await expect(specDialog.locator('.rd-ts-case').first()).toBeVisible();
  await a.check('test specification dialog (options, preview)', '[data-testid="test-spec-dialog"]');
  await a.shot('test-spec');
  await page.keyboard.press('Escape');
  await expect(specDialog).toHaveCount(0);

  // File > Export > Design Report (PDF)… (sections with order buttons, language)
  await openMenu(page, 'file');
  await revealMenuItem(page.locator('.menu-dropdown-item[data-action="exportDesignReport"]'));
  await page.locator('.menu-dropdown-item[data-action="exportDesignReport"]').click();
  const reportDialog = page.locator('[data-testid="design-report-dialog"]');
  await expect(reportDialog.locator('.rd-dr-row').first()).toBeVisible();
  await a.check('design report dialog (sections, order, language)', '[data-testid="design-report-dialog"]');
  await a.shot('design-report');
  await page.keyboard.press('Escape');
  await expect(reportDialog).toHaveCount(0);
  await page.locator('[data-right-panel="properties"]').click();

  await auditPrintDialogs(page, a);

  // Remote file (fake provider): open dialog, status menu, Reload confirm with unsaved changes
  await openMenu(page, 'file');
  await page.locator('#file-menu-remote-items .menu-dropdown-item[data-provider="fake-remote"][data-remote-action="open"]').click();
  const openDialog = page.locator('[data-testid="remote-open-dialog"]');
  await expect(openDialog).toBeVisible();
  await openDialog.locator('.rd-share-entry', { hasText: 'Test repo' }).click();
  await openDialog.locator('.rd-share-entry[data-kind="file"]', { hasText: REMOTE_FILE }).click();
  await a.check('remote Open dialog', '[data-testid="remote-open-dialog"]');
  await openDialog.locator('[data-testid="remote-open-confirm"]').click();
  await expect(openDialog).toHaveCount(0);
  await expect(page.locator('#status-remote')).toHaveText(`Test storage: Test repo › ${REMOTE_FILE}`);
  await inGraph(page, "graph.insertVertex(graph.getDefaultParent(), null, 'My edit', 200, 60, 100, 40);");
  await expect(page.locator('#status-remote-item')).toHaveAttribute('data-dirty', 'true');
  await page.locator('#status-remote-item').click();
  const remoteMenu = page.locator('[data-testid="remote-status-menu"]');
  await expect(remoteMenu).toBeVisible();
  await a.check('remote status menu (+ status bar, tab bar)', '[data-testid="remote-status-menu"]', '.status-bar', '#tabs-container');
  await a.shot('remote-menu');
  await remoteMenu.locator('[data-remote-action="reload"]').click();
  const confirm = page.locator('[data-testid="remote-confirm-dialog"]');
  await expect(confirm).toContainText('Discard the changes');
  await a.check('remote Reload confirm dialog', '[data-testid="remote-confirm-dialog"]');
  await a.shot('remote-confirm');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
}

/** Print sheets (src/print): Page Setup, Title Block, Revisions, Pages, Export Sheets dialogs and the sheet border. */
async function auditPrintDialogs(page: Page, a: Auditor): Promise<void> {
  const dialogs: Array<[string, string, string]> = [
    ['file', 'pageSetup', 'sheet-setup-dialog'],
    ['file', 'titleBlock', 'title-block-dialog'],
    ['file', 'revisions', 'revisions-dialog'],
    ['view', 'pages', 'pages-dialog'],
    ['file', 'exportSheets', 'export-sheets-dialog'],
  ];
  for (const [menu, action, testId] of dialogs) {
    await openMenu(page, menu);
    const item = page.locator(`.menu-dropdown[data-menu="${menu}"] [data-action="${action}"]`);
    await revealMenuItem(item);
    await item.click();
    const dialog = page.locator(`[data-testid="${testId}"]`);
    await expect(dialog).toBeVisible();
    if (action === 'revisions') await dialog.locator('.rd-print-add-rev').click();
    await a.check(`print: ${action} dialog`, `[data-testid="${testId}"]`);
    if (action === 'pageSetup') {
      await a.shot('print-page-setup');
      // Apply shows the sheet border on the canvas
      await dialog.locator('.rd-tpl-btn-primary').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('[data-testid="sheet-overlay"]')).toHaveCount(1);
      await a.check('print: sheet border on the canvas', '#graph-container');
      await a.shot('print-sheet-border');
      continue;
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
}

async function auditRailwayScript(page: Page, a: Auditor): Promise<void> {
  await openLeftTab(page, 'railwayScript');
  const panel = page.locator('[data-testid="railway-script-panel"]');
  const text = panel.locator('[data-testid="railway-script-text"]');
  const status = panel.locator('[data-testid="railway-script-status"]');
  await expect(text).toBeVisible();
  await a.check('left: Railway Script tab (empty)', '#leftpanel-container');

  // An example (applied), then an error (bad enum) and a warning (unknown key): not applied
  await panel.locator('.rd-rs-examples').selectOption('simple-line');
  await expect(status).toContainText('Applied:');
  const example = await text.inputValue();
  const broken = example
    .replace('at: 1.000, direction: nominal', 'at: 1.000, direction: sideways')
    .replace(/^railwayScript: 1$/m, 'railwayScript: 1\ncolour: red');
  expect(broken).toContain('sideways');
  expect(broken).toContain('colour: red');
  await text.fill(broken);
  await expect(panel.locator('[data-testid="railway-script-problems"] li[data-severity="error"]')).toHaveCount(1);
  await expect(panel.locator('[data-testid="railway-script-problems"] li[data-severity="warning"]')).toHaveCount(1);
  await expect(panel.locator('.rd-rs-mark-error')).toHaveCount(1);
  await expect(panel.locator('.rd-rs-mark-warning')).toHaveCount(1);
  await expect(panel.locator('.rd-rs-line-error')).toHaveCount(1);

  // The drawing changes while the text has errors: conflict banner
  await inGraph(page, "graph.insertVertex(graph.getDefaultParent(), null, 'Edit', 600, 400, 80, 30);");
  await expect(panel.locator('[data-testid="railway-script-conflict"]')).toBeVisible();

  // The only skipped layer is the transparent mirror of the textarea
  const mirror = await panel.locator('[data-contrast-skip]').evaluateAll((nodes) =>
    nodes.map((n) => ({ cls: n.className, color: getComputedStyle(n).color }))
  );
  expect(mirror).toEqual([{ cls: 'rd-rs-highlight', color: 'rgba(0, 0, 0, 0)' }]);

  await panel.locator('[data-testid="railway-script-problems"] li').first().hover();
  await a.checkWith('left: Railway Script tab (errors, marks, conflict banner, hovered problem)', {
    roots: ['#leftpanel-container'],
    marks: [{ marks: '.rd-rs-mark-error, .rd-rs-mark-warning', textFrom: '[data-testid="railway-script-text"]' }],
  });
  await a.shot('railway-script');
}

/** Railway > Renumber Objects… (preview filled) and the live problem badges with their popup, on a script layout. */
/** Extras > Scenario from Description…: no-provider notice, then a run (mocked API) ending with ok / error tool lines, error status and the reply. */
async function auditScenarioFromDescription(page: Page, a: Auditor): Promise<void> {
  const dialog = page.getByTestId('scenario-from-description');
  await clickMenuItem(page, 'extras', 'scenarioFromDescription');
  await expect(dialog.getByTestId('sfd-no-provider')).toBeVisible();
  await a.check('Scenario from Description dialog (no provider)', '[data-testid="scenario-from-description"]');
  await a.shot('scenario-from-description-no-provider');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  const replies = [
    sseBody({ blocks: [{ type: 'tool_use', id: 'toolu_1', name: 'list_templates', input: { query: 'L1 L2' } }, { type: 'tool_use', id: 'toolu_2', name: 'set_states', input: { items: [{ id: 'NOPE', state: 'occupied' }] } }] }),
    sseBody({ blocks: [{ type: 'text', text: 'Nie udało się zbudować scenariusza.' }] }),
  ];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
  await page.route('https://api.anthropic.com/**', (route) =>
    route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: cors }) : route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: replies.shift() ?? '' })
  );
  await page.evaluate(async () => {
    const s = await import('/src/ai/chat/settings.ts' as string);
    s.writeSettings(s.withProvider(s.defaultSettings(), 'anthropic', { apiKey: 'sk-ant-contrast-0000000000000000' }));
  });
  await clickMenuItem(page, 'extras', 'scenarioFromDescription');
  await dialog.getByTestId('sfd-example').click();
  await dialog.getByTestId('sfd-new-tab').uncheck();
  await dialog.getByTestId('sfd-draw').click();
  await expect(dialog.getByTestId('sfd-status')).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  await expect(dialog.locator('.rd-sfd-tool[data-status="error"]')).toHaveCount(1);
  await expect(dialog.getByTestId('sfd-reply')).toBeVisible();
  await a.check('Scenario from Description dialog (tool log, error, reply)', '[data-testid="scenario-from-description"]');
  await a.shot('scenario-from-description-log');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

async function auditNumberingAndProblems(page: Page, a: Auditor): Promise<void> {
  await openLeftTab(page, 'railwayScript');
  const panel = page.locator('[data-testid="railway-script-panel"]');
  await panel.locator('.rd-rs-examples').selectOption('simple-line');
  await expect(panel.locator('[data-testid="railway-script-status"]')).toContainText('Applied:');

  await openMenu(page, 'railway');
  await page.locator('.menu-dropdown[data-menu="railway"] [data-action="railwayRoute:renumber"]').click();
  const dialog = page.getByTestId('numbering-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('tr[data-kind="signal"] [data-field="preset"]').selectOption('S-pkp');
  await expect(dialog.getByTestId('numbering-preview').locator('tr').nth(1)).toBeVisible();
  await a.check('dialog: Renumber Objects (preview)', '[data-testid="numbering-dialog"]');
  await a.shot('numbering-dialog');
  await dialog.locator('.rd-route-dialog-close').click();
  await expect(dialog).toHaveCount(0);

  // an error (aspects out of range) on S1: badge + outline; hover opens the popup
  await inGraph(
    page,
    `const cell = graph.getDefaultParent().children.find((c) => c.value && c.value.nodeType === 1 && c.value.getAttribute('rdId') === 'S1');
     const v = cell.value.cloneNode(true);
     v.setAttribute('rdAspects', '9');
     graph.getDataModel().setValue(cell, v);`
  );
  const badge = page.locator('[data-testid="problem-badge"].rd-problem-error').first();
  await expect(badge).toBeVisible();
  await badge.hover();
  await expect(page.locator('.rd-problem-pop')).toBeVisible();
  await a.check('canvas: problem badges and popup', '[data-testid="problems-layer"]');
  await a.shot('problem-badges');

  // the smart suggestions bar on the same signal (next to its badge and hover arrows)
  const c = await inGraph<{ x: number; y: number }>(
    page,
    `const cell = graph.getDefaultParent().children.find((c) => c.value && c.value.nodeType === 1 && c.value.getAttribute('rdId') === 'S1');
     const st = graph.view.getState(cell); const r = graph.container.getBoundingClientRect();
     return { x: r.left + st.getCenterX() - graph.container.scrollLeft, y: r.top + st.getCenterY() - graph.container.scrollTop };`
  );
  await page.mouse.move(c.x - 40, c.y - 80);
  await page.mouse.move(c.x - 1, c.y, { steps: 4 });
  await page.mouse.move(c.x, c.y, { steps: 2 });
  await expect(page.getByTestId('smart-suggestions')).toBeVisible();
  await a.check('canvas: smart suggestions bar', '[data-testid="smart-suggestions"]');
  await a.shot('smart-suggestions');
}

/** A small station opened into the active tab (the opened version is the compare baseline). */
const CR_STATION =
  '<mxfile host="test"><diagram id="main" name="Station"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
  railObj('tc1', 'rdKind="trackSection" rdId="TC1"', TRACK, railLine(40, 200, 340, 200), true) +
  railObj('tc2', 'rdKind="trackSection" rdId="TC2"', TRACK, railLine(340, 200, 640, 200), true) +
  railObj('s1', 'rdKind="signal" rdId="S1" rdAspects="3" rdDirection="nominal"', SIGNAL, railBox(70, 220)) +
  railObj('s2', 'rdKind="signal" rdId="S2" rdAspects="3" rdDirection="nominal"', SIGNAL, railBox(370, 220)) +
  '</root></mxGraphModel></diagram></mxfile>';

async function auditCompareReview(page: Page, a: Auditor): Promise<void> {
  await inGraph(page, `return tab.document.parseProjectXml(arg).then((p) => { tab.document.applyParsedProject(p); });`, CR_STATION);
  await inGraph(
    page,
    `const m = graph.getDataModel();
     const s2 = m.getCell('s2'); const v = s2.value.cloneNode(true); v.setAttribute('rdAspects', '4');
     graph.batchUpdate(() => { m.setValue(s2, v); graph.moveCells([m.getCell('s1')], 40, 0); graph.removeCells([m.getCell('tc2')]); });`
  );
  await openMenu(page, 'file');
  await page.locator('.menu-dropdown[data-menu="file"] [data-action="compare"]').click();
  await expect(page.getByTestId('compare-dialog')).toBeVisible();
  await a.check('dialog: Compare', '[data-testid="compare-dialog"]');
  await a.shot('compare-dialog');
  await page.getByTestId('compare-run').click();
  await expect(page.getByTestId('compare-view')).toBeVisible();
  await page.getByTestId('compare-change').first().hover();
  await a.check('compare view: bar and change list', '.rd-cmp-bar', '[data-testid="compare-list"]');
  await a.shot('compare-view');
  await page.getByTestId('compare-export').click();
  await a.check('compare view: Export menu', '.rd-cmp-export-menu');
  await a.shot('compare-export');
  await page.keyboard.press('Escape');
  await page.getByTestId('compare-close').click();
  await expect(page.getByTestId('compare-view')).toBeHidden();

  await inGraph(page, `graph.setSelectionCell(graph.getDataModel().getCell('s2'));`);
  await page.locator('#graph-container').hover();
  await page.keyboard.press('ControlOrMeta+Alt+KeyM');
  const pop = page.getByTestId('review-popover');
  await expect(pop).toBeVisible();
  await pop.getByTestId('review-new-text').fill('Is **4 aspects** right? See [SRS-12](https://example.com).');
  await pop.getByTestId('review-post').click();
  await pop.getByTestId('review-reply-text').fill('Yes.');
  await pop.getByTestId('review-reply').click();
  await pop.getByTestId('review-status-select').selectOption('needsChange');
  await expect(page.locator('[data-testid="review-marker"]')).toHaveCount(1);
  await a.check('canvas: comment marker and thread popover', '[data-testid="review-popover"]', '[data-testid="review-markers"]');
  await a.shot('review-popover');
  await page.keyboard.press('Escape');
  // a resolved thread on S1 (its marker style)
  await inGraph(page, `graph.setSelectionCell(graph.getDataModel().getCell('s1'));`);
  await page.keyboard.press('ControlOrMeta+Alt+KeyM');
  await pop.getByTestId('review-new-text').fill('Moved 40 px: ok');
  await pop.getByTestId('review-post').click();
  await pop.getByTestId('review-resolve').click();
  await page.keyboard.press('Escape');
  await a.check('canvas: open and resolved comment markers', '[data-testid="review-markers"]');
  await a.shot('review-markers');

  await page.locator('.right-panel-switch-btn[data-right-panel="review"]').click();
  await expect(page.getByTestId('review-item')).toHaveCount(2);
  await a.check('right panel: Review', '#review-panel');
  await a.shot('review-panel');
  await page.locator('.right-panel-switch-btn[data-right-panel="properties"]').click();
}

test.describe('theme contrast', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} theme (localStorage rd.theme): all surfaces meet WCAG AA contrast`, async ({ page }) => {
      test.setTimeout(180_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await openApp(page, theme);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);

      const a = new Auditor(page, theme);
      await auditAllSurfaces(page, a);
      await test.info().attach(`contrast-${theme}.txt`, { body: a.report() || 'no offenders', contentType: 'text/plain' });
      expect(a.surfaces.length).toBeGreaterThan(25);
      expect(a.offenders, `contrast offenders:\n${a.report()}`).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} theme: route tool, route tables, scenario document, remote file meet WCAG AA contrast`, async ({ page }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await openAppWithFakeRemote(page, theme);

      const a = new Auditor(page, theme);
      await auditFeatureSurfaces(page, a);
      await test.info().attach(`contrast-features-${theme}.txt`, { body: a.report() || 'no offenders', contentType: 'text/plain' });
      expect(a.surfaces.length).toBeGreaterThanOrEqual(10);
      expect(a.offenders, `contrast offenders:\n${a.report()}`).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} theme: Railway Script tab (problems, inline marks, conflict banner) meets WCAG AA contrast`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await openApp(page, theme);

      const a = new Auditor(page, theme);
      await auditRailwayScript(page, a);
      await test.info().attach(`contrast-railway-script-${theme}.txt`, { body: a.report() || 'no offenders', contentType: 'text/plain' });
      expect(a.surfaces).toHaveLength(2);
      expect(a.offenders, `contrast offenders:\n${a.report()}`).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} theme: compare view, comment markers, thread popover and Review panel meet WCAG AA contrast`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await openApp(page, theme);

      const a = new Auditor(page, theme);
      await auditCompareReview(page, a);
      await test.info().attach(`contrast-compare-review-${theme}.txt`, { body: a.report() || 'no offenders', contentType: 'text/plain' });
      expect(a.surfaces).toHaveLength(6);
      expect(a.offenders, `contrast offenders:\n${a.report()}`).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} theme: Renumber Objects dialog, problem badges and smart suggestions meet WCAG AA contrast`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await openApp(page, theme);

      const a = new Auditor(page, theme);
      await auditNumberingAndProblems(page, a);
      await test.info().attach(`contrast-numbering-problems-${theme}.txt`, { body: a.report() || 'no offenders', contentType: 'text/plain' });
      expect(a.surfaces).toHaveLength(3);
      expect(a.offenders, `contrast offenders:\n${a.report()}`).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} theme: Scenario from Description dialog (notice, tool log, error) meets WCAG AA contrast`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await openApp(page, theme);

      const a = new Auditor(page, theme);
      await auditScenarioFromDescription(page, a);
      await test.info().attach(`contrast-scenario-from-description-${theme}.txt`, { body: a.report() || 'no offenders', contentType: 'text/plain' });
      expect(a.surfaces).toHaveLength(2);
      expect(a.offenders, `contrast offenders:\n${a.report()}`).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  }

  test('View > Dark Mode switches the chrome at runtime, both ways', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page, 'light');
    const bodyBg = (): Promise<string> => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const lightBg = await bodyBg();

    await openMenu(page, 'view');
    await page.locator('[data-action="toggleDarkMode"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => localStorage.getItem('rd.theme'))).toBe('dark');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
    expect(await bodyBg()).not.toBe(lightBg);
    await closeMenus(page);

    const dark = new Auditor(page, 'dark');
    await page.locator(HEXAGON).click({ modifiers: ['Alt'] }); // Alt: not placed next to / connected to the selection
    await dark.check('main window after View > Dark Mode');
    await openMenu(page, 'view');
    await dark.check('View menu after View > Dark Mode', '.menu-dropdown[data-menu="view"]');
    await expect(page.locator('[data-action="toggleDarkMode"]')).toHaveAttribute('aria-checked', 'true');

    // The canvas grid follows the theme (no light grid tile on the dark canvas)
    const grid = await page.evaluate(() => {
      const div = document.querySelector<HTMLElement>('#graph-container > div[id^="graph-tab-"]');
      const cs = div ? getComputedStyle(div) : null;
      return { bg: cs?.backgroundColor ?? '', image: cs?.backgroundImage ?? '' };
    });
    expect(grid.bg).toBe('rgb(18, 18, 18)');
    expect(grid.image).toContain('424242');

    await page.locator('[data-action="toggleDarkMode"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await closeMenus(page);
    const light = new Auditor(page, 'light');
    await light.check('main window after switching back to light');
    expect(await bodyBg()).toBe(lightBg);

    const offenders = [...dark.offenders, ...light.offenders];
    expect(offenders, `contrast offenders:\n${[dark.report(), light.report()].filter(Boolean).join('\n')}`).toEqual([]);
  });
});
