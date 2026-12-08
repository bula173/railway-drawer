/**
 * Palette tile fit (preview-fit.ts): draw.io's fit, the scale cap of the railway tiles, the crop of
 * wide drawings and the shortened preview of long lines / arrows.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { edgePreviewFactor, fitPreview, PALETTE_PREVIEW, RAILWAY_PREVIEW } from '../preview-fit';
import { ThumbnailRenderer, WIDE_THUMB_WIDTH, THUMB_SIZE } from '../thumbnail-renderer';
import { fallbackEngine } from '../contracts';
import type { PaletteEntry } from '../contracts';

/** The railway tile box: 56×36 minus the 2 px border. */
const AW = 52;
const AH = 32;
const railway = { ...RAILWAY_PREVIEW };

describe('fitPreview', () => {
  it('fits like draw.io without options (aspect kept, floored to 1/100)', () => {
    expect(fitPreview(120, 60, 32, 32)).toEqual({ scale: 0.26, cropped: false });
    expect(fitPreview(12, 12, 32, 32)).toEqual({ scale: 2.66, cropped: false });
  });

  it('caps small symbols at the profile scale: a balise stays smaller than a signal', () => {
    const balise = fitPreview(12, 12, AW, AH, railway);
    const signal = fitPreview(50, 20, AW, AH, railway);
    expect(balise.scale).toBe(1.25);
    expect(signal.scale).toBe(1.04);
    expect(12 * balise.scale).toBeLessThan(20 * signal.scale);
    expect(balise.cropped || signal.cropped).toBe(false);
  });

  it('crops a wide drawing (gradient profile) to a legible height, at most maxCrop × the fit', () => {
    const fit = Math.min(AW / 455, AH / 55);
    const r = fitPreview(455, 55, AW, AH, railway);
    expect(r.cropped).toBe(true);
    expect(r.scale).toBeLessThanOrEqual(fit * 2.5);
    expect(55 * r.scale).toBeGreaterThan(55 * fit * 2);
  });

  it('crops up to the wanted height only', () => {
    // platform 120×16: height 0.4 × 32 = 12.8 px -> scale 0.8 (fit 0.43)
    const r = fitPreview(120, 16, AW, AH, railway);
    expect(r).toEqual({ scale: 0.8, cropped: true });
  });

  it('does not crop thin lines, tall symbols or drawings that fill the height', () => {
    expect(fitPreview(345, 1, AW, AH, railway).cropped).toBe(false);
    expect(fitPreview(12, 36, AW, AH, railway).cropped).toBe(false);
    expect(fitPreview(30, 20, AW, AH, railway).cropped).toBe(false);
    expect(fitPreview(455, 55, AW, AH, PALETTE_PREVIEW).cropped).toBe(false);
  });

  it('minExtent enlarges small drawings past maxScale, never beyond the fit', () => {
    expect(fitPreview(12, 12, 192, 192, { maxScale: 1, minExtent: 72 }).scale).toBe(6);
    expect(fitPreview(300, 100, 192, 192, { maxScale: 1, minExtent: 72 }).scale).toBe(0.64);
    expect(fitPreview(12, 12, 30, 30, { maxScale: 1, minExtent: 72 }).scale).toBe(2.5);
  });

  it('never returns a zero scale', () => {
    expect(fitPreview(1e9, 1, 32, 32).scale).toBe(0.01);
  });
});

describe('edgePreviewFactor', () => {
  it('shortens long lines so that they render at the minimum scale', () => {
    const k = edgePreviewFactor(345, 8, AW, AH, 0.5);
    expect(k).toBeCloseTo(AW / 345 / 0.5, 6);
    // shortened: the fit is the minimum scale
    expect(Math.min(AW / (345 * k), AH / (8 * k))).toBeCloseTo(0.5, 6);
  });

  it('leaves short edges alone', () => {
    expect(edgePreviewFactor(50, 50, 32, 32, 0.5)).toBe(1);
    expect(edgePreviewFactor(60, 1, 32, 32, 0.5)).toBe(1);
  });
});

describe('ThumbnailRenderer with a preview profile', () => {
  let renderer: ThumbnailRenderer | null = null;
  afterEach(() => {
    renderer?.destroy();
    renderer = null;
  });
  const base: Pick<PaletteEntry, 'shapeNames' | 'cls' | 'source'> = { shapeNames: [], cls: 'a', source: 'fixture:1' };

  /** Every number of the drawn paths (x and y of their points). */
  function pathNumbers(svg: SVGSVGElement): number[] {
    return Array.from(svg.querySelectorAll('path'))
      .flatMap((p) => (p.getAttribute('d') ?? '').match(/-?\d+(\.\d+)?/g) ?? [])
      .map(Number);
  }

  it('a long loose edge (ERTMS Distance) is drawn shorter, not cropped, inside the tile', async () => {
    renderer = new ThumbnailRenderer(fallbackEngine);
    const distance: PaletteEntry = {
      ...base,
      id: 'x-distance',
      title: 'Distance',
      kind: 'cells',
      width: 345,
      height: 1,
      xml:
        '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" edge="1" parent="1" style="endArrow=classic;html=1;">' +
        '<mxGeometry relative="1" as="geometry"><mxPoint x="0" y="0" as="sourcePoint"/><mxPoint x="345" y="0" as="targetPoint"/></mxGeometry></mxCell></root></mxGraphModel>',
    };
    const svg = await renderer.thumbnail(distance, WIDE_THUMB_WIDTH, THUMB_SIZE, RAILWAY_PREVIEW);
    expect(svg.getAttribute('width')).toBe(String(WIDE_THUMB_WIDTH));
    expect(svg.classList.contains('rd-drawio-thumb-cropped')).toBe(false);
    const xs = pathNumbers(svg);
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(WIDE_THUMB_WIDTH);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    // drawn at scale >= 0.5 with the preview's 1 px minimum stroke; without a profile (draw.io's
    // fit, minimum 0.1) the same arrow is a 0.15 px hairline
    const widths = (s: SVGSVGElement): number[] =>
      Array.from(s.querySelectorAll('path[stroke-width]')).map((p) => Number(p.getAttribute('stroke-width')));
    expect(Math.min(...widths(svg))).toBeGreaterThanOrEqual(1);
    const plain = await renderer.thumbnail(distance, WIDE_THUMB_WIDTH, THUMB_SIZE);
    expect(Math.min(...widths(plain))).toBeLessThan(0.5);
  });

  it('a wide vertex drawing is cropped with the railway profile only', async () => {
    renderer = new ThumbnailRenderer(fallbackEngine);
    const platform: PaletteEntry = { ...base, id: 'x-platform', title: 'Platform', kind: 'vertex', width: 160, height: 16, style: 'rounded=0;html=1;' };
    const wide = await renderer.thumbnail(platform, WIDE_THUMB_WIDTH, THUMB_SIZE, RAILWAY_PREVIEW);
    expect(wide.classList.contains('rd-drawio-thumb-cropped')).toBe(true);
    const plain = await renderer.thumbnail(platform, THUMB_SIZE, THUMB_SIZE, PALETTE_PREVIEW);
    expect(plain.classList.contains('rd-drawio-thumb-cropped')).toBe(false);
    // the profile is part of the cache key
    const def = await renderer.thumbnail(platform, THUMB_SIZE);
    expect(def.classList.contains('rd-drawio-thumb-cropped')).toBe(false);
  });
});
