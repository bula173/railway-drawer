/**
 * @file speed-chart.ts
 * @brief The SVG chart of the Speed Profile dialog (lazy chunk): speed over distance (static
 *        speed profile steps, train max speed, the braking curves EBD / EBI / SBD / SBI /
 *        permitted / indication), the gradient profile in a lower panel, vertical markers
 *        (signals, balise groups, points, EoA, SvL) with labels, a metre axis and the km of the
 *        ticks where known, and a legend. Colours come from theme tokens through CSS classes
 *        (speed-profile.css); `exportableSvg` inlines the computed colours for the SVG / PNG files.
 */
import { formatChainage } from '../km';
import type { CurveId } from './braking';
import { CURVE_LABELS } from './braking';
import type { SpeedAnalysis } from './analysis';
import { kmAt } from './profile';

const NS = 'http://www.w3.org/2000/svg';

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Curves drawn on the chart (warning is in the tables only). */
export const DRAWN_CURVES: readonly CurveId[] = ['ebd', 'ebi', 'sbd', 'sbi', 'permitted', 'indication'];

function niceStep(range: number, target: number): number {
  const raw = range / Math.max(1, target);
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const f of [1, 2, 2.5, 5, 10]) if (raw <= f * pow) return f * pow;
  return 10 * pow;
}

export interface ChartOptions {
  width?: number;
}

