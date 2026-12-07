/**
 * Layouts for the speed profile tests (1 drawing unit = 1 m: every section has rdLength = its
 * drawn length).
 *
 *   S1>      TC1          TC2     S2>     TC3      S3>    TC4      <S4R
 *   |==================|==========|============|=========|     y = 100
 *   0                 200        400          600       800
 *   R1: S1 -> S2 (TC1, TC2, overlap TC3), R2: S2 -> S3 (TC3, overlap TC4)
 *   RB: S4R -> S2R (reverse, TC4, TC3, overlap TC2); BG1 at x 100 (nominal)
 */
const obj = (id: string, attrs: string, cell: string): string => `<object label="" id="${id}" ${attrs}>${cell}</object>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const SECTION = 'edgeStyle=none;endArrow=none;html=1;strokeColor=#000000;strokeWidth=4;';
const SIGNAL = 'triangle;whiteSpace=wrap;html=1;fillColor=#000000;';
const section = (id: string, x1: number, x2: number, extra = ''): string =>
  obj(id.toLowerCase(), `rdKind="trackSection" rdId="${id}" rdLength="${Math.abs(x2 - x1)}" ${extra}`, `<mxCell style="${SECTION}" edge="1" parent="1">${line(x1, 100, x2, 100)}</mxCell>`);
const signal = (id: string, cx: number, dir = 'nominal', y = 110): string =>
  obj(id.toLowerCase(), `rdKind="signal" rdId="${id}" rdDirection="${dir}"`, `<mxCell style="${SIGNAL}" vertex="1" parent="1"><mxGeometry x="${cx - 10}" y="${y}" width="20" height="20" as="geometry"/></mxCell>`);
const route = (id: string, attrs: string): string =>
  obj(id.toLowerCase(), `rdKind="route" rdId="${id}" ${attrs}`, `<mxCell style="edgeStyle=none;strokeColor=#ff8f00;strokeWidth=5;opacity=60;" edge="1" parent="rd-routes">${line(0, 60, 400, 60)}</mxCell>`);
const attr = (json: unknown): string => JSON.stringify(json).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export interface SpeedLayoutOptions {
  /** Extra attributes per section (e.g. `rdSpeedLimit="100" rdGradient="5"`). */
  tc?: Partial<Record<'TC1' | 'TC2' | 'TC3' | 'TC4', string>>;
  noLengths?: boolean;
  kmOnTc1?: boolean;
  /** ETCS data (rdEtcs JSON) of the balise group BG1 at x 100. */
  etcs?: unknown;
}

export function speedLayout(opts: SpeedLayoutOptions = {}): string {
  const tc = opts.tc ?? {};
  let xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
${section('TC1', 0, 200, `${tc.TC1 ?? ''} ${opts.kmOnTc1 ? 'rdKmStart="12.000" rdKmEnd="12.200"' : ''}`)}
${section('TC2', 200, 400, tc.TC2 ?? '')}
${section('TC3', 400, 600, tc.TC3 ?? '')}
${section('TC4', 600, 800, tc.TC4 ?? '')}
${signal('S1', 0)}
${signal('S2', 400)}
${signal('S3', 600)}
${signal('S4R', 800, 'reverse', 70)}
${signal('S2R', 400, 'reverse', 70)}
${opts.etcs ? obj('bg1', `rdKind="baliseGroup" rdId="BG1" rdNidBg="1" rdDirection="nominal" rdEtcs="${attr(opts.etcs)}"`, '<mxCell style="rounded=0;" vertex="1" parent="1"><mxGeometry x="90" y="90" width="20" height="20" as="geometry"/></mxCell>') : ''}
<mxCell id="rd-routes" value="Routes" parent="0"/>
${route('R1', 'rdEntrySignal="S1" rdExitSignal="S2" rdSections="TC1, TC2" rdOverlap="TC3"')}
${route('R2', 'rdEntrySignal="S2" rdExitSignal="S3" rdSections="TC3" rdOverlap="TC4"')}
${route('RB', 'rdEntrySignal="S4R" rdExitSignal="S2R" rdSections="TC4, TC3" rdOverlap="TC2"')}
</root></mxGraphModel>`;
  if (opts.noLengths) xml = xml.replace(/ rdLength="\d+"/g, '');
  return xml;
}
