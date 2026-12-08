/**
 * @file embed-mode.ts
 * @brief `?embed=1`: the app is a host page's diagram editor in a frame, speaking draw.io's embed JSON
 *        protocol (src/ui/embed, docs/architecture/embed.md): one document, no browser storage, no
 *        network features. Read once, at load.
 */

function readEmbedMode(): boolean {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get('embed') === '1';
  } catch {
    return false;
  }
}

/** True when the page was opened with `?embed=1`. */
export const EMBED_MODE: boolean = readEmbedMode();
