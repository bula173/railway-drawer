/**
 * @file speed-profile-dialog.ts
 * @brief Railway > Speed Profile… (lazy chunk): for the selected route(s) / chain of routes (or two
 *        selected signals) the speed and gradient profile with markers, the train parameters
 *        (presets, stored per diagram as `rdTrainParams`), the simplified braking curves, the
 *        warnings, the key points and the exports (PNG / SVG of the chart, CSV of the profile and
 *        of the curves). docs/architecture/speed-profiles.md.
 */
import type { Graph } from '@maxgraph/core';
import { openModal } from '../../core/modal';
import '../interlocking.css';
import './speed-profile.css';
import type { RailwayNotifier } from '../install-railway-data';
import { getCellKind, readObjectId } from '../object-data';
import { tableToCsv } from '../report';
import { collectObjects } from '../validation';
import { analyseSpeedProfile, curvesTable, profileTable } from './analysis';
import type { SpeedAnalysis } from './analysis';
import { PARAM_RANGES, TRAIN_PRESETS, normalizeTrainParams, presetParams, readTrainParams, setTrainParams } from './braking';
import type { TrainParams, TrainPresetId } from './braking';
import { buildSpeedProfile } from './profile';
import type { ProfileSelection } from './profile';
import { chartToPng, exportableSvg, renderSpeedChart } from './speed-chart';

export interface SpeedProfileDialogOptions {
  graph: Graph;
  notify: RailwayNotifier;
  download: (blob: Blob, fileName: string) => void;
  /** File name base (the diagram name). */
  baseName: string;
  /** Preset selection (default: from the graph selection). */
  selection?: ProfileSelection;
}

export interface SpeedProfileDialogHandle {
  close(): void;
  getAnalysis(): SpeedAnalysis | null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, text: string, title?: string): HTMLButtonElement {
  const b = el('button', `rd-route-btn ${className}`, text);
  b.type = 'button';
  if (title) b.title = title;
  return b;
}

function labelled(text: string, control: HTMLElement, unit?: string): HTMLLabelElement {
  const l = el('label', 'rd-sp-field');
  l.append(el('span', 'rd-sp-field-label', text), control);
  if (unit) l.append(el('span', 'rd-sp-unit', unit));
  return l;
}

/** Route chains (consecutive routes, up to 4) for the datalist. */
function routeChains(routes: Array<{ id: string; entry: string; exit: string }>): string[] {
  const out: string[] = [];
  const walk = (chain: typeof routes): void => {
    out.push(chain.map((r) => r.id).join(', '));
    if (chain.length >= 4 || out.length > 60) return;
    const last = chain[chain.length - 1];
    for (const next of routes) if (!chain.includes(next) && next.entry && next.entry.toUpperCase() === last.exit.toUpperCase()) walk([...chain, next]);
  };
  for (const r of routes) walk([r]);
  return out;
}

const parseList = (text: string): string[] => text.split(/[,;\s→>]+/).map((t) => t.trim()).filter(Boolean);

/** The selection of the graph: selected routes, else two selected signals, else the first route. */
export function selectionOf(graph: Graph): ProfileSelection {
  const cells = graph.getSelectionCells();
  const routes = cells.filter((c) => getCellKind(c) === 'route').map((c) => readObjectId(c)).filter(Boolean);
  if (routes.length > 0) return { routes };
  const signals = cells.filter((c) => getCellKind(c) === 'signal').map((c) => readObjectId(c)).filter(Boolean);
  if (signals.length >= 2) return { from: signals[0], to: signals[1] };
  const first = collectObjects(graph.getDataModel()).find((o) => o.kind.id === 'route' && o.id);
  return first ? { routes: [first.id] } : {};
}

