import { describe, expect, it } from 'vitest';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { crc32 } from '../../core/crc32';
import { bytesToPngDataUrl, isPng, pngDataUrlToBytes, readPngMxfile, writePngMxfile } from '../png-mxfile';

const XML =
  '<mxfile host="Railway Drawer"><diagram id="d" name="Strona – 1"><mxGraphModel><root><mxCell id="0"/>' +
  '<mxCell id="1" parent="0"/><mxCell id="2" value="Sygnał S1 &amp; ząb" vertex="1" parent="1">' +
  '<mxGeometry x="10" y="20" width="30" height="40" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>';

/** A small real PNG (pngjs, CRC-checked on read). */
function pngBytes(): Uint8Array {
  const png = new PNG({ width: 3, height: 2 });
  png.data.fill(255);
  return new Uint8Array(PNG.sync.write(png));
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const typed = new Uint8Array(4 + body.length);
  for (let i = 0; i < 4; i++) typed[i] = type.charCodeAt(i);
  typed.set(body, 4);
  const out = new Uint8Array(12 + body.length);
  new DataView(out.buffer).setUint32(0, body.length);
  out.set(typed, 4);
  new DataView(out.buffer).setUint32(8 + body.length, crc32(typed));
  return out;
}

/** `png` with `extra` inserted right after IHDR (before the image data). */
function withChunk(png: Uint8Array, extra: Uint8Array): Uint8Array {
  const ihdrEnd = 8 + 12 + 13;
  const out = new Uint8Array(png.length + extra.length);
  out.set(png.subarray(0, ihdrEnd));
  out.set(extra, ihdrEnd);
  out.set(png.subarray(ihdrEnd), ihdrEnd + extra.length);
  return out;
}

const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** ReqManTool's reader (view/src/components/drawio.ts `mxfileOfPng`), which stops at the image data. */
function reqmanMxfileOfPng(binary: string): string | null {
  if (binary.slice(0, 8) !== '\x89PNG\r\n\x1a\n') return null;
  let at = 8;
  while (at + 8 <= binary.length) {
    const len =
      ((binary.charCodeAt(at) << 24) >>> 0) + (binary.charCodeAt(at + 1) << 16) + (binary.charCodeAt(at + 2) << 8) + binary.charCodeAt(at + 3);
    const kind = binary.slice(at + 4, at + 8);
    const data = binary.slice(at + 8, at + 8 + len);
    if (kind === 'tEXt') {
      const nul = data.indexOf('\0');
      if (nul > 0 && data.slice(0, nul) === 'mxfile') {
        let text = data.slice(nul + 1);
        for (let i = 0; i < 2 && text.startsWith('%'); i++) text = decodeURIComponent(text);
        if (text.startsWith('<')) return text;
        return new TextDecoder().decode(Uint8Array.from(text, (c) => c.charCodeAt(0)));
      }
    }
    if (kind === 'IDAT' || kind === 'IEND') return null;
    at += 12 + len;
  }
  return null;
}

describe('png-mxfile: draw.io xmlpng', () => {
  it('writes the file as draw.io does and reads it back', async () => {
    const png = writePngMxfile(pngBytes(), XML);
    expect(isPng(png)).toBe(true);
    // still a valid PNG (pngjs checks every CRC)
    expect(PNG.sync.read(Buffer.from(png)).width).toBe(3);
    expect(await readPngMxfile(png)).toBe(XML);
    // tEXt chunk before the first IDAT, value = encodeURIComponent(xml)
    const binary = String.fromCharCode(...png);
    const text = binary.indexOf('tEXtmxfile\0');
    expect(text).toBeGreaterThan(0);
    expect(text).toBeLessThan(binary.indexOf('IDAT'));
    expect(binary.slice(text + 11, text + 11 + 20)).toBe(encodeURIComponent(XML).slice(0, 20));
  });

  it('is read by ReqManTool (stops at the image data)', () => {
    const png = writePngMxfile(pngBytes(), XML);
    expect(reqmanMxfileOfPng(String.fromCharCode(...png))).toBe(XML);
  });

  it('replaces an earlier diagram instead of adding a second one', async () => {
    const once = writePngMxfile(pngBytes(), '<mxfile><diagram id="old"/></mxfile>');
    const twice = writePngMxfile(once, XML);
    expect(await readPngMxfile(twice)).toBe(XML);
    expect(String.fromCharCode(...twice).split('tEXtmxfile').length - 1).toBe(1);
  });

  it('reads tEXt encoded twice and tEXt written as raw UTF-8', async () => {
    const twice = withChunk(pngBytes(), chunk('tEXt', bytes('mxfile\0' + encodeURIComponent(encodeURIComponent(XML)))));
    expect(await readPngMxfile(twice)).toBe(XML);
    const raw = new Uint8Array([...bytes('mxfile\0'), ...new TextEncoder().encode(XML)]);
    expect(await readPngMxfile(withChunk(pngBytes(), chunk('tEXt', raw)))).toBe(XML);
  });

  it('reads zTXt (zlib) and iTXt (plain and compressed)', async () => {
    const z = new Uint8Array([...bytes('mxfile\0\0'), ...zlib.deflateSync(Buffer.from(encodeURIComponent(XML)))]);
    expect(await readPngMxfile(withChunk(pngBytes(), chunk('zTXt', z)))).toBe(XML);
    const utf8 = new TextEncoder().encode(XML);
    const plain = new Uint8Array([...bytes('mxfile\0\0\0\0\0'), ...utf8]);
    expect(await readPngMxfile(withChunk(pngBytes(), chunk('iTXt', plain)))).toBe(XML);
    const packed = new Uint8Array([...bytes('mxfile\0\x01\0\0\0'), ...zlib.deflateSync(Buffer.from(utf8))]);
    expect(await readPngMxfile(withChunk(pngBytes(), chunk('iTXt', packed)))).toBe(XML);
  });

  it('caps an inflated zTXt (deflate bomb) and ignores other keys', async () => {
    const bomb = new Uint8Array([...bytes('mxfile\0\0'), ...zlib.deflateSync(Buffer.alloc(100_000, 0x3c))]);
    expect(await readPngMxfile(withChunk(pngBytes(), chunk('zTXt', bomb)), 1000)).toBeNull();
    const other = withChunk(pngBytes(), chunk('tEXt', bytes('Software\0' + encodeURIComponent(XML))));
    expect(await readPngMxfile(other)).toBeNull();
    expect(await readPngMxfile(pngBytes())).toBeNull();
    expect(await readPngMxfile(bytes('not a png'))).toBeNull();
  });

  it('data URLs round-trip', async () => {
    const url = bytesToPngDataUrl(writePngMxfile(pngBytes(), XML));
    expect(url.startsWith('data:image/png;base64,')).toBe(true);
    const back = pngDataUrlToBytes(url);
    expect(back && (await readPngMxfile(back))).toBe(XML);
    expect(pngDataUrlToBytes('data:image/jpeg;base64,AAAA')).toBeNull();
  });
});
