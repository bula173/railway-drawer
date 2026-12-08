/**
 * @file preview-fit.ts
 * @brief How a palette entry is fitted into its tile (pure functions, see thumbnail-renderer.ts).
 *
 * draw.io's Sidebar.createThumb scales every entry to fill the tile. That makes a 12×12 balise as
 * big as a 50×20 signal and shrinks a 455×55 gradient profile or a 345-unit distance arrow to a
 * hairline. Palette tiles therefore use a preview profile (`PreviewProfile`):
 * - `maxScale`: never enlarge beyond this scale, so small symbols keep their size relative to the
 *   other symbols of the section;
 * - `cropShort` / `maxCrop` / `minCropSide`: a wide drawing (gradient profile, platform) is enlarged
 *   until its height reaches `cropShort` of the tile (at most `maxCrop` × the fit scale) and cropped
 *   left and right (centred); thinner drawings (single lines, < `minCropSide` units) and lines /
 *   arrows (see `minEdgeScale`) are not cropped, nor are tall drawings;
 * - `minEdgeScale`: entries made only of loose edges (lines, arrows) are drawn shorter in the
 *   preview, so that they render at least at this scale (arrowheads, dashes and widths stay visible);
 * - `minStrokeWidth`: the hidden graph's minimum SVG stroke width in px while rendering the tile
 *   (the editor and the image exports keep draw.io's 0.1).
 * Only the preview changes: inserted cells keep their exact draw.io styles and sizes.
 */

export interface PreviewProfile {
  /** Cache key part; profiles with the same id must be identical. */
  id: string;
  maxScale?: number;
  cropShort?: number;
  maxCrop?: number;
  minCropSide?: number;
  minEdgeScale?: number;
  minStrokeWidth?: number;
}

export interface FitOptions {
  maxScale?: number;
  /** Enlarge (up to the fit) until the larger side of the drawing is at least this many px. */
  minExtent?: number;
  cropShort?: number;
  maxCrop?: number;
  minCropSide?: number;
}

export interface PreviewFit {
  scale: number;
  /** The drawing is wider than the box (centred, the left and right ends are cut). */
  cropped: boolean;
}

/** Palette tiles of the draw.io palettes: draw.io's fit, visible strokes and edges. */
export const PALETTE_PREVIEW: PreviewProfile = { id: 'p', minEdgeScale: 0.5, minStrokeWidth: 1 };

/** Captioned railway tiles: a common scale cap for small symbols and long drawings cropped. */
export const RAILWAY_PREVIEW: PreviewProfile = {
  id: 'r',
  maxScale: 1.25,
  cropShort: 0.4,
  maxCrop: 2.5,
  minCropSide: 8,
  minEdgeScale: 0.5,
  minStrokeWidth: 1,
};

/**
 * Scale of a drawing of `bw`×`bh` (graph units at scale 1) in a box of `aw`×`ah` px (the tile
 * minus its border), see the file comment.
 */
export function fitPreview(bw: number, bh: number, aw: number, ah: number, opts: FitOptions = {}): PreviewFit {
  bw = Math.max(bw, 1);
  bh = Math.max(bh, 1);
  const fit = Math.min(aw / bw, ah / bh);
  let s = Math.min(fit, opts.maxScale ?? Infinity);
  const big = Math.max(bw, bh);
  if (opts.minExtent && big * s < opts.minExtent) s = Math.min(fit, opts.minExtent / big);
  // only wide drawings are cropped (left and right): tall symbols keep their labels below them
  if (opts.cropShort && aw / bw <= ah / bh) {
    if (bh >= (opts.minCropSide ?? 0) && bh * s < opts.cropShort * ah) {
      const wanted = Math.min((opts.cropShort * ah) / bh, fit * (opts.maxCrop ?? 1), opts.maxScale ?? Infinity);
      if (wanted > s) s = wanted;
    }
  }
  s = Math.floor(s * 100) / 100;
  if (!(s > 0)) s = 0.01;
  return { scale: s, cropped: s > fit + 1e-9 };
}

/**
 * Factor by which the geometry of an edges-only entry is shortened in the preview, so that it
 * fits the box at `minScale` or more (1 when it already does).
 */
export function edgePreviewFactor(bw: number, bh: number, aw: number, ah: number, minScale: number): number {
  const fit = Math.min(aw / Math.max(bw, 1), ah / Math.max(bh, 1));
  return fit >= minScale ? 1 : fit / minScale;
}