/** Builds the chart (viewBox width × 470). */
export function renderSpeedChart(a: SpeedAnalysis, opts: ChartOptions = {}): SVGSVGElement {
  const W = opts.width ?? 960;
  const H = 470;
  const L = 56;
  const R = W - 16;
  const speedTop = 70;
  const speedBottom = 320;
  const gradTop = 342;
  const gradBottom = 398;
  const p = a.profile;
  const end = Math.max(p.svlM, 1);
  const x = (m: number): number => L + (Math.max(0, Math.min(end, m)) / end) * (R - L);
  const samples = a.braking.samples;
  const vmax = Math.max(a.params.vMaxKmh, ...samples.map((q) => q.v.mrsp ?? 0), ...p.ssp.map((q) => q.value ?? 0));
  const vAxis = Math.ceil((vmax + 20) / 20) * 20;
  const y = (v: number): number => speedBottom - (Math.max(0, Math.min(vAxis, v)) / vAxis) * (speedBottom - speedTop);

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rd-sp-chart', role: 'img', 'aria-label': `Speed profile ${p.title}` });
  svg.setAttribute('xmlns', NS);
  svg.append(s('rect', { x: 0, y: 0, width: W, height: H, class: 'rd-sp-bg' }));
  svg.append(s('text', { x: L, y: 16, class: 'rd-sp-title' }, `Speed profile ${p.title} — ${a.params.preset === 'custom' ? 'custom train' : a.params.preset} (${Math.round(a.params.vMaxKmh)} km/h)`));

  // ---- grid and axes
  const grid = s('g', { class: 'rd-sp-grid' });
  const vStep = niceStep(vAxis, 6);
  for (let v = 0; v <= vAxis + 1e-9; v += vStep) {
    grid.append(s('line', { x1: L, x2: R, y1: y(v), y2: y(v), class: 'rd-sp-gridline' }));
    grid.append(s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'rd-sp-tick' }, String(v)));
  }
  grid.append(s('text', { x: 6, y: speedTop - 8, class: 'rd-sp-axis-label' }, 'km/h'));
  const mStep = niceStep(end, 8);
  for (let m = 0; m <= end + 1e-9; m += mStep) {
    grid.append(s('line', { x1: x(m), x2: x(m), y1: speedTop, y2: gradBottom, class: 'rd-sp-gridline rd-sp-gridline-v' }));
    grid.append(s('text', { x: x(m), y: gradBottom + 16, 'text-anchor': 'middle', class: 'rd-sp-tick' }, `${Math.round(m)}`));
    const km = kmAt(p, m);
    if (km !== null) grid.append(s('text', { x: x(m), y: gradBottom + 30, 'text-anchor': 'middle', class: 'rd-sp-tick rd-sp-km' }, formatChainage(km)));
  }
  grid.append(s('text', { x: R, y: gradBottom + 16, 'text-anchor': 'end', class: 'rd-sp-axis-label' }, 'm'));
  grid.append(s('line', { x1: L, x2: R, y1: speedBottom, y2: speedBottom, class: 'rd-sp-axis' }));
  grid.append(s('line', { x1: L, x2: L, y1: speedTop, y2: gradBottom, class: 'rd-sp-axis' }));
  svg.append(grid);

  // ---- gradient panel
  const gmax = Math.max(5, ...p.gradient.map((g) => Math.abs(g.value ?? 0)));
  const gMid = (gradTop + gradBottom) / 2;
  const gy = (v: number): number => gMid - (v / gmax) * ((gradBottom - gradTop) / 2);
  const grad = s('g', { class: 'rd-sp-gradient', 'data-steps': p.gradient.length });
  grad.append(s('line', { x1: L, x2: R, y1: gMid, y2: gMid, class: 'rd-sp-axis' }));
  grad.append(s('text', { x: 6, y: gradTop + 4, class: 'rd-sp-axis-label' }, '‰'));
  for (const g of p.gradient) {
    if (g.value === null) continue;
    const top = Math.min(gy(g.value), gMid);
    const h = Math.max(1, Math.abs(gy(g.value) - gMid));
    grad.append(s('rect', { x: x(g.fromM), y: top, width: Math.max(1, x(g.toM) - x(g.fromM)), height: h, class: g.value >= 0 ? 'rd-sp-grad-up' : 'rd-sp-grad-down', 'data-value': g.value }));
    if (x(g.toM) - x(g.fromM) > 34) grad.append(s('text', { x: (x(g.fromM) + x(g.toM)) / 2, y: g.value >= 0 ? gMid + 13 : gMid - 5, 'text-anchor': 'middle', class: 'rd-sp-tick' }, `${g.value > 0 ? '+' : ''}${g.value}`));
  }
  svg.append(grad);

  // ---- train max speed and SSP
  svg.append(s('line', { x1: L, x2: R, y1: y(a.params.vMaxKmh), y2: y(a.params.vMaxKmh), class: 'rd-sp-vmax' }));
  const ssp = s('g', { class: 'rd-sp-ssp', 'data-steps': p.ssp.filter((q) => q.value !== null).length });
  for (const q of p.ssp) {
    if (q.value === null) continue;
    ssp.append(s('line', { x1: x(q.fromM), x2: x(q.toM), y1: y(q.value), y2: y(q.value), class: q.source === 'etcs' ? 'rd-sp-ssp-step rd-sp-ssp-etcs' : 'rd-sp-ssp-step', 'data-value': q.value }));
    if (x(q.toM) - x(q.fromM) > 30) ssp.append(s('text', { x: (x(q.fromM) + x(q.toM)) / 2, y: y(q.value) - 5, 'text-anchor': 'middle', class: 'rd-sp-tick rd-sp-ssp-label' }, String(q.value)));
  }
  // vertical risers between consecutive known steps
  for (let i = 1; i < p.ssp.length; i++) {
    const a0 = p.ssp[i - 1].value;
    const b0 = p.ssp[i].value;
    if (a0 !== null && b0 !== null && a0 !== b0) ssp.append(s('line', { x1: x(p.ssp[i].fromM), x2: x(p.ssp[i].fromM), y1: y(a0), y2: y(b0), class: 'rd-sp-ssp-step' }));
  }
  svg.append(ssp);

  // ---- curves
  const curves = s('g', { class: 'rd-sp-curves' });
  for (const id of DRAWN_CURVES) {
    let d = '';
    let pen = false;
    let points = 0;
    for (const q of samples) {
      const v = q.v[id];
      if (v === null || !Number.isFinite(v) || v > vAxis) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(q.s).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
      points++;
    }
    if (points > 1) curves.append(s('path', { d, class: `rd-sp-curve rd-sp-curve-${id}`, 'data-curve': id }));
  }
  svg.append(curves);

  // ---- markers
  const markers = s('g', { class: 'rd-sp-markers' });
  const rowEnds = [-Infinity, -Infinity, -Infinity]; // right edge of the last label per row
  p.markers.forEach((mk) => {
    const mx = x(mk.m);
    const text = mk.label.length > 28 ? `${mk.label.slice(0, 27)}…` : mk.label;
    const tw = text.length * 6.5;
    // near the right edge the label goes left of the line (else the SvL label is clipped)
    const flip = mx + 3 + tw > W - 4;
    const start = flip ? mx - 3 - tw : mx;
    let row = rowEnds.findIndex((end) => start > end + 4);
    if (row < 0) row = rowEnds.indexOf(Math.min(...rowEnds));
    rowEnds[row] = flip ? mx : mx + 3 + tw;
    const g = s('g', { class: 'rd-sp-marker', 'data-kind': mk.kind, 'data-id': mk.id, 'data-m': Math.round(mk.m * 10) / 10 });
    g.append(s('line', { x1: mx, x2: mx, y1: 26 + row * 14 + 3, y2: gradBottom, class: 'rd-sp-marker-line' }));
    g.append(s('text', { x: flip ? mx - 3 : mx + 3, y: 32 + row * 14, 'text-anchor': flip ? 'end' : 'start', class: 'rd-sp-marker-label' }, text));
    markers.append(g);
  });
  svg.append(markers);

  // ---- legend
  const legend = s('g', { class: 'rd-sp-legend' });
  const items: Array<[string, string]> = [
    ['rd-sp-ssp-step', 'SSP'],
    ['rd-sp-vmax', 'train max'],
    ...DRAWN_CURVES.map((id): [string, string] => [`rd-sp-curve rd-sp-curve-${id}`, CURVE_LABELS[id]]),
  ];
  let lx = L;
  for (const [cls, label] of items) {
    const w = 26 + label.length * 6.2;
    if (lx + w > R) break;
    legend.append(s('line', { x1: lx, x2: lx + 20, y1: H - 14, y2: H - 14, class: cls }));
    legend.append(s('text', { x: lx + 24, y: H - 10, class: 'rd-sp-legend-label' }, label));
    lx += w + 10;
  }
  svg.append(legend);
  return svg;
}

