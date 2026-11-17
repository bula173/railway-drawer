/**
 * @file numbering-dialog.ts
 * @brief Railway > Renumber Objects… (lazy chunk): scope (selection / whole page), kinds, ordering, the
 *        conventions per kind (preset, template, start, step, digits, prefix / suffix, direction parity),
 *        station prefix, keep locked IDs; a live preview old -> new with conflicts highlighted; Apply =
 *        ONE undo step through numbering.ts (every reference follows, the conventions are stored on the
 *        diagram). User presets (named full settings) live in localStorage `rd.railway.numberingPresets`.
 */
import type { Cell, GraphDataModel } from '@maxgraph/core';
import { openModal } from '../core/modal';
import { readJson, writeJson } from '../core/safe-storage';
import { STORAGE_KEYS } from '../core/storage-keys';
import { getKind } from './catalogue';
import type { KindId } from './catalogue';
import type { RailwayNotifier } from './install-railway-data';
import type { KindConvention, NumberingKind, NumberingPlan, NumberingSettings, Parity } from './numbering';
import {
  DIRECTED_KINDS,
  KIND_PRESETS,
  NUMBERING_KINDS,
  applyNumbering,
  countNumberingKinds,
  defaultNumberingSettings,
  normalizeNumberingSettings,
  planNumbering,
  readNumberingSettings,
} from './numbering';
import './railway-routes.css';
import './interlocking.css';
import './numbering.css';

export interface NumberingDialogOptions {
  model: GraphDataModel;
  /** The current selection (scope "Selection"). */
  selection: Cell[];
  notify: RailwayNotifier;
}

export interface UserNumberingPreset {
  name: string;
  settings: NumberingSettings;
}

const PRESETS_KEY = STORAGE_KEYS.railwayNumberingPresets;

/** The user presets (invalid entries dropped). */
export function readUserPresets(): UserNumberingPreset[] {
  return (
    readJson(PRESETS_KEY, (v) =>
      Array.isArray(v)
        ? v
            .filter((p): p is { name: string; settings: unknown } => !!p && typeof p === 'object' && typeof (p as { name?: unknown }).name === 'string')
            .map((p) => ({ name: p.name.slice(0, 60), settings: normalizeNumberingSettings(p.settings) }))
        : null
    ) ?? []
  );
}

/** Stores `settings` as the preset `name` (replacing one with the same name). */
export function saveUserPreset(name: string, settings: NumberingSettings): UserNumberingPreset[] {
  const list = readUserPresets().filter((p) => p.name !== name);
  list.push({ name, settings: { ...settings, scope: 'page' } });
  list.sort((a, b) => a.name.localeCompare(b.name));
  writeJson(PRESETS_KEY, list);
  return list;
}

