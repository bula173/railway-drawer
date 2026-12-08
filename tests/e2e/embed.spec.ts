/**
 * Embed mode (?embed=1&proto=json, docs/architecture/embed.md): the app as a host page's diagram editor,
 * the way ReqManTool frames it (view/src/components/DrawioEditorModal.tsx): an <iframe sandbox="allow-scripts
 * allow-downloads"> (opaque origin, no browser storage) speaking draw.io's embed JSON protocol. The host page
 * is served from another origin (routed); it records the editor's events and sends the actions ReqManTool
 * sends. Needs the dev server's RD_EMBED_DEV=1 (playwright.config.ts): framing and CORS for the embed page.
 */
import { expect, test } from '@playwright/test';
import type { FrameLocator, Page } from '@playwright/test';
import { DRAWIO_FILE, PARAMS, PIXEL, UNKNOWN_STYLE, cellCount, exportedPng, hostPage, messages, send, waitFor, xmlpng } from './embed-host';

/**
 * The host page's directory: another origin than the editor (`127.0.0.1` vs `localhost`), routed. It must be a
 * loopback address too, or Chrome's local network access checks block the frame (a public page framing localhost).
 */
function hostDir(baseURL: string): string {
  return `${baseURL.replace('//localhost', '//127.0.0.1')}/reqman-host/`;
}

