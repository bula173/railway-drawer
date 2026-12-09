/**
 * The embed PACKAGE (`npm run build:embed` -> dist-embed/railway-drawer-embed, docs/architecture/embed.md) served the
 * way ALM OS serves ReqManTool's diagram editor (crates/reqman-plugin/src/view_bundle.rs): below an arbitrary base
 * path (`/plugin/reqman/drawio/`), with its content types, `Access-Control-Allow-Origin: *` and its editor CSP
 * WITHOUT 'unsafe-eval' (plus a report-uri), framed by a host page of the same server in a sandboxed iframe.
 * The whole xmlpng flow must work with no CSP violation, no failed request and no request outside the plugin.
 *
 * Like almos behind Cloudflare Access: a sandboxed page's fetch()/XHR carry no cookies, so the server answers every
 * fetch/XHR (`Sec-Fetch-Dest: empty`) with a redirect to a login page. The embed build makes none: the railway
 * libraries, stencil sets and templates are in its chunks (src/core/public-text.ts), and the palettes load.
 * Also ReqManTool's window mode: the page opened with window.open and served with the CSP `sandbox …`.
 * Needs the package (in CI the e2e job runs `npm run build:embed`); skipped locally when it is not built.
 */
import { expect, test } from '@playwright/test';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import type { Page } from '@playwright/test';
import { DRAWIO_FILE, PARAMS, UNKNOWN_STYLE, cellCount, exportedPng, hostPage, hostWindowPage, send, waitFor, xmlpng } from './embed-host';

const PACKAGE_DIR = path.resolve('dist-embed/railway-drawer-embed');
const PLUGIN = '/plugin/reqman/';
const EDITOR = `${PLUGIN}drawio/`;
const REPORTS = `${PLUGIN}csp-report`;

/** ALM OS's DRAWIO_CSP without 'unsafe-eval', reporting to this server. */
const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; " +
  `form-action 'none'; report-uri ${REPORTS}`;

/** view_bundle.rs content_type. */
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json', map: 'application/json', svg: 'image/svg+xml',
  png: 'image/png', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', txt: 'text/plain; charset=utf-8',
  xml: 'application/xml', gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', ttf: 'font/ttf',
  otf: 'font/otf', eot: 'application/vnd.ms-fontobject', wasm: 'application/wasm',
};

const built = fs.existsSync(path.join(PACKAGE_DIR, 'index.html'));
test.skip(!built && !process.env.CI, 'no embed package: npm run build:embed');

