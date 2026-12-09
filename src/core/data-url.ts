/**
 * A `data:` URL as a Blob, decoded in place. Not `fetch(dataUrl)`: a host page's CSP `connect-src 'self'` (the embed
 * mode, docs/architecture/embed.md) does not allow fetching data: URLs.
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) throw new Error('Not a data URL');
  const [, type, base64, payload] = match;
  if (!base64) return new Blob([decodeURIComponent(payload)], { type: type || 'text/plain' });
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}
