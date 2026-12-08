/**
 * The embed PACKAGE (`npm run build:embed` -> dist-embed/railway-drawer-embed, docs/architecture/embed.md) served the
 * way ALM OS serves ReqManTool's diagram editor (crates/reqman-plugin/src/view_bundle.rs): below an arbitrary base
 * path (`/plugin/reqman/drawio/`), with its content types, `Access-Control-Allow-Origin: *` and its editor CSP
 * WITHOUT 'unsafe-eval' (plus a report-uri), framed by a host page of the same server in a sandboxed iframe.
 * The whole xmlpng flow must work with no CSP violation, no failed request and no request outside the plugin.
 * Needs the package (in CI the e2e job packs the verify job's dist/); skipped locally when it is not built.
 */
import { expect, test } from '@playwright/test';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { DRAWIO_FILE, PARAMS, UNKNOWN_STYLE, cellCount, exportedPng, hostPage, send, waitFor, xmlpng } from './embed-host';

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
    const rest = decodeURIComponent(url.pathname.startsWith(EDITOR) ? url.pathname.slice(EDITOR.length) : '');
    const file = path.join(PACKAGE_DIR, rest || 'index.html');
    if (!url.pathname.startsWith(EDITOR) || rest.split('/').includes('..') || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream',
      'content-security-policy': CSP,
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

test('the built package below a sub-path, ALM headers, CSP without unsafe-eval: load xmlpng → edit → Save → export → Close', async ({ page }) => {
  const requests: string[] = [];
  const failed: string[] = [];
  const cspConsole: string[] = [];
  page.on('request', (req) => requests.push(req.url()));
  page.on('requestfailed', (req) => failed.push(`${req.url()} ${req.failure()?.errorText ?? ''}`));
  page.on('response', (res) => {
    if (res.status() >= 400) failed.push(`${res.url()} ${res.status()}`);
  });
  page.on('console', (msg) => {
    if (/Content Security Policy|unsafe-eval/i.test(msg.text())) cspConsole.push(msg.text());
  });

  await page.goto(`${origin}${PLUGIN}view/index.html`);
  await waitFor(page, 'init');
  const frame = page.frameLocator('#editor');
  const bar = frame.locator('[data-testid="embed-bar"]');
  await expect(bar.locator('button:visible')).toHaveText(['Zapisz', 'Zapisz i zamknij', 'Zamknij']);

  await send(page, { action: 'load', autosave: 0, saveAndExit: '1', title: 'REQ-12 Diagram', xmlpng: xmlpng(DRAWIO_FILE) });
  await waitFor(page, 'load');
  const shape = frame.locator('#drawio-palette-container section[data-palette-id="general"] .rd-dp-item').first();
  await expect(shape).toBeVisible();
  await shape.dragTo(frame.locator('#graph-container'));
  await expect(bar).toHaveAttribute('data-modified', 'true');

  await bar.getByRole('button', { name: 'Zapisz', exact: true }).click();
  const xml = String((await waitFor(page, 'save')).xml);
  expect(xml).toContain(`style="${UNKNOWN_STYLE}"`);
  expect(cellCount(xml)).toBe(cellCount(DRAWIO_FILE) + 1);

  await send(page, { action: 'export', format: 'xmlpng', xml, spinKey: 'saving', scale: 1, border: 8, background: '#ffffff' });
  const { image, mxfile } = exportedPng(String((await waitFor(page, 'export')).data));
  expect(image.width).toBeGreaterThan(100);
  expect(mxfile).toBe(xml);

  await send(page, { action: 'status', message: 'Wstawiono do tekstu', modified: false });
  await bar.getByRole('button', { name: 'Zamknij', exact: true }).click();
  expect((await waitFor(page, 'exit')).modified).toBe(false);

  expect(requests.filter((url) => !url.startsWith(`${origin}${PLUGIN}`) && !url.startsWith('data:') && !url.startsWith('blob:'))).toEqual([]);
  // The fixture's unknown shape (mxgraph.vendor.*) makes the stencil engine look for a set the package does not have
  expect(failed.filter((entry) => !entry.startsWith(`${origin}${EDITOR}stencils/vendor.xml `))).toEqual([]);
  expect(cspConsole).toEqual([]);
  expect(cspReports).toEqual([]);
});
