/**
 * A small PDF reader for the unit tests (same approach as tests/e2e/print-sheets.spec.ts): objects,
 * Flate streams, the fonts' ToUnicode maps and the text shown on each page (Tj / TJ), so text in the
 * embedded DejaVu fonts (Polish letters) can be asserted.
 */
import { inflateSync, constants as zlib } from 'node:zlib';

interface PdfObject {
  dict: string;
  stream: Buffer | null;
}

function pdfObjects(bytes: Buffer): Map<number, PdfObject> {
  const raw = bytes.toString('latin1');
  const out = new Map<number, PdfObject>();
  const re = /(\d+) 0 obj\b([\s\S]*?)\bendobj/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const body = m[2];
    const at = body.indexOf('stream');
    if (at < 0) {
      out.set(Number(m[1]), { dict: body, stream: null });
      continue;
    }
    const dict = body.slice(0, at);
    let start = at + 6;
    if (body[start] === '\r') start++;
    if (body[start] === '\n') start++;
    const end = body.lastIndexOf('endstream');
    let data = Buffer.from(body.slice(start, end), 'latin1');
    if (/\/FlateDecode/.test(dict)) data = inflateSync(data, { finishFlush: zlib.Z_SYNC_FLUSH });
    out.set(Number(m[1]), { dict, stream: data });
  }
  return out;
}

function hexToUtf16(hex: string): string {
  let s = '';
  for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return s;
}

function parseCmap(text: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const block of text.match(/beginbfchar([\s\S]*?)endbfchar/g) ?? []) {
    for (const m of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(m[1], 16), hexToUtf16(m[2]));
  }
  for (const block of text.match(/beginbfrange([\s\S]*?)endbfrange/g) ?? []) {
    for (const m of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      const a = parseInt(m[1], 16);
      const b = parseInt(m[2], 16);
      const base = parseInt(m[3], 16);
      for (let c = a; c <= b; c++) map.set(c, String.fromCharCode(base + c - a));
    }
  }
  return map;
}

/** The text shown on each page, in page order (standard fonts as Latin-1). */
export function pdfPageTexts(input: ArrayBuffer | Uint8Array | Buffer): string[] {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input instanceof ArrayBuffer ? new Uint8Array(input) : input);
  const objects = pdfObjects(bytes);
  const fontMaps = new Map<string, Map<number, string> | null>();
  const resourceFonts = new Map<string, number>();
  for (const [, obj] of objects) {
    for (const m of obj.dict.matchAll(/\/(F\d+)\s+(\d+) 0 R/g)) resourceFonts.set(m[1], Number(m[2]));
  }
  for (const [name, id] of resourceFonts) {
    const font = objects.get(id);
    const toUnicode = font ? /\/ToUnicode\s+(\d+) 0 R/.exec(font.dict) : null;
    const cmap = toUnicode ? objects.get(Number(toUnicode[1]))?.stream?.toString('latin1') : null;
    fontMaps.set(name, cmap ? parseCmap(cmap) : null);
  }
  const decode = (hex: string, map: Map<number, string> | null | undefined): string => {
    if (!map) return Buffer.from(hex, 'hex').toString('latin1');
    let s = '';
    for (let i = 0; i + 4 <= hex.length; i += 4) s += map.get(parseInt(hex.slice(i, i + 4), 16)) ?? '';
    return s;
  };
  const unescape = (s: string): string => s.replace(/\\([()\\])/g, '$1');
  const pages: string[] = [];
  for (const [, obj] of objects) {
    if (!/\/Type\s*\/Page[^s]/.test(obj.dict)) continue;
    const contents = /\/Contents\s+(\d+) 0 R/.exec(obj.dict);
    const stream = contents ? objects.get(Number(contents[1]))?.stream?.toString('latin1') : null;
    if (!stream) {
      pages.push('');
      continue;
    }
    let font: string | null = null;
    let text = '';
    const tokens = /\/(F\d+)\s+[\d.]+\s+Tf|<([0-9a-fA-F]*)>\s*Tj|\[((?:[^\]\\]|\\.)*)\]\s*TJ|\(((?:[^)\\]|\\.)*)\)\s*Tj|\bET\b/g;
    for (let m = tokens.exec(stream); m; m = tokens.exec(stream)) {
      if (m[1]) font = m[1];
      else if (m[2] !== undefined) text += decode(m[2], font ? fontMaps.get(font) : null);
      else if (m[3] !== undefined) {
        for (const part of m[3].matchAll(/<([0-9a-fA-F]*)>|\(((?:[^)\\]|\\.)*)\)/g)) text += part[1] !== undefined ? decode(part[1], font ? fontMaps.get(font) : null) : unescape(part[2]);
      } else if (m[4] !== undefined) text += unescape(m[4]);
      else text += '\n';
    }
    pages.push(text);
  }
  return pages;
}

/** Base64 of a DejaVu TTF of the pinned package (the real fonts, as the app embeds them). */
export async function dejaVuFiles(): Promise<{ sans: string; sansBold: string; mono: string }> {
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const read = (name: string): string => readFileSync(require.resolve(`dejavu-fonts-ttf/ttf/${name}`)).toString('base64');
  return { sans: read('DejaVuSans.ttf'), sansBold: read('DejaVuSans-Bold.ttf'), mono: read('DejaVuSansMono.ttf') };
}

/** The entries of a ZIP (XLSX) as text, by name (local headers; stored or deflated). */
export async function readZipText(bytes: Uint8Array): Promise<Map<string, string>> {
  const { inflateRawSync } = await import('node:zlib');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  let pos = 0;
  while (pos + 30 <= bytes.length && view.getUint32(pos, true) === 0x04034b50) {
    const method = view.getUint16(pos + 8, true);
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extra = view.getUint16(pos + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    const start = pos + 30 + nameLen + extra;
    const raw = bytes.subarray(start, start + size);
    out.set(name, new TextDecoder().decode(method === 0 ? raw : new Uint8Array(inflateRawSync(raw))));
    pos = start + size;
  }
  return out;
}