/** Opens the host page with the framed editor and waits for its `init`. */
async function openHost(page: Page, baseURL: string): Promise<FrameLocator> {
  const editorUrl = `${baseURL}/?${PARAMS}`;
  const host = hostDir(baseURL);
  await page.route(`${host}**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: hostPage(editorUrl) }));
  await page.goto(`${host}index.html`);
  await waitFor(page, 'init');
  return page.frameLocator('#editor');
}

// The routed host page has no address, so Chrome takes it for a public page and its local network access
// checks would block the frame to localhost (in ReqManTool the host and the editor are one server).
test.use({ launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks'] } });

test.describe('embed mode (ReqManTool)', () => {

  test('load xmlpng → edit → Save → export xmlpng → status → Close, sandboxed, without a request outside the editor', async ({ page, baseURL }) => {
    const requests: string[] = [];
    page.on('request', (req) => requests.push(req.url()));
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    const frame = await openHost(page, baseURL!);

    // The frame really is sandboxed: opaque origin, browser storage throws
    const editorFrame = page.frames().find((f) => f.url().includes('embed=1'))!;
    expect(await editorFrame.evaluate(() => window.origin)).toBe('null');
    expect(
      await editorFrame.evaluate(() => {
        try {
          return String(window.localStorage.length);
        } catch (error) {
          return (error as Error).name;
        }
      })
    ).toBe('SecurityError');

    // One document, no network features; the bar in Polish
    const bar = frame.locator('[data-testid="embed-bar"]');
    await expect(bar).toBeVisible();
    await expect(bar.locator('button:visible')).toHaveText(['Zapisz', 'Zapisz i zamknij', 'Zamknij']);
    await expect(frame.locator('#tabs-container')).toBeHidden();
    await expect(frame.locator('#share-btn')).toBeHidden();
    await expect(frame.locator('[data-right-panel="ai"]')).toBeHidden();
    await expect(frame.locator('.save-status')).toBeHidden();

    // load: a picture carrying a plain draw.io file (ReqManTool sends xmlpng for a diagram of the text)
    await send(page, { action: 'load', autosave: 0, saveAndExit: '1', modified: 'unsavedChanges', title: 'REQ-12 Diagram', noExitBtn: 0, xmlpng: xmlpng(DRAWIO_FILE) });
    const loaded = await waitFor(page, 'load');
    expect(String(loaded.xml)).toContain('mxgraph.vendor.notAShapeOfThisApp');
    await expect(frame.locator('.document-title')).toHaveText('REQ-12 Diagram');
    await expect(bar).toHaveAttribute('data-modified', 'false');

    // edit: drop a shape
    const shape = frame.locator('#drawio-palette-container section[data-palette-id="general"] .rd-dp-item').first();
    await expect(shape).toBeVisible();
    await shape.dragTo(frame.locator('#graph-container'));
    await expect(bar).toHaveAttribute('data-modified', 'true');
    await expect(frame.locator('.rd-embed-status')).toHaveText('Niezapisane zmiany');

    // Save: the whole file, the plain draw.io cells unchanged, the new shape added
    await bar.getByRole('button', { name: 'Zapisz', exact: true }).click();
    const saved = await waitFor(page, 'save');
    expect(saved.exit).toBe(false);
    const xml = String(saved.xml);
    expect(xml.startsWith('<mxfile')).toBe(true);
    expect(xml).toContain(`style="${UNKNOWN_STYLE}"`);
    expect(xml).toContain(`image=data:image/png,${PIXEL}`);
    expect(cellCount(xml)).toBe(cellCount(DRAWIO_FILE) + 1);

    // export (what ReqManTool asks after a save): a PNG of the diagram carrying the file
    await send(page, { action: 'export', format: 'xmlpng', xml, spinKey: 'saving', scale: 1, border: 8, background: '#ffffff' });
    const exported = await waitFor(page, 'export');
    expect(exported.format).toBe('xmlpng');
    const { image, mxfile } = exportedPng(String(exported.data));
    expect(image.width).toBeGreaterThan(100);
    expect(mxfile).toBe(xml);

    // status: the host kept it
    await send(page, { action: 'status', message: 'Wstawiono do tekstu', modified: false });
    await expect(frame.locator('.rd-embed-status')).toHaveText('Wstawiono do tekstu');
    await expect(bar).toHaveAttribute('data-modified', 'false');

    // Close: nothing unsaved, so no question
    await bar.getByRole('button', { name: 'Zamknij', exact: true }).click();
    const exit = await waitFor(page, 'exit');
    expect(exit.modified).toBe(false);

    // Zero network: every request is the host page or a file of the editor's own directory
    const outside = requests.filter((url) => !url.startsWith(hostDir(baseURL!)) && !url.startsWith(`${baseURL}/`));
    expect(outside).toEqual([]);
    expect(consoleErrors.filter((text) => /SecurityError|localStorage|sessionStorage/.test(text))).toEqual([]);
  });

  test('load xml (plain draw.io) → Save unchanged is lossless; Ctrl+S saves; Close with changes asks', async ({ page, baseURL }) => {
    const frame = await openHost(page, baseURL!);
    await send(page, { action: 'load', autosave: 0, saveAndExit: '1', title: 'REQ-13', noExitBtn: 0, xml: DRAWIO_FILE });
    await waitFor(page, 'load');
    const bar = frame.locator('[data-testid="embed-bar"]');

    // Save and close, unchanged: the cells of the draw.io file come back as they were
    await bar.getByRole('button', { name: 'Zapisz i zamknij' }).click();
    const saved = await waitFor(page, 'save');
    expect(saved.exit).toBe(true);
    const xml = String(saved.xml);
    for (const cell of DRAWIO_FILE.match(/<mxCell id="(u1|pic)"[^>]*>/g)!) {
      const id = /id="([^"]+)"/.exec(cell)![1];
      const back = new RegExp(`<mxCell id="${id}"[^>]*>`).exec(xml)?.[0] ?? '';
      for (const attr of cell.match(/\s(value|style|vertex|parent)="[^"]*"/g)!) expect(back).toContain(attr.trim());
    }
    expect(cellCount(xml)).toBe(cellCount(DRAWIO_FILE));

    // Ctrl+S in the editor = Save
    await frame.locator('#graph-container').click({ position: { x: 600, y: 500 } });
    await frame.locator('#graph-container').press('ControlOrMeta+s');
    expect((await waitFor(page, 'save', 2)).exit).toBe(false);

    // A change, then Close: asked first; Cancel keeps the editor, Close without saving posts modified: true
    const shape = frame.locator('#drawio-palette-container section[data-palette-id="general"] .rd-dp-item').first();
    await shape.dragTo(frame.locator('#graph-container'));
    await expect(bar).toHaveAttribute('data-modified', 'true');
    await bar.getByRole('button', { name: 'Zamknij', exact: true }).click();
    const dialog = frame.locator('[data-testid="embed-discard"]');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Anuluj' }).click();
    await expect(dialog).toBeHidden();
    expect((await messages(page)).filter((m) => m.event === 'exit')).toEqual([]);
    await bar.getByRole('button', { name: 'Zamknij', exact: true }).click();
    await frame.locator('[data-testid="embed-discard"]').getByRole('button', { name: 'Zamknij bez zapisywania' }).click();
    expect((await waitFor(page, 'exit')).modified).toBe(true);
  });

  test('load xml "": a new, empty diagram; the File menu has no New / Open / Share', async ({ page, baseURL }) => {
    const frame = await openHost(page, baseURL!);
    await send(page, { action: 'load', xml: '', title: 'Nowy diagram' });
    const loaded = await waitFor(page, 'load');
    expect(cellCount(String(loaded.xml))).toBe(2);
    await frame.locator('.menu-item[data-menu="file"]').click();
    for (const action of ['new', 'open', 'share', 'saveAs', 'importDrawio', 'compare', 'print']) {
      await expect(frame.locator(`.menu-dropdown-item[data-action="${action}"]`)).toBeHidden();
    }
    await expect(frame.locator('.menu-dropdown-item[data-action="save"]')).toBeVisible();
  });
});