const INLINE_PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'fill-opacity', 'font-size', 'font-family', 'font-weight'] as const;

/** A standalone copy of a rendered chart with the computed styles inlined (SVG / PNG export). */
export function exportableSvg(live: SVGSVGElement): string {
  const copy = live.cloneNode(true) as SVGSVGElement;
  const src: Element[] = [live, ...Array.from(live.querySelectorAll('*'))];
  const dst: Element[] = [copy, ...Array.from(copy.querySelectorAll('*'))];
  src.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const style = INLINE_PROPS.map((prop) => `${prop}:${cs.getPropertyValue(prop)}`).filter((t) => !t.endsWith(':')).join(';');
    (dst[i] as SVGElement).setAttribute('style', style);
  });
  copy.setAttribute('width', String(live.viewBox.baseVal.width || 960));
  copy.setAttribute('height', String(live.viewBox.baseVal.height || 470));
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}`;
}

/** PNG of the chart (2× scale). */
export function chartToPng(live: SVGSVGElement): Promise<Blob> {
  const text = exportableSvg(live);
  const w = live.viewBox.baseVal.width || 960;
  const h = live.viewBox.baseVal.height || 470;
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = w * 2;
      canvas.height = h * 2;
      const ctx = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!ctx) return reject(new Error('no canvas'));
      ctx.scale(2, 2);
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('the chart could not be rendered'));
    };
    img.src = url;
  });
}
