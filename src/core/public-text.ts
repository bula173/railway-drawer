/**
 * Text files of public/ that the app reads at run time (stencil sets, the railway libraries, the SUBSET-026
 * templates): `fetchPublicText(url)` with the URL the caller builds from `import.meta.env.BASE_URL`.
 *
 * The embed build (`vite build --mode embed`, `npm run build:embed`, docs/architecture/embed.md) takes them from
 * the bundle instead: each file is its own lazy `?raw` chunk, loaded with `import()` like every other chunk. A host
 * frames the editor in a sandbox (opaque origin): its fetch() requests carry no cookies, so a host behind a login
 * proxy (Cloudflare Access on almos) answers them with a redirect to its login page, while scripts still load.
 * The embed build makes no fetch/XHR to its own origin at all (tests/e2e/embed-package.spec.ts). The standalone
 * build keeps fetching (no MB of text in its chunks).
 */

const EMBED_BUILD = import.meta.env.MODE === 'embed';

const PUBLIC_PREFIX = '../../public/';

/** The bundled files (embed build only; `{}` otherwise, so the standalone build has none of these chunks). */
const BUNDLED: Record<string, () => Promise<string>> = EMBED_BUILD
  ? import.meta.glob<string>(
      ['../../public/stencils/**/*.xml', '../../public/libraries/*.xml', '../../public/templates/**/*.{json,drawio,xml}'],
      { query: '?raw', import: 'default' }
    )
  : {};

/** The file does not exist (HTTP 404, or not in the embed bundle). */
export class PublicFileNotFoundError extends Error {
  constructor(readonly url: string, detail: string) {
    super(`${detail}: ${url}`);
    this.name = 'PublicFileNotFoundError';
  }
}

/** `url` (`<BASE_URL>dir/file`) as a path below public/ (`dir/file`), or null for another URL. */
export function publicPath(url: string, baseUrl: string = import.meta.env.BASE_URL): string | null {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  let rest: string;
  if (url.startsWith(base)) rest = url.slice(base.length);
  else if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return null;
  else rest = url.replace(/^(?:\.\/|\/)+/, '');
  rest = rest.split(/[?#]/)[0];
  return rest === '' || rest.split('/').includes('..') ? null : decodeURIComponent(rest);
}

/**
 * The text of a public/ file: from the bundle in the embed build, else `fetch(url)`. Throws
 * `PublicFileNotFoundError` for HTTP 404 and for a file the embed build does not have (it never fetches), an Error
 * for other HTTP errors.
 */
export async function fetchPublicText(url: string): Promise<string> {
  if (EMBED_BUILD) {
    const path = publicPath(url);
    const load = path === null ? undefined : BUNDLED[`${PUBLIC_PREFIX}${path}`];
    if (!load) throw new PublicFileNotFoundError(url, 'Not in the embed bundle');
    return load();
  }
  const response = await fetch(url);
  if (response.status === 404) throw new PublicFileNotFoundError(url, 'HTTP 404');
  if (!response.ok) throw new Error(`HTTP ${response.status} loading ${url}`);
  return response.text();
}