export function deleteUserPreset(name: string): UserNumberingPreset[] {
  const list = readUserPresets().filter((p) => p.name !== name);
  writeJson(PRESETS_KEY, list);
  return list;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function labelled(text: string, control: HTMLElement, className = 'rd-nb-field'): HTMLLabelElement {
  const label = el('label', className);
  label.append(el('span', undefined, text), control);
  return label;
}

function input(type: string, value: string, aria: string, width?: string): HTMLInputElement {
  const i = el('input', 'rd-nb-input');
  i.type = type;
  i.value = value;
  i.setAttribute('aria-label', aria);
  if (width) i.style.width = width;
  return i;
}

const STATUS_TEXT: Record<string, string> = { rename: 'renamed', same: 'unchanged', kept: 'kept', conflict: 'conflict' };

/** Opens the dialog; returns a function that closes it. */
export function openNumberingDialog(options: NumberingDialogOptions): () => void {
  const { model } = options;
  document.querySelector('.rd-nb-overlay')?.remove();
  const overlay = el('div', 'rd-route-dialog-overlay rd-nb-overlay');
  const dialog = el('div', 'rd-route-dialog rd-nb-dialog');
  dialog.dataset.testid = 'numbering-dialog';
  overlay.append(dialog);
  const content = el('div', 'rd-route-dialog-content');

  let settings = readNumberingSettings(model);
  const selectedCount = options.selection.length;
  settings.scope = selectedCount > 0 ? 'selection' : 'page';
  const counts = countNumberingKinds(model);

  // ---- general options
  const general = el('div', 'rd-nb-general');
  const scopeSel = el('select', 'rd-nb-input');
  scopeSel.dataset.field = 'scope';
  for (const [v, t] of [
    ['selection', `Selection (${selectedCount} selected)`],
    ['page', 'Whole page'],
  ]) {
    const o = el('option', undefined, t);
    o.value = v;
    if (v === 'selection' && selectedCount === 0) o.disabled = true;
    scopeSel.append(o);
  }
  const orderSel = el('select', 'rd-nb-input');
  orderSel.dataset.field = 'order';
  for (const [v, t] of [
    ['km', 'km ascending (nominal direction), then track lane top → bottom'],
    ['x', 'Left → right (x), then top → bottom'],
  ]) {
    const o = el('option', undefined, t);
    o.value = v;
    orderSel.append(o);
  }
  const station = input('text', '', 'Station prefix', '90px');
  station.dataset.field = 'station';
  station.placeholder = 'e.g. KR';
  const keepLocked = input('checkbox', '', 'Keep the IDs of locked objects');
  keepLocked.dataset.field = 'keepLocked';
  const skipTaken = input('checkbox', '', 'Skip numbers taken by objects that keep their ID');
  skipTaken.dataset.field = 'skipTaken';
  general.append(
    labelled('Scope', scopeSel),
    labelled('Order', orderSel),
    labelled('Station prefix', station),
    labelled('Keep IDs of locked objects', keepLocked, 'rd-nb-check'),
    labelled('Skip numbers already taken', skipTaken, 'rd-nb-check')
  );

  // ---- user presets
  const presetBar = el('div', 'rd-nb-presets');
  const presetSel = el('select', 'rd-nb-input');
  presetSel.setAttribute('aria-label', 'My presets');
  presetSel.dataset.field = 'userPreset';
  const presetName = input('text', '', 'Preset name', '140px');
  presetName.placeholder = 'Preset name';
  const loadBtn = el('button', 'rd-route-btn', 'Load');
  const saveBtn = el('button', 'rd-route-btn', 'Save as preset');
  const deleteBtn = el('button', 'rd-route-btn', 'Delete');
  for (const b of [loadBtn, saveBtn, deleteBtn]) b.type = 'button';
  saveBtn.dataset.action = 'save-preset';
  loadBtn.dataset.action = 'load-preset';
  deleteBtn.dataset.action = 'delete-preset';
  const fillPresets = (list = readUserPresets()): void => {
    presetSel.replaceChildren();
    const none = el('option', undefined, list.length ? 'My presets…' : 'No saved presets');
    none.value = '';
    presetSel.append(none);
    for (const p of list) {
      const o = el('option', undefined, p.name);
      o.value = p.name;
      presetSel.append(o);
    }
  };
  fillPresets();
  presetBar.append(presetSel, loadBtn, deleteBtn, presetName, saveBtn);

  // ---- conventions per kind
  const table = el('table', 'rd-rules-table rd-nb-kinds');
  const head = el('tr');
  for (const h of ['On', 'Kind', 'Preset', 'Template', 'Start', 'Step', 'Digits', 'Prefix', 'Suffix', 'Direction parity']) head.append(el('th', undefined, h));
  table.append(el('thead'), el('tbody'));
  table.tHead!.append(head);

  interface KindRow {
    on: HTMLInputElement;
    preset: HTMLSelectElement;
    template: HTMLInputElement;
    start: HTMLInputElement;
    step: HTMLInputElement;
    digits: HTMLInputElement;
    prefix: HTMLInputElement;
    suffix: HTMLInputElement;
    parity: HTMLSelectElement | null;
    sideN: HTMLInputElement | null;
    sideR: HTMLInputElement | null;
  }
  const kindRows = new Map<NumberingKind, KindRow>();
  for (const kind of NUMBERING_KINDS) {
    const def = getKind(kind as KindId)!;
    const tr = el('tr');
    tr.dataset.kind = kind;
    const on = input('checkbox', '', `${def.plural}: renumber`);
    on.dataset.field = 'enabled';
    const preset = el('select', 'rd-nb-input');
    preset.setAttribute('aria-label', `${def.plural}: preset`);
    preset.dataset.field = 'preset';
    const custom = el('option', undefined, 'Custom');
    custom.value = '';
    preset.append(custom);
    for (const p of KIND_PRESETS[kind]) {
      const o = el('option', undefined, p.label);
      o.value = p.id;
      preset.append(o);
    }
    const template = input('text', '', `${def.plural}: template`, '110px');
    template.dataset.field = 'template';
    const start = input('number', '', `${def.plural}: start number`, '64px');
    start.dataset.field = 'start';
    start.min = '0';
    const step = input('number', '', `${def.plural}: step`, '52px');
    step.dataset.field = 'step';
    step.min = '1';
    const digits = input('number', '', `${def.plural}: minimum digits`, '48px');
    digits.dataset.field = 'digits';
    digits.min = '0';
    digits.max = '6';
    const prefix = input('text', '', `${def.plural}: prefix`, '56px');
    prefix.dataset.field = 'prefix';
    const suffix = input('text', '', `${def.plural}: suffix`, '56px');
    suffix.dataset.field = 'suffix';
    const parityCell = el('td');
    let parity: HTMLSelectElement | null = null;
    let sideN: HTMLInputElement | null = null;
    let sideR: HTMLInputElement | null = null;
    if (DIRECTED_KINDS.has(kind)) {
      parity = el('select', 'rd-nb-input');
      parity.dataset.field = 'parity';
      parity.setAttribute('aria-label', `${def.plural}: direction parity`);
      for (const [v, t] of [
        ['none', 'None'],
        ['oddNominal', 'Odd nominal / even reverse'],
        ['evenNominal', 'Even nominal / odd reverse'],
      ]) {
        const o = el('option', undefined, t);
        o.value = v;
        parity.append(o);
      }
      sideN = input('text', '', `${def.plural}: {side} of nominal objects`, '34px');
      sideN.dataset.field = 'sideNominal';
      sideR = input('text', '', `${def.plural}: {side} of reverse objects`, '34px');
      sideR.dataset.field = 'sideReverse';
      const sides = el('div', 'rd-nb-sides');
      sides.append(el('span', undefined, '{side}'), sideN, el('span', undefined, '/'), sideR);
      parityCell.append(parity, sides);
    } else parityCell.append(el('span', 'rd-rules-pl', '—'));
    const kindCell = el('td');
    kindCell.append(el('div', 'rd-rules-label', def.plural), el('div', 'rd-rules-pl', `${counts[kind]} in the page`));
    const cells = [on, null, preset, template, start, step, digits, prefix, suffix].map((c) => {
      if (!c) return kindCell;
      const td = el('td');
      td.append(c);
      return td;
    });
    tr.append(...cells, parityCell);
    table.tBodies[0].append(tr);
    kindRows.set(kind, { on, preset, template, start, step, digits, prefix, suffix, parity, sideN, sideR });
  }

  // ---- preview
  const summary = el('p', 'rd-nb-summary');
  summary.setAttribute('role', 'status');
  summary.dataset.testid = 'numbering-summary';
  const notes = el('ul', 'rd-nb-notes');
  const preview = el('table', 'rd-route-table rd-nb-preview');
  preview.dataset.testid = 'numbering-preview';
  const pHead = el('tr');
  for (const h of ['Kind', 'Position', 'Direction', 'Old ID', 'New ID', 'Status']) pHead.append(el('th', undefined, h));
  preview.append(el('thead'), el('tbody'));
  preview.tHead!.append(pHead);
  const previewWrap = el('div', 'rd-nb-preview-wrap');
  previewWrap.append(preview);

  content.append(
    el('p', 'rd-il-note', 'Gives the chosen kinds new IDs in order along the line; routes, balise groups, sections and points references follow. One undo step. Numeracja obiektów: jedno cofnięcie.'),
    general,
    presetBar,
    table,
    summary,
    notes,
    previewWrap
  );

  const actions = el('div', 'rd-route-dialog-actions');
  const reset = el('button', 'rd-route-btn', 'Reset to defaults');
  reset.type = 'button';
  const cancel = el('button', 'rd-route-btn rd-route-dialog-close', 'Cancel');
  cancel.type = 'button';
  const apply = el('button', 'rd-route-btn rd-route-create rd-nb-apply', 'Apply');
  apply.type = 'button';
  apply.dataset.action = 'apply-numbering';
  actions.append(reset, cancel, apply);
  dialog.append(el('h3', 'rd-route-dialog-title', 'Renumber Objects'), content, actions);

  // ---- settings <-> form
  const presetIdOf = (kind: NumberingKind, c: KindConvention): string =>
    KIND_PRESETS[kind].find((p) => Object.entries(p.convention).every(([k, v]) => c[k as keyof KindConvention] === v))?.id ?? '';

  const fill = (s: NumberingSettings): void => {
    scopeSel.value = s.scope === 'selection' && selectedCount === 0 ? 'page' : s.scope;
    orderSel.value = s.order;
    station.value = s.station;
    keepLocked.checked = s.keepLocked;
    skipTaken.checked = s.skipTaken;
    for (const kind of NUMBERING_KINDS) {
      const row = kindRows.get(kind)!;
      const c = s.kinds[kind];
      row.on.checked = c.enabled;
      row.template.value = c.template;
      row.start.value = String(c.start);
      row.step.value = String(c.step);
      row.digits.value = String(c.digits);
      row.prefix.value = c.prefix;
      row.suffix.value = c.suffix;
      if (row.parity) row.parity.value = c.parity;
      if (row.sideN) row.sideN.value = c.sideNominal;
      if (row.sideR) row.sideR.value = c.sideReverse;
      row.preset.value = presetIdOf(kind, c);
    }
  };

  const read = (): NumberingSettings => {
    const kinds: Record<string, unknown> = {};
    for (const kind of NUMBERING_KINDS) {
      const row = kindRows.get(kind)!;
      kinds[kind] = {
        enabled: row.on.checked,
        template: row.template.value,
        start: row.start.value,
        step: row.step.value,
        digits: row.digits.value,
        prefix: row.prefix.value,
        suffix: row.suffix.value,
        parity: (row.parity?.value as Parity | undefined) ?? 'none',
        sideNominal: row.sideN?.value ?? 'N',
        sideReverse: row.sideR?.value ?? 'R',
      };
    }
    return normalizeNumberingSettings({
      scope: scopeSel.value,
      order: orderSel.value,
      station: station.value,
      keepLocked: keepLocked.checked,
      skipTaken: skipTaken.checked,
      kinds,
    });
  };

  let plan: NumberingPlan = { rows: [], changes: 0, conflicts: 0, notes: [] };
  const MAX_ROWS = 500;
  const update = (): void => {
    settings = read();
    for (const kind of NUMBERING_KINDS) {
      const row = kindRows.get(kind)!;
      row.preset.value = presetIdOf(kind, settings.kinds[kind]);
      for (const c of [row.preset, row.template, row.start, row.step, row.digits, row.prefix, row.suffix, row.parity, row.sideN, row.sideR]) {
        if (c) c.disabled = !row.on.checked;
      }
    }
    plan = planNumbering(model, settings, options.selection);
    const body = preview.tBodies[0];
    body.replaceChildren();
    const shown = [...plan.rows].sort((a, b) => (a.status === 'conflict' ? 0 : 1) - (b.status === 'conflict' ? 0 : 1));
    // conflicts first, then the plan order
    for (const r of shown.slice(0, MAX_ROWS)) {
      const tr = el('tr', `rd-nb-row rd-nb-${r.status}`);
      tr.dataset.cellId = r.cellId;
      tr.dataset.status = r.status;
      tr.append(
        el('td', undefined, getKind(r.kind as KindId)!.label),
        el('td', undefined, r.position),
        el('td', undefined, r.direction ?? ''),
        el('td', 'rd-nb-old', r.old || '(none)'),
        el('td', 'rd-nb-new', r.next),
        el('td', 'rd-nb-status', r.reason ? `${STATUS_TEXT[r.status]}: ${r.reason}` : STATUS_TEXT[r.status])
      );
      body.append(tr);
    }
    if (shown.length > MAX_ROWS) {
      const tr = el('tr');
      const td = el('td', 'rd-rules-pl', `… ${shown.length - MAX_ROWS} more rows`);
      td.colSpan = 6;
      tr.append(td);
      body.append(tr);
    }
    const same = plan.rows.filter((r) => r.status === 'same').length;
    const kept = plan.rows.filter((r) => r.status === 'kept').length;
    summary.textContent =
      plan.rows.length === 0
        ? 'Nothing to renumber: no objects of the chosen kinds in the scope.'
        : `${plan.changes} to rename, ${same} unchanged${kept ? `, ${kept} kept (locked)` : ''}, ${plan.conflicts} conflict${plan.conflicts === 1 ? '' : 's'}`;
    summary.classList.toggle('rd-nb-summary-conflict', plan.conflicts > 0);
    notes.replaceChildren(...plan.notes.map((n) => el('li', undefined, n)));
    apply.disabled = plan.conflicts > 0 || plan.changes === 0;
    apply.title = plan.conflicts > 0 ? 'Resolve the conflicts first (highlighted rows)' : plan.changes === 0 ? 'Nothing changes' : '';
  };

  // a preset choice fills its convention
  for (const kind of NUMBERING_KINDS) {
    const row = kindRows.get(kind)!;
    row.preset.addEventListener('change', () => {
      const p = KIND_PRESETS[kind].find((x) => x.id === row.preset.value);
      if (!p) return;
      const next = read();
      next.kinds[kind] = { ...next.kinds[kind], ...p.convention };
      fill(next);
      update();
    });
  }
  content.addEventListener('input', (e) => {
    if ((e.target as HTMLElement).dataset.field === 'preset' || e.target === presetName || e.target === presetSel) return;
    update();
  });
  content.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).dataset.field === 'preset' || e.target === presetName || e.target === presetSel) return;
    update();
  });
  loadBtn.addEventListener('click', () => {
    const p = readUserPresets().find((x) => x.name === presetSel.value);
    if (!p) return;
    fill({ ...p.settings, scope: scopeSel.value === 'selection' ? 'selection' : 'page' });
    presetName.value = p.name;
    update();
  });
  saveBtn.addEventListener('click', () => {
    const name = presetName.value.trim();
    if (!name) {
      presetName.focus();
      summary.textContent = 'Type a preset name first.';
      return;
    }
    fillPresets(saveUserPreset(name, read()));
    presetSel.value = name;
    options.notify.success(`Numbering preset "${name}" saved`);
  });
  deleteBtn.addEventListener('click', () => {
    if (!presetSel.value) return;
    fillPresets(deleteUserPreset(presetSel.value));
  });
  reset.addEventListener('click', () => {
    fill({ ...defaultNumberingSettings(), scope: scopeSel.value === 'selection' ? 'selection' : 'page' });
    update();
  });

  fill(settings);
  update();

  const modal = openModal({ overlay, dialog, label: 'Renumber Objects', backdropEvent: 'click' });
  const close = (): void => modal.close();
  cancel.addEventListener('click', close);
  apply.addEventListener('click', () => {
    // the drawing may have changed since the preview
    const s = read();
    const fresh = planNumbering(model, s, options.selection);
    const result = applyNumbering(model, fresh, s);
    if (!result.ok) {
      update();
      options.notify.error(`Could not renumber: ${result.error}`);
      return;
    }
    const n = result.renamed?.length ?? 0;
    options.notify.success(n === 0 ? 'Numbering conventions saved; no ID changed' : `Renumbered ${n} object${n === 1 ? '' : 's'}; ${result.references} reference${result.references === 1 ? '' : 's'} updated (one undo step)`);
    close();
  });
  apply.focus();
  return close;
}
