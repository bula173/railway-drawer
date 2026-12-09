import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicFileNotFoundError, fetchPublicText, publicPath } from '../public-text';

describe('public-text', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['./libraries/ertms.xml', './', 'libraries/ertms.xml'],
    ['/railway-drawer/stencils/aws/a%20b.xml', '/railway-drawer/', 'stencils/aws/a b.xml'],
    ['stencils/basic.xml?v=1', './', 'stencils/basic.xml'],
    ['/templates/subset-026/index.json', '/', 'templates/subset-026/index.json'],
  ])('publicPath(%s, %s) = %s', (url, base, expected) => {
    expect(publicPath(url, base)).toBe(expected);
  });

  it.each([['https://example.org/libraries/x.xml'], ['//cdn/x.xml'], ['data:text/plain,x'], ['./'], ['./../secret.xml']])(
    'publicPath(%s) is null (not a file of public/)',
    (url) => {
      expect(publicPath(url, './')).toBeNull();
    }
  );

  it('the standalone build fetches: text, a 404 as PublicFileNotFoundError, other errors as Error', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('ok.xml') ? new Response('<x/>') : new Response('', { status: url.endsWith('missing.xml') ? 404 : 500 })
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchPublicText('./libraries/ok.xml')).resolves.toBe('<x/>');
    await expect(fetchPublicText('./libraries/missing.xml')).rejects.toBeInstanceOf(PublicFileNotFoundError);
    const other = await fetchPublicText('./libraries/broken.xml').catch((e: unknown) => e);
    expect(other).toBeInstanceOf(Error);
    expect(other).not.toBeInstanceOf(PublicFileNotFoundError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