type NumKey = keyof typeof PARAM_RANGES;
const NUM_FIELDS: Array<{ key: NumKey; label: string; unit: string; step: number; title: string }> = [
  { key: 'vMaxKmh', label: 'V max', unit: 'km/h', step: 5, title: 'Maximum train speed' },
  { key: 'aBrake', label: 'A_brake', unit: 'm/s²', step: 0.05, title: 'Emergency brake deceleration (constant model)' },
  { key: 'lambda', label: 'λ', unit: '%', step: 5, title: 'Brake percentage (simplified λ model)' },
  { key: 'serviceRatio', label: 'Service', unit: '× EB', step: 0.05, title: 'Service brake deceleration as a share of the emergency brake' },
  { key: 'tTraction', label: 'T_traction', unit: 's', step: 0.5, title: 'Traction cut-off time' },
  { key: 'tBe', label: 'T_be', unit: 's', step: 0.5, title: 'Emergency brake build-up time' },
  { key: 'tBs', label: 'T_bs', unit: 's', step: 0.5, title: 'Service brake build-up time' },
  { key: 'tDriver', label: 'T_driver', unit: 's', step: 0.5, title: 'Driver reaction time' },
  { key: 'releaseKmh', label: 'V_release', unit: 'km/h', step: 5, title: 'Release speed at the EoA when the overlap gives an SvL beyond it (0 = none)' },
];

const round = (v: number): string => (Number.isFinite(v) ? String(Math.round(v)) : '—');

