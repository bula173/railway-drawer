import { describe, expect, it } from 'vitest';
import { dataUrlToBlob } from '../data-url';

describe('dataUrlToBlob', () => {
  it('decodes base64 with its type', async () => {
    const blob = dataUrlToBlob('data:image/png;base64,iVBORw0K');
    expect(blob.type).toBe('image/png');
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  });

  it('decodes percent-encoded text', async () => {
    const blob = dataUrlToBlob('data:text/plain,a%20b');
    expect(blob.type).toBe('text/plain');
    expect(await blob.text()).toBe('a b');
  });

  it('rejects other URLs', () => {
    expect(() => dataUrlToBlob('https://example.org/x.png')).toThrow('Not a data URL');
  });
});
