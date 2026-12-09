/**
 * The host page of the embed specs (embed.spec.ts, embed-package.spec.ts; docs/architecture/embed.md): ReqManTool's
 * frame (view/src/components/DrawioEditorModal.tsx) and message handling, the PNG helpers of its xmlpng flow.
 */
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';

/** ReqManTool's editor parameters (drawio.ts editorParams, lang pl). */
export const PARAMS =
  'embed=1&proto=json&spin=1&libraries=1&saveAndExit=1&noSaveBtn=0&noExitBtn=0&modified=unsavedChanges&lang=pl&ui=kennedy&stealth=1&lockdown=1&pwa=0&plugins=0';
export const PNG_PREFIX = 'data:image/png;base64,';
/** A 1x1 PNG, as draw.io keeps a pasted picture in a style: `data:image/png,<base64>` (no ';base64'). */
export const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
export const UNKNOWN_STYLE = 'shape=mxgraph.vendor.notAShapeOfThisApp;whiteSpace=wrap;html=1;fillColor=#dae8fc;';
const IMAGE_STYLE = `shape=image;imageAspect=0;aspect=fixed;verticalLabelPosition=bottom;verticalAlign=top;image=data:image/png,${PIXEL};`;
/** A diagram saved by plain draw.io: a shape this app does not know and a picture (ReqManTool "Edit as diagram"). */
export const DRAWIO_FILE =
  '<mxfile host="app.diagrams.net" version="24.7.17"><diagram id="pg1" name="Page-1"><mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" ' +
  'tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="1169" math="0" shadow="0"><root>' +
  '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
  `<mxCell id="u1" value="Vendor box" style="${UNKNOWN_STYLE}" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>` +
  `<mxCell id="pic" value="" style="${IMAGE_STYLE}" vertex="1" parent="1"><mxGeometry x="220" y="40" width="40" height="40" as="geometry"/></mxCell>` +
  '</root></mxGraphModel></diagram></mxfile>';

export type Message = Record<string, unknown>;

/** The host page: ReqManTool's frame and message handling, recording the editor's events in `window.msgs`. */
export function hostPage(editorUrl: string, size = { width: 1400, height: 860 }): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>host</title></head><body style="margin:0">
<iframe id="editor" sandbox="allow-scripts allow-downloads" title="Diagram editor" style="border:0;width:${size.width}px;height:${size.height}px" src="${editorUrl}"></iframe>
<script>
  window.msgs = [];
  const frame = document.getElementById('editor');
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || typeof e.data !== 'string') return;
    try { window.msgs.push(JSON.parse(e.data)); } catch (err) { window.msgs.push({ bad: String(e.data) }); }
  });
  window.send = (action) => frame.contentWindow.postMessage(JSON.stringify(action), '*');
</script></body></html>`;
}

/**
 * The host page of ReqManTool's window mode: `window.openEditor()` opens the editor with window.open (the page is
 * served with the CSP `sandbox allow-scripts allow-downloads`, so the window has an opaque origin too); the same
 * `window.msgs` / `window.send` as the frame host, talking to that window.
 */
export function hostWindowPage(editorUrl: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>host</title></head><body>
<script>
  window.msgs = [];
  let editor = null;
  window.openEditor = () => { editor = window.open(${JSON.stringify(editorUrl)}, 'rd-editor', 'width=1100,height=820'); };
  window.addEventListener('message', (e) => {
    if (!editor || e.source !== editor || typeof e.data !== 'string') return;
    try { window.msgs.push(JSON.parse(e.data)); } catch (err) { window.msgs.push({ bad: String(e.data) }); }
  });
  window.send = (action) => editor.postMessage(JSON.stringify(action), '*');
  window.editorClosed = () => !editor || editor.closed;
</script></body></html>`;
}

/** A PNG (pngjs) carrying `xml` in a tEXt chunk `mxfile`, as draw.io writes it (before the image data). */
export function xmlpng(xml: string): string {
  const png = new PNG({ width: 8, height: 8 });
  png.data.fill(255);
  const bytes = PNG.sync.write(png);
  const body = Buffer.concat([Buffer.from('mxfile\0', 'latin1'), Buffer.from(encodeURIComponent(xml), 'latin1')]);
  const typed = Buffer.concat([Buffer.from('tEXt', 'latin1'), body]);
  const chunk = Buffer.alloc(12 + body.length);
  chunk.writeUInt32BE(body.length, 0);
  typed.copy(chunk, 4);
  chunk.writeUInt32BE(zlib.crc32(typed), 8 + body.length);
  const ihdrEnd = 8 + 12 + 13;
  return PNG_PREFIX + Buffer.concat([bytes.subarray(0, ihdrEnd), chunk, bytes.subarray(ihdrEnd)]).toString('base64');
}

/** ReqManTool's reader (drawio.ts mxfileOfPng): the tEXt `mxfile` before the first IDAT. */
export function reqmanMxfileOfPng(binary: string): string | null {
  if (binary.slice(0, 8) !== '\x89PNG\r\n\x1a\n') return null;
  let at = 8;
  while (at + 8 <= binary.length) {
    const len = ((binary.charCodeAt(at) << 24) >>> 0) + (binary.charCodeAt(at + 1) << 16) + (binary.charCodeAt(at + 2) << 8) + binary.charCodeAt(at + 3);
    const kind = binary.slice(at + 4, at + 8);
    const data = binary.slice(at + 8, at + 8 + len);
    if (kind === 'tEXt') {
      const nul = data.indexOf('\0');
      if (nul > 0 && data.slice(0, nul) === 'mxfile') {
        let text = data.slice(nul + 1);
        for (let i = 0; i < 2 && text.startsWith('%'); i++) text = decodeURIComponent(text);
        return text;
      }
    }
    if (kind === 'IDAT' || kind === 'IEND') return null;
    at += 12 + len;
  }
  return null;
}

/** The exported `data` (a PNG data URL) as checked by ReqManTool: the PNG and the file it carries. */
export function exportedPng(data: string): { image: PNG; mxfile: string | null } {
  expect(data.startsWith(PNG_PREFIX)).toBe(true);
  expect(data.length).toBeLessThanOrEqual(2_800_000);
  const bytes = Buffer.from(data.slice(PNG_PREFIX.length), 'base64');
  return { image: PNG.sync.read(bytes), mxfile: reqmanMxfileOfPng(bytes.toString('latin1')) };
}

export async function messages(page: Page): Promise<Message[]> {
  return page.evaluate(() => (window as unknown as { msgs: Message[] }).msgs);
}

export async function waitFor(page: Page, event: string, count = 1): Promise<Message> {
  await expect.poll(async () => (await messages(page)).filter((m) => m.event === event).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(count);
  return (await messages(page)).filter((m) => m.event === event)[count - 1];
}

export async function send(page: Page, action: Message): Promise<void> {
  await page.evaluate((a) => (window as unknown as { send(a: unknown): void }).send(a), action);
}

export function cellCount(xml: string): number {
  return (xml.match(/<mxCell\b/g) ?? []).length;
}