/** Opens the dialog. */
export function openSpeedProfileDialog(options: SpeedProfileDialogOptions): SpeedProfileDialogHandle {
  const model = options.graph.getDataModel();
  document.querySelector('.rd-route-dialog-overlay')?.remove();
  const overlay = el('div', 'rd-route-dialog-overlay');
  const dialog = el('div', 'rd-route-dialog rd-sp-dialog');
  dialog.dataset.testid = 'speed-profile-dialog';
  overlay.append(dialog);
  const content = el('div', 'rd-route-dialog-content rd-sp-content');

  // ---- selection
  const objects = collectObjects(model);
  const routeInfos = objects.filter((o) => o.kind.id === 'route' && o.id).map((o) => ({ id: o.id, entry: (o.values.entrySignal ?? '').trim(), exit: (o.values.exitSignal ?? '').trim() }));
  const chains = el('datalist');
  chains.id = 'rd-sp-route-chains';
  chains.append(...routeChains(routeInfos).map((c) => Object.assign(el('option'), { value: c })));
  const signalList = el('datalist');
  signalList.id = 'rd-sp-signals';
  signalList.append(...objects.filter((o) => o.kind.id === 'signal' && o.id).map((o) => Object.assign(el('option'), { value: o.id })));
  const routesInput = el('input', 'rd-sp-input rd-sp-routes');
  routesInput.setAttribute('list', chains.id);
  routesInput.placeholder = 'R1, R2';
  const fromInput = el('input', 'rd-sp-input rd-sp-from');
  const toInput = el('input', 'rd-sp-input rd-sp-to');
  for (const i of [fromInput, toInput]) {
    i.setAttribute('list', signalList.id);
    i.size = 6;
  }
  routesInput.setAttribute('aria-label', 'Routes in travel order');
  fromInput.setAttribute('aria-label', 'From signal');
  toInput.setAttribute('aria-label', 'To signal');
  const sel = options.selection ?? selectionOf(options.graph);
  routesInput.value = (sel.routes ?? []).join(', ');
  fromInput.value = sel.from ?? '';
  toInput.value = sel.to ?? '';
  const selRow = el('div', 'rd-sp-row rd-sp-select');
  selRow.append(labelled('Routes', routesInput), el('span', 'rd-sp-or', 'or between signals'), labelled('from', fromInput), labelled('to', toInput), chains, signalList);

  // ---- train
  let params: TrainParams = readTrainParams(model) ?? presetParams('etcs');
  const preset = el('select', 'rd-sp-input rd-sp-preset');
  preset.setAttribute('aria-label', 'Train preset');
  for (const [id, p] of Object.entries(TRAIN_PRESETS)) preset.append(Object.assign(el('option', undefined, p.label), { value: id }));
  preset.append(Object.assign(el('option', undefined, 'Custom'), { value: 'custom' }));
  const brakeModel = el('select', 'rd-sp-input rd-sp-brake-model');
  brakeModel.setAttribute('aria-label', 'Deceleration model');
  brakeModel.append(Object.assign(el('option', undefined, 'constant A_brake'), { value: 'decel' }), Object.assign(el('option', undefined, 'brake percentage λ'), { value: 'lambda' }));
  const gradientBox = el('input', 'rd-sp-gradient-correction');
  gradientBox.type = 'checkbox';
  const inputs = new Map<NumKey, HTMLInputElement>();
  const trainRow = el('div', 'rd-sp-row rd-sp-train');
  trainRow.append(labelled('Train', preset), labelled('Model', brakeModel));
  for (const f of NUM_FIELDS) {
    const input = el('input', `rd-sp-input rd-sp-num`);
    input.type = 'number';
    input.dataset.param = f.key;
    input.min = String(PARAM_RANGES[f.key][0]);
    input.max = String(PARAM_RANGES[f.key][1]);
    input.step = String(f.step);
    input.title = f.title;
    input.setAttribute('aria-label', `${f.label} (${f.unit})`);
    inputs.set(f.key, input);
    const field = labelled(f.label, input, f.unit);
    field.dataset.field = f.key;
    trainRow.append(field);
  }
  const gradLabel = el('label', 'rd-sp-field rd-sp-check');
  gradLabel.append(gradientBox, el('span', 'rd-sp-field-label', 'gradient correction'));
  const saveTrain = button('rd-sp-save-train', 'Save train in diagram', 'Store these train parameters in the diagram (undoable)');
  trainRow.append(gradLabel, saveTrain);

  const fillTrain = (): void => {
    preset.value = params.preset;
    brakeModel.value = params.brakeModel;
    gradientBox.checked = params.gradientCorrection;
    for (const [key, input] of inputs) input.value = String(params[key]);
    trainRow.querySelector<HTMLElement>('[data-field="aBrake"]')!.hidden = params.brakeModel !== 'decel';
    trainRow.querySelector<HTMLElement>('[data-field="lambda"]')!.hidden = params.brakeModel !== 'lambda';
  };
  const readTrain = (): TrainParams => {
    const raw: Record<string, unknown> = { preset: 'custom', brakeModel: brakeModel.value, gradientCorrection: gradientBox.checked };
    for (const [key, input] of inputs) raw[key] = input.value;
    const next = normalizeTrainParams(raw);
    // still the preset when nothing differs from it
    for (const id of Object.keys(TRAIN_PRESETS) as TrainPresetId[]) {
      const p = presetParams(id);
      if (JSON.stringify({ ...p, preset: 'custom' }) === JSON.stringify(next)) next.preset = id;
    }
    return next;
  };

  const note = el(
    'p',
    'rd-il-note rd-sp-note',
    'Simplified braking model (constant deceleration, gradient g·‰/1000, reaction times at constant speed, ETCS-like EBD/EBI/SBI/permitted/indication) — NOT a certified SUBSET-026 §3.13 implementation; use it for design checks only.'
  );
  const error = el('p', 'rd-rules-error rd-sp-error');
  error.setAttribute('role', 'alert');
  const chartWrap = el('div', 'rd-sp-chart-wrap');
  const warningsList = el('ul', 'rd-sp-warnings');
  const keys = el('table', 'rd-route-table rd-sp-keys');
  content.append(selRow, trainRow, note, error, chartWrap, warningsList, keys);

  const actions = el('div', 'rd-route-dialog-actions');
  const png = button('rd-sp-png', 'Export PNG');
  const svgBtn = button('rd-sp-svg', 'Export SVG');
  const csv = button('rd-sp-csv', 'Profile CSV', 'SSP, gradient, markers and key points');
  const curvesCsv = button('rd-sp-curves-csv', 'Curves CSV', 'The braking curves sampled along the path');
  const close = button('rd-route-dialog-close', 'Close');
  actions.append(png, svgBtn, csv, curvesCsv, close);
  const title = el('h3', 'rd-route-dialog-title', 'Speed profile');
  dialog.append(title, content, actions);

  let analysis: SpeedAnalysis | null = null;
  let chart: SVGSVGElement | null = null;

  const update = (): void => {
    params = readTrain();
    preset.value = params.preset;
    const routes = parseList(routesInput.value);
    const selection: ProfileSelection = routes.length > 0 ? { routes } : { from: fromInput.value.trim(), to: toInput.value.trim() };
    const built = buildSpeedProfile(model, selection);
    warningsList.replaceChildren();
    keys.replaceChildren();
    chartWrap.replaceChildren();
    chart = null;
    analysis = null;
    for (const b of [png, svgBtn, csv, curvesCsv]) b.disabled = !built.profile;
    if (!built.profile) {
      dialog.dataset.state = 'error';
      error.textContent = built.error ?? 'No profile';
      return;
    }
    error.textContent = '';
    dialog.dataset.state = 'ready';
    analysis = analyseSpeedProfile(built.profile, params);
    chart = renderSpeedChart(analysis);
    chartWrap.append(chart);
    const k = analysis.braking.keyPoints;
    dialog.dataset.indicationM = String(Math.round(k.indicationM));
    dialog.dataset.ebiM = String(Math.round(k.ebiM));
    dialog.dataset.warnings = String(analysis.warnings.length);
    for (const w of analysis.warnings) {
      const li = el('li', 'rd-sp-warning', w.message);
      li.dataset.kind = w.kind;
      warningsList.append(li);
    }
    for (const w of built.profile.warnings) {
      const li = el('li', 'rd-sp-warning rd-sp-data-warning', w);
      li.dataset.kind = 'data';
      warningsList.append(li);
    }
    const rows: Array<[string, string]> = [
      ['Path', `${built.profile.from} → ${built.profile.to}: EoA ${round(built.profile.eoaM)} m, SvL ${round(built.profile.svlM)} m (overlap ${round(k.overlapM)} m${built.profile.overlapSections.length ? `: ${built.profile.overlapSections.join(', ')}` : ''})`],
      ['Line speed at start', `${round(k.lineSpeedKmh)} km/h`],
      ['Indication / permitted / SBI / EBI start', `${round(k.indicationM)} / ${round(k.permittedM)} / ${round(k.sbiM)} / ${round(k.ebiM)} m`],
      ['EB stopping distance from line speed', `${round(k.ebStopDistanceM)} m`],
      ['Release speed', k.releaseKmh > 0 ? `${round(k.releaseKmh)} km/h (needs ${round(k.overlapNeededM)} m overlap; max for this overlap ${round(k.maxReleaseKmh)} km/h)` : 'none'],
    ];
    const body = el('tbody');
    for (const [a, b] of rows) {
      const tr = el('tr');
      tr.append(el('th', undefined, a), el('td', undefined, b));
      body.append(tr);
    }
    keys.append(body);
  };

  preset.addEventListener('change', () => {
    if (preset.value !== 'custom') params = presetParams(preset.value as TrainPresetId);
    fillTrain();
    update();
  });
  brakeModel.addEventListener('change', () => {
    params = readTrain();
    fillTrain();
    update();
  });
  for (const i of [...inputs.values(), gradientBox]) i.addEventListener('change', update);
  for (const i of [routesInput, fromInput, toInput]) i.addEventListener('change', update);
  routesInput.addEventListener('input', () => {
    if (routesInput.value.trim()) {
      fromInput.value = '';
      toInput.value = '';
    }
  });
  saveTrain.addEventListener('click', () => {
    const changed = setTrainParams(model, readTrain());
    options.notify.success(changed ? 'Train parameters saved in the diagram' : 'Train parameters unchanged');
  });

  const fileBase = (): string => `${options.baseName}-speed-profile-${(analysis?.profile.title ?? 'path').replace(/[^\p{L}\p{N}_-]+/gu, '_')}`;
  csv.addEventListener('click', () => {
    if (analysis) options.download(new Blob([tableToCsv(profileTable(analysis))], { type: 'text/csv;charset=utf-8' }), `${fileBase()}.csv`);
  });
  curvesCsv.addEventListener('click', () => {
    if (analysis) options.download(new Blob([tableToCsv(curvesTable(analysis))], { type: 'text/csv;charset=utf-8' }), `${fileBase()}-curves.csv`);
  });
  svgBtn.addEventListener('click', () => {
    if (chart) options.download(new Blob([exportableSvg(chart)], { type: 'image/svg+xml' }), `${fileBase()}.svg`);
  });
  png.addEventListener('click', () => {
    if (!chart) return;
    chartToPng(chart)
      .then((blob) => options.download(blob, `${fileBase()}.png`))
      .catch((e: unknown) => options.notify.error(`PNG export failed: ${e instanceof Error ? e.message : String(e)}`));
  });

  fillTrain();
  update();
  const modal = openModal({ overlay, dialog, labelledBy: title, backdropEvent: 'click' });
  close.addEventListener('click', () => modal.close());
  close.focus();
  return { close: () => modal.close(), getAnalysis: () => analysis };
}
