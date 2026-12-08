/**
 * @file png-mxfile.ts
 * @brief draw.io's "PNG with a copy of the diagram" (`xmlpng`): the `<mxfile>` kept in a PNG text chunk
 *        keyed `mxfile`.
 * @details
 * Writing follows draw.io (`Editor.writeGraphModelToPng`): one `tEXt` chunk `mxfile` holding
 * `encodeURIComponent(xml)` (pure ASCII, so Latin-1 safe), inserted before the first `IDAT`, where readers
 * that stop at the image data (ReqManTool, draw.io) find it. Any earlier `mxfile` text chunk is dropped.
 *
 * Reading accepts what draw.io and other writers produce: `tEXt` (URL-encoded once or twice, or raw UTF-8
 * bytes), `zTXt` (zlib) and `iTXt` (UTF-8, compressed or not), anywhere before `IEND`.
 */
import { crc32 } from '../core/crc32';
import { inflateZlibBytes } from './deflate-stream';

/** The prefix of a PNG `data:` URL. */
export const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

/** The text chunk key draw.io keeps its file under. */
export const MXFILE_KEY = 'mxfile';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** One chunk of a PNG: its type, the offset of its length field and its data. */
interface PngChunk {
  type: string;
  start: number;
  end: number;
  data: Uint8Array;
}

/** Whether `bytes` starts with the PNG signature. */
export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && SIGNATURE.every((b, i) => bytes[i] === b);
}

function readUint32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) >>> 0) + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3];
}

function writeUint32(out: Uint8Array, at: number, value: number): void {
  out[at] = (value >>> 24) & 0xff;
  out[at + 1] = (value >>> 16) & 0xff;
  out[at + 2] = (value >>> 8) & 0xff;
  out[at + 3] = value & 0xff;
}

/** The chunks of a PNG up to and including `IEND`; stops at a truncated chunk. */
function chunks(bytes: Uint8Array): PngChunk[] {
  const out: PngChunk[] = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = readUint32(bytes, at);
    const end = at + 12 + length;
    if (end > bytes.length) break;
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    out.push({ type, start: at, end, data: bytes.subarray(at + 8, at + 8 + length) });
    if (type === 'IEND') break;
    at = end;
  }
  return out;
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}

/** The keyword of a text chunk (before its NUL), and the offset after the NUL; null without one. */
function keyword(data: Uint8Array): { key: string; rest: number } | null {
  const nul = data.indexOf(0);
  if (nul <= 0 || nul > 79) return null;
  return { key: latin1(data.subarray(0, nul)), rest: nul + 1 };
}

/** draw.io's text: URL-decoded (it may be encoded once or twice) when it is URL-encoded. */
function decodeText(text: string): string | null {
  let value = text;
  try {
    for (let i = 0; i < 2 && value.startsWith('%'); i++) value = decodeURIComponent(value);
  } catch {
    return null;
  }
  return value;
}

/** The diagram text of one `mxfile` chunk, or null when it is unreadable. */
async function chunkText(type: string, data: Uint8Array, rest: number, limit: number): Promise<string | null> {
  const utf8 = new TextDecoder('utf-8', { fatal: false });
  if (type === 'tEXt') {
    const raw = data.subarray(rest);
    const text = latin1(raw);
    if (text.startsWith('%')) return decodeText(text);
    // Written raw: the file's UTF-8 bytes.
    return utf8.decode(raw);
  }
  if (type === 'zTXt') {
    if (data[rest] !== 0) return null;
    const inflated = await inflateZlibBytes(data.subarray(rest + 1), limit);
    return decodeText(utf8.decode(inflated));
  }
  if (type === 'iTXt') {
    const compressed = data[rest] === 1;
    if (compressed && data[rest + 1] !== 0) return null;
    let at = rest + 2;
    const lang = data.indexOf(0, at);
    if (lang < 0) return null;
    const translated = data.indexOf(0, lang + 1);
    if (translated < 0) return null;
    at = translated + 1;
    const body = compressed ? await inflateZlibBytes(data.subarray(at), limit) : data.subarray(at);
    return decodeText(utf8.decode(body));
  }
  return null;
}

/**
 * The draw.io file a PNG carries in a text chunk keyed `mxfile` (`tEXt`, `zTXt` or `iTXt`), or null when it
 * carries none (or an unreadable one). `limit` caps inflated data (deflate bombs).
 */
export async function readPngMxfile(bytes: Uint8Array, limit = 4 * 1024 * 1024): Promise<string | null> {
  if (!isPng(bytes)) return null;
  for (const chunk of chunks(bytes)) {
    if (chunk.type !== 'tEXt' && chunk.type !== 'zTXt' && chunk.type !== 'iTXt') continue;
    const kw = keyword(chunk.data);
    if (!kw || kw.key !== MXFILE_KEY) continue;
    try {
      const text = await chunkText(chunk.type, chunk.data, kw.rest, limit);
      if (text && text.trim()) return text;
    } catch {
      return null;
    }
  }
  return null;
}

function textChunk(key: string, value: string): Uint8Array {
  const body = new Uint8Array(key.length + 1 + value.length);
  for (let i = 0; i < key.length; i++) body[i] = key.charCodeAt(i);
  body[key.length] = 0;
  for (let i = 0; i < value.length; i++) body[key.length + 1 + i] = value.charCodeAt(i) & 0xff;
  const out = new Uint8Array(12 + body.length);
  writeUint32(out, 0, body.length);
  const typed = new Uint8Array(4 + body.length);
  typed.set([0x74, 0x45, 0x58, 0x74], 0); // tEXt
  typed.set(body, 4);
  out.set(typed, 4);
  writeUint32(out, 8 + body.length, crc32(typed));
  return out;
}

/**
 * The PNG with `xml` kept as draw.io keeps it: a `tEXt` chunk `mxfile` = `encodeURIComponent(xml)` before
 * the first `IDAT`; earlier `mxfile` text chunks are dropped. Throws on bytes that are no PNG.
 */
export function writePngMxfile(png: Uint8Array, xml: string): Uint8Array {
  if (!isPng(png)) throw new Error('Not a PNG');
  const list = chunks(png);
  const idat = list.findIndex((c) => c.type === 'IDAT');
  if (idat < 0) throw new Error('PNG has no image data');
  const chunk = textChunk(MXFILE_KEY, encodeURIComponent(xml));
  const parts: Uint8Array[] = [png.subarray(0, 8)];
  list.forEach((c, i) => {
    if (i === idat) parts.push(chunk);
    const isOldDiagram = (c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt') && keyword(c.data)?.key === MXFILE_KEY;
    if (!isOldDiagram) parts.push(png.subarray(c.start, c.end));
  });
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The bytes of a `data:image/png;base64,…` URL, or null when it is not one. */
export function pngDataUrlToBytes(url: string): Uint8Array | null {
  if (!url.startsWith(PNG_DATA_URL_PREFIX)) return null;
  try {
    const binary = atob(url.slice(PNG_DATA_URL_PREFIX.length));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** A `data:image/png;base64,…` URL of PNG bytes. */
export function bytesToPngDataUrl(bytes: Uint8Array): string {
  return PNG_DATA_URL_PREFIX + btoa(latin1(bytes));
}