let server: http.Server;
let origin = '';
const cspReports: string[] = [];

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST' && url.pathname === REPORTS) {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        cspReports.push(body);
        res.writeHead(204).end();
      });
      return;
    }
    if (url.pathname === `${PLUGIN}view/index.html`) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(hostPage(`../drawio/index.html?${PARAMS}`));
      return;
    }
    if (url.pathname === `${PLUGIN}view/window.html`) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(hostWindowPage(`../drawio/index.html?${PARAMS}&window=1`));
      return;
    }
    // Cloudflare Access without its cookie: fetch()/XHR from the opaque origin get the login redirect
    if (req.headers['sec-fetch-dest'] === 'empty') {
      res.writeHead(302, { location: 'https://login.invalid/cdn-cgi/access/login' }).end();
      return;
    }
    const rest = decodeURIComponent(url.pathname.startsWith(EDITOR) ? url.pathname.slice(EDITOR.length) : '');
    const file = path.join(PACKAGE_DIR, rest || 'index.html');
    if (!url.pathname.startsWith(EDITOR) || rest.split('/').includes('..') || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    // ReqManTool's window mode serves the page itself sandboxed (an opaque origin, like the frame)
    const sandbox = rest === 'index.html' && url.searchParams.get('window') === '1' ? '; sandbox allow-scripts allow-downloads' : '';
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream',
      'content-security-policy': CSP + sandbox,
      'access-control-allow-origin': '*',
    });
    res.end(fs.readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

/** The fixture plus a shape of a draw.io stencil set (stencils/electrical/resistors.xml: a chunk of the embed build). */
const FILE = DRAWIO_FILE.replace(
  '</root>',
  '<mxCell id="res" value="" style="shape=mxgraph.electrical.resistors.attenuator;html=1;" vertex="1" parent="1">' +
    '<mxGeometry x="300" y="40" width="100" height="60" as="geometry"/></mxCell></root>'
);

/** Records what the page requests: every URL, fetch/XHR, failures (incl. HTTP >= 400 and redirects), CSP messages. */
function watch(page: Page): { requests: string[]; fetches: string[]; failed: string[]; csp: string[] } {
  const seen = { requests: [] as string[], fetches: [] as string[], failed: [] as string[], csp: [] as string[] };
  page.context().on('request', (req) => {
    seen.requests.push(req.url());
    if (['fetch', 'xhr'].includes(req.resourceType()) && req.url().startsWith(origin)) seen.fetches.push(req.url());
  });
  page.context().on('requestfailed', (req) => seen.failed.push(`${req.url()} ${req.failure()?.errorText ?? ''}`));
  page.context().on('response', (res) => {
    if (res.status() >= 300) seen.failed.push(`${res.url()} ${res.status()}`);
  });
  page.on('console', (msg) => {
    if (/Content Security Policy|unsafe-eval/i.test(msg.text())) seen.csp.push(msg.text());
  });
  return seen;
}

function expectClean(seen: ReturnType<typeof watch>): void {
  expect(seen.requests.filter((url) => !url.startsWith(`${origin}${PLUGIN}`) && !url.startsWith('data:') && !url.startsWith('blob:'))).toEqual([]);
  expect(seen.fetches).toEqual([]);
  expect(seen.failed).toEqual([]);
  expect(seen.csp).toEqual([]);
  expect(cspReports).toEqual([]);
}

test('the built package below a sub-path, ALM headers, CSP without unsafe-eval, fetch answered by a login redirect: palettes, stencils, load xmlpng → edit → Save → export → Close', async ({ page }) => {
  const seen = watch(page);
  await page.goto(`${origin}${PLUGIN}view/index.html`);
  await waitFor(page, 'init');
  const frame = page.frameLocator('#editor');
  const bar = frame.locator('[data-testid="embed-bar"]');
  await expect(bar.locator('button:visible')).toHaveText(['Zapisz', 'Zapisz i zamknij', 'Zamknij']);

  // The railway libraries (fetched by the standalone site) load from the bundle
  const palettes = frame.locator('#drawio-palette-container');
  for (const id of ['ertms', 'etcs-extra', 'rail-pl', 'track-layout']) {
    const section = palettes.locator(`section[data-palette-id="${id}"]`);
    if (!(await section.locator('.rd-dp-body').isVisible())) await section.locator('.rd-dp-header').click();
    await expect(section.locator('.rd-dp-item').first(), id).toBeVisible();
    await expect(section.getByText('Could not load this palette')).toHaveCount(0);
  }

  await send(page, { action: 'load', autosave: 0, saveAndExit: '1', title: 'REQ-12 Diagram', xmlpng: xmlpng(FILE) });
  await waitFor(page, 'load');
  // the stencil set of the electrical shape came as a chunk
  await expect.poll(() => seen.requests.some((url) => /\/assets\/resistors-[^/]+\.js$/.test(url))).toBe(true);
  const shape = frame.locator('#drawio-palette-container section[data-palette-id="general"] .rd-dp-item').first();
  await expect(shape).toBeVisible();
  await shape.dragTo(frame.locator('#graph-container'));
  await expect(bar).toHaveAttribute('data-modified', 'true');

  await bar.getByRole('button', { name: 'Zapisz', exact: true }).click();
  const xml = String((await waitFor(page, 'save')).xml);
  expect(xml).toContain(`style="${UNKNOWN_STYLE}"`);
  expect(cellCount(xml)).toBe(cellCount(FILE) + 1);

  await send(page, { action: 'export', format: 'xmlpng', xml, spinKey: 'saving', scale: 1, border: 8, background: '#ffffff' });
  const { image, mxfile } = exportedPng(String((await waitFor(page, 'export')).data));
  expect(image.width).toBeGreaterThan(100);
  expect(mxfile).toBe(xml);

  await send(page, { action: 'status', message: 'Wstawiono do tekstu', modified: false });
  await bar.getByRole('button', { name: 'Zamknij', exact: true }).click();
  expect((await waitFor(page, 'exit')).modified).toBe(false);
  expectClean(seen);
});

test('the built package in a window of its own (window.open, CSP sandbox): Save and close → export → the window closes', async ({ page }) => {
  const seen = watch(page);
  await page.goto(`${origin}${PLUGIN}view/window.html`);
  const popupPromise = page.waitForEvent('popup');
  await page.evaluate(() => (window as unknown as { openEditor(): void }).openEditor());
  const popup = await popupPromise;
  await waitFor(page, 'init');
  expect(await popup.evaluate(() => window.origin)).toBe('null');
  await send(page, { action: 'load', title: 'REQ-15', xml: DRAWIO_FILE });
  await waitFor(page, 'load');
  const closed = popup.waitForEvent('close');
  await popup.locator('[data-testid="embed-bar"]').getByRole('button', { name: 'Zapisz i zamknij' }).click();
  const saved = await waitFor(page, 'save');
  expect(saved.exit).toBe(true);
  await send(page, { action: 'export', format: 'xmlpng', xml: saved.xml, scale: 1, border: 8, background: '#ffffff' });
  expect(exportedPng(String((await waitFor(page, 'export')).data)).mxfile).toBe(saved.xml);
  await closed;
  expectClean(seen);
});
