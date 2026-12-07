/**
 * @file report-speed.ts
 * @brief The speed profile chart of the design report as standalone SVG markup: rendered by
 *        speed-chart.ts in an invisible holder with a fixed light (print) palette, whatever the
 *        app theme, so the computed styles that exportableSvg inlines are print colours.
 */
import type { SpeedAnalysis } from '../../railway/speed-profile/analysis';
import { exportableSvg, renderSpeedChart } from '../../railway/speed-profile/speed-chart';
import '../../railway/speed-profile/speed-profile.css';

/** The chart palette on paper (the --rd-* tokens speed-profile.css reads). */
const PRINT_PALETTE: Record<string, string> = {
  '--rd-surface': '#ffffff',
  '--rd-text': '#1b1b1b',
  '--rd-text-muted': '#555555',
  '--rd-text-subtle': '#8a8a8a',
  '--rd-divider': '#e3e3e3',
  '--rd-accent': '#1565c0',
  '--rd-danger': '#c62828',
  '--rd-warning': '#e65100',
  '--rd-warning-bg': '#fff3e0',
  '--rd-success': '#2e7d32',
  '--rd-info': '#0277bd',
  '--rd-info-bg': '#e1f5fe',
  '--rd-scenario': '#6a1b9a',
  '--rd-route': '#00838f',
};

export function speedChartMarkup(a: SpeedAnalysis): string {
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:960px;height:470px;overflow:hidden;';
  for (const [name, value] of Object.entries(PRINT_PALETTE)) holder.style.setProperty(name, value);
  const svg = renderSpeedChart(a);
  holder.appendChild(svg);
  document.body.appendChild(holder);
  try {
    // svg2pdf maps a bold weight to a face the PDF lacks (a serif fallback): regular text only
    return exportableSvg(svg).replace(/font-weight:[^;"]*;?/g, '');
  } finally {
    holder.remove();
  }
}
