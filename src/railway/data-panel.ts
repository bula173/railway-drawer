/**
 * @file data-panel.ts
 * @brief Right-panel "Data" view: railway object kind and typed fields of the selected cells.
 *
 * - Kind selector (any shape can become a railway object; "none" removes the data).
 * - Fields by type: text, number/km with unit and range, enum select, references with
 *   autocomplete (a datalist of the IDs of the allowed kinds).
 * - Several selected cells of the same kind are edited together: fields with different values
 *   show "(mixed)", a change sets the value on all of them (the ID only for a single cell).
 * - Every change is one undoable model edit (object-data.ts `setRailwayData`).
 * - Problems the checks find for a field are shown under it.
 * - Nothing selected: the diagram's railway settings (project-settings.ts: default NID_C).
 */
import type { Cell, Graph } from '@maxgraph/core';
import type { FieldDef, KindDef, KindId } from './catalogue';
import { KINDS, getKind, normalizeFieldInput } from './catalogue';
import { getCellKind, getRawKind, labelIdChange, labelShowsId, readAttr, readField, readObjectId, setRailwayData } from './object-data';
import { applyObjectStates, cellSchemeId, readStates } from './state-apply';
import { STATE_SCHEME } from './states';
import type { StateDimension } from './states';
import type { Issue } from './validation';
import { collectObjects } from './validation';
import { AUTO_ROUTES_ATTR, AUTO_SECTIONS_ATTR, COUNTRY_ATTR, DEFAULT_COUNTRY_ID, isDiagramAutoOn, normalizeCountryId, readCountryId, readCountryIdRaw, setCountryId, setDiagramAuto } from './project-settings';
import type { AutoSetting } from './project-settings';
import { emit } from '../core/event-bus';
import { ETCS_ATTR, readEtcsData } from './etcs/etcs-data';

export interface RailwayDataPanelOptions {
  container: HTMLElement;
  getGraph: () => Graph | null;
  /** Current check results (for problems under the fields). */
  getIssues?: () => Issue[];
}

export interface RailwayDataPanel {
  /** Re-reads the selection and the values (keeps the field being edited). */
  refresh(): void;
  /** Focuses a field (`key`) or the first editable one. */
  focusField(key?: string): void;
  destroy(): void;
}

const MIXED = '(mixed)';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The cells the panel edits: the selected vertices and edges. */
function selectedCells(graph: Graph): Cell[] {
  return graph.getSelectionCells().filter((c) => c.isVertex() || c.isEdge());
}

/** The common kind of the cells: a kind, null (none), or 'mixed'. */
function commonKind(cells: Cell[]): KindId | null | 'mixed' {
  let kind: KindId | null | undefined;
  for (const c of cells) {
    const k = getCellKind(c);
    if (kind === undefined) kind = k;
    else if (kind !== k) return 'mixed';
  }
  return kind ?? null;
}

/** The common value of a field, or null when the cells differ. */
function commonValue(cells: Cell[], f: FieldDef): string | null {
  let value: string | null = null;
  for (const [i, c] of cells.entries()) {
    const v = readField(c, f);
    if (i === 0) value = v;
    else if (v !== value) return null;
  }
  return value ?? '';
}

function describeSelection(cells: Cell[]): string {
  if (cells.length === 1) {
    const kind = getKind(getCellKind(cells[0]));
    if (!kind) return getRawKind(cells[0]) ? `Unknown kind "${getRawKind(cells[0])}"` : 'Shape without railway data';
    const id = readObjectId(cells[0]);
    return id ? `${kind.label} ${id}` : `${kind.label} (no ID)`;
  }
  const counts = new Map<KindDef | null, number>();
  for (const c of cells) {
    const kind = getKind(getCellKind(c));
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const names = [...counts].map(([kind, n]) => {
    const name = kind ? (n === 1 ? kind.label : kind.plural) : n === 1 ? 'other shape' : 'other shapes';
    return `${n} ${name.toLowerCase()}`;
  });
  return `${cells.length} selected: ${names.join(', ')}`;
}

export function createRailwayDataPanel(options: RailwayDataPanelOptions): RailwayDataPanel {
  const root = el('div', 'rd-rw-data');
  options.container.replaceChildren(root);
  let signature = '';
  // the graph the diagram settings were rendered for (tab switches re-render them)
  let settingsGraph: Graph | null = null;
  let destroyed = false;
  // Field controls of the current render, by key
  let controls = new Map<string, { field: FieldDef; input: HTMLInputElement | HTMLSelectElement; problem: HTMLElement }>();
  let kindSelect: HTMLSelectElement | null = null;
  let labelToggle: HTMLInputElement | null = null;

  const cellsNow = (): { graph: Graph; cells: Cell[] } | null => {
    const graph = options.getGraph();
    if (!graph) return null;
    return { graph, cells: selectedCells(graph) };
  };

  /**
   * Edits go to the graph and cells the fields were rendered for (`Target`, captured per render),
   * not to the current selection: a field loses focus (and fires its change event) only after a
   * click on the canvas has already selected another cell.
   */
  type Target = { graph: Graph; cells: Cell[] };

  const commit = (t: Target, change: Parameters<typeof setRailwayData>[2], autoId = false): void => {
    const model = t.graph.getDataModel();
    const cells = t.cells.filter((c) => model.contains(c));
    if (cells.length === 0) return;
    setRailwayData(model, cells, change, { autoId });
    refresh();
  };

  function renderEmpty(text: string, graph?: Graph): void {
    controls = new Map();
    kindSelect = null;
    labelToggle = null;
    const hint = el('div', 'rd-rw-empty');
    hint.append(el('p', undefined, text));
    hint.append(
      el(
        'p',
        'rd-rw-muted',
        'Railway objects (signals, balises, track sections, points, …) carry typed data that is saved in the .drawio file as draw.io object attributes.'
      )
    );
    root.replaceChildren(hint);
    settingsGraph = graph ?? null;
    if (graph) root.append(renderDiagramSettings(graph));
  }

  /** The diagram's railway settings (root cell attributes), shown when nothing is selected. */
  function renderDiagramSettings(graph: Graph): HTMLElement {
    const box = el('div', 'rd-rw-fields rd-rw-diagram');
    box.dataset.testid = 'railway-diagram-settings';
    box.append(el('div', 'rd-rw-title', 'Diagram railway settings'));
    const row = el('div', 'rd-rw-row');
    const id = 'rd-rw-country';
    const label = el('label', 'rd-rw-label', 'Default NID_C (country)');
    label.htmlFor = id;
    const input = el('input', 'rd-rw-input');
    input.id = id;
    input.type = 'text';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.dataset.field = COUNTRY_ATTR;
    input.placeholder = `${DEFAULT_COUNTRY_ID} (built-in default)`;
    input.value = readCountryIdRaw(graph.getDataModel()) ?? '';
    input.title = 'Range 0–1023 · empty = 510 (Poland)';
    const problem = el('div', 'rd-rw-problem');
    const commitCountry = (): void => {
      const text = input.value.trim();
      if (text !== '' && normalizeCountryId(text) === null) {
        problem.replaceChildren(el('div', 'rd-rw-problem-error', 'NID_C must be an integer 0–1023'));
        input.classList.add('rd-rw-invalid');
        return;
      }
      problem.replaceChildren();
      input.classList.remove('rd-rw-invalid');
      setCountryId(graph.getDataModel(), text);
      input.value = readCountryIdRaw(graph.getDataModel()) ?? '';
    };
    input.addEventListener('change', commitCountry);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitCountry();
      }
    });
    row.append(
      label,
      input,
      problem,
      el('div', 'rd-rw-hint', 'Used by balise groups without their own NID_C (checks, railML countryID). Saved with the diagram.')
    );
    box.append(row);
    // automatic passes of this diagram (auto-sections-hook.ts, auto-routes-hook.ts), one undo step each
    const auto = (attr: AutoSetting, text: string): void => {
      const check = el('label', 'rd-rw-row rd-rw-check');
      const input = el('input');
      input.type = 'checkbox';
      input.dataset.setting = attr;
      input.checked = isDiagramAutoOn(graph.getDataModel(), attr);
      input.addEventListener('change', () => setDiagramAuto(graph.getDataModel(), attr, input.checked));
      check.append(input, el('span', undefined, text));
      box.append(check);
    };
    auto(AUTO_SECTIONS_ATTR, 'Split tracks into sections at TC joints / axle counters automatically');
    auto(AUTO_ROUTES_ATTR, 'Create routes between consecutive signals automatically');
    return box;
  }

  function renderFields(graph: Graph, cells: Cell[]): void {
    const t: Target = { graph, cells: [...cells] };
    controls = new Map();
    const frag = document.createDocumentFragment();
    frag.append(el('div', 'rd-rw-title', describeSelection(cells)));

    // Kind
    const kindRow = el('label', 'rd-rw-row');
    kindRow.append(el('span', 'rd-rw-label', 'Object kind'));
    const select = el('select', 'rd-rw-input');
    select.id = 'rd-rw-kind';
    select.dataset.field = 'kind';
    const common = commonKind(cells);
    if (common === 'mixed') {
      const mixed = el('option', undefined, MIXED);
      mixed.value = '__mixed';
      mixed.disabled = true;
      select.append(mixed);
    }
    const none = el('option', undefined, '— none (plain shape) —');
    none.value = '';
    select.append(none);
    for (const k of KINDS) {
      const o = el('option', undefined, k.label);
      o.value = k.id;
      select.append(o);
    }
    select.value = common === 'mixed' ? '__mixed' : common ?? '';
    select.addEventListener('change', () => {
      if (select.value === '__mixed') return;
      commit(t, { kind: select.value === '' ? null : (select.value as KindId) }, true);
    });
    kindRow.append(select);
    frag.append(kindRow);
    kindSelect = select;

    const kind = common !== 'mixed' ? getKind(common) : null;
    if (common === 'mixed') {
      frag.append(el('p', 'rd-rw-muted', 'The selected shapes have different kinds: choose one kind to edit them together.'));
    } else if (!kind) {
      frag.append(el('p', 'rd-rw-muted', 'Choose a kind to turn this shape into a railway object.'));
    } else {
      frag.append(renderKindFields(t, kind));
    }
    root.replaceChildren(frag);
  }

  function renderKindFields(t: Target, kind: KindDef): HTMLElement {
    const { graph, cells } = t;
    const form = el('div', 'rd-rw-fields');
    const objects = collectObjects(graph.getDataModel());
    for (const f of kind.fields) {
      const row = el('div', 'rd-rw-row');
      const id = `rd-rw-f-${f.key}`;
      const label = el('label', 'rd-rw-label', f.unit ? `${f.label} [${f.unit}]` : f.label);
      label.htmlFor = id;
      row.append(label);
      let input: HTMLInputElement | HTMLSelectElement;
      if (f.type === 'enum') {
        const s = el('select', 'rd-rw-input');
        const empty = el('option', undefined, '—');
        empty.value = '';
        s.append(empty);
        for (const o of f.options ?? []) {
          const opt = el('option', undefined, o.label);
          opt.value = o.value;
          s.append(opt);
        }
        input = s;
      } else {
        const i = el('input', 'rd-rw-input');
        i.type = 'text';
        i.autocomplete = 'off';
        i.spellcheck = false;
        if (f.type === 'number' || f.type === 'integer' || f.type === 'km') i.inputMode = 'decimal';
        if (f.type === 'ref' || f.type === 'refList') {
          const list = el('datalist');
          list.id = `${id}-list`;
          const ids = objects.filter((o) => f.refKinds?.includes(o.kind.id) && o.id).map((o) => o.id);
          for (const refId of [...new Set(ids)].sort()) {
            const opt = el('option');
            opt.value = refId;
            list.append(opt);
          }
          row.append(list);
          i.setAttribute('list', list.id);
        }
        const range = f.min !== undefined && f.max !== undefined ? `${f.min}–${f.max}` : '';
        i.title = [f.help, range && `Range ${range}${f.unit ? ` ${f.unit}` : ''}`].filter(Boolean).join(' · ');
        input = i;
      }
      input.id = id;
      input.dataset.field = f.key;
      if (f.key === 'id' && cells.length > 1) {
        input.disabled = true;
        input.title = 'Select a single object to change its ID';
      }
      input.addEventListener('change', () => {
        const value = input.value === '__mixed' ? null : input.value;
        if (value === null) return;
        // the points position is also a runtime state: its look (diverging leg) follows
        if (kind.id === 'points' && f.key === 'position') {
          commitState(t, 'position', value);
          return;
        }
        commit(t, { values: { [f.key]: normalizeFieldInput(f, value) } });
      });
      if (input instanceof HTMLInputElement) {
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            input.dispatchEvent(new Event('change'));
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setControlValue(f, input, t.cells);
            input.blur();
          }
        });
      }
      row.append(input);
      const hint = el('div', 'rd-rw-hint');
      const problem = el('div', 'rd-rw-problem');
      if (f.help && f.type !== 'ref') hint.textContent = f.help;
      row.append(problem, hint);
      form.append(row);
      controls.set(f.key, { field: f, input, problem });
    }

    renderStateFields(t, form);

    // ETCS telegram data of a balise group (etcs/etcs-dialog.ts, lazy)
    if (kind.id === 'baliseGroup' && cells.length === 1) {
      const row = el('div', 'rd-rw-row rd-rw-etcs');
      const parsed = readEtcsData(cells[0]);
      const n = parsed.data ? parsed.data.packets.length : 0;
      const btn = el('button', 'rd-rw-btn rd-rw-etcs-btn', 'ETCS data…');
      btn.type = 'button';
      btn.dataset.testid = 'data-etcs-button';
      btn.addEventListener('click', () => {
        if (!t.graph.isCellSelected(cells[0])) t.graph.setSelectionCell(cells[0]);
        emit('railway-etcs-request');
      });
      const summary = parsed.problems.length > 0 ? 'stored data unreadable' : parsed.data ? `${n} packet${n === 1 ? '' : 's'}: ${parsed.data.packets.map((p) => p.nid).join(', ') || '—'}` : 'no ETCS data yet';
      row.append(el('span', 'rd-rw-label', 'ETCS telegram'), btn, el('div', 'rd-rw-hint', summary));
      form.append(row);
    }

    // Label shows the ID (draw.io placeholder %rdId%)
    const toggleRow = el('label', 'rd-rw-row rd-rw-check');
    const toggle = el('input');
    toggle.type = 'checkbox';
    toggle.id = 'rd-rw-label-id';
    toggle.addEventListener('change', () => {
      const show = toggle.checked;
      commit(t, (cell: Cell) => labelIdChange(cell, show));
    });
    toggleRow.append(toggle, el('span', undefined, 'Show ID in label (%rdId%)'));
    form.append(toggleRow);
    labelToggle = toggle;
    return form;
  }

  /** Runtime state selects (State / Aspect; the points position is its catalogue field). */
  function renderStateFields(t: Target, form: HTMLElement): void {
    const schemes = new Set(t.cells.map((c) => cellSchemeId(c)));
    if (schemes.size !== 1) return;
    const scheme = [...schemes][0];
    if (!scheme) return;
    for (const dim of ['state', 'aspect'] as const) {
      const def = STATE_SCHEME[scheme][dim];
      if (!def) continue;
      const row = el('div', 'rd-rw-row rd-rw-state');
      const id = `rd-rw-f-${dim}`;
      const label = el('label', 'rd-rw-label', dim === 'state' ? 'State' : 'Aspect');
      label.htmlFor = id;
      const select = el('select', 'rd-rw-input');
      select.id = id;
      select.dataset.field = dim;
      const values = new Set(t.cells.map((c) => readStates(c)[dim]));
      if (values.size > 1) {
        const mixed = el('option', undefined, MIXED);
        mixed.value = '__mixed';
        mixed.disabled = true;
        select.append(mixed);
      }
      for (const o of def.options) {
        const opt = el('option', undefined, o.value === def.defaultValue ? `${o.label} (default)` : o.label);
        opt.value = o.value;
        select.append(opt);
      }
      const only = [...values][0] ?? '';
      select.value = values.size > 1 ? '__mixed' : def.options.some((o) => o.value === only) ? only : def.defaultValue;
      select.addEventListener('change', () => {
        if (select.value !== '__mixed') commitState(t, dim, select.value);
      });
      row.append(label, select, el('div', 'rd-rw-hint', 'Runtime state: colours the object (see Railway > Object State > State Legend)'));
      form.append(row);
    }
  }

  const commitState = (t: Target, dim: StateDimension, value: string): void => {
    const model = t.graph.getDataModel();
    const cells = t.cells.filter((c) => model.contains(c));
    applyObjectStates(t.graph, cells.map((cell) => ({ cell, change: { [dim]: value || null } })));
    refresh();
  };

  function setControlValue(f: FieldDef, input: HTMLInputElement | HTMLSelectElement, cells: Cell[]): void {
    const value = commonValue(cells, f);
    if (input instanceof HTMLSelectElement) {
      input.querySelector('option[value="__mixed"]')?.remove();
      if (value === null) {
        const mixed = el('option', undefined, MIXED);
        mixed.value = '__mixed';
        mixed.disabled = true;
        input.prepend(mixed);
        input.value = '__mixed';
      } else if (value !== '' && !f.options?.some((o) => o.value === value)) {
        // a value the catalogue does not know (e.g. edited in draw.io): show it as it is
        if (!Array.from(input.options).some((o) => o.value === value)) {
          const unknown = el('option', undefined, `${value} (unknown)`);
          unknown.value = value;
          input.append(unknown);
        }
        input.value = value;
      } else {
        input.value = value;
      }
    } else {
      input.value = value ?? '';
      input.placeholder = value === null ? MIXED : '';
      // a balise group without NID_C uses the diagram default
      const graph = options.getGraph();
      if (value === '' && f.key === 'nidC' && graph && cells.every((c) => getCellKind(c) === 'baliseGroup')) {
        const country = readCountryId(graph.getDataModel());
        if (country) input.placeholder = `${country} (diagram default)`;
      }
    }
  }

  function update(cells: Cell[]): void {
    const issues = options.getIssues?.() ?? [];
    const ids = new Set(cells.map((c) => String(c.getId())));
    const title = root.querySelector('.rd-rw-title');
    if (title) title.textContent = describeSelection(cells);
    for (const { field: f, input, problem } of controls.values()) {
      if (document.activeElement !== input) setControlValue(f, input, cells);
      const messages = issues.filter((i) => ids.has(i.cellId) && i.field === f.key);
      problem.replaceChildren(
        ...messages.slice(0, 3).map((m) => el('div', `rd-rw-problem-${m.severity}`, m.message))
      );
      input.classList.toggle('rd-rw-invalid', messages.some((m) => m.severity === 'error'));
    }
    if (labelToggle) {
      const states = cells.map((c) => labelShowsId(c));
      labelToggle.checked = states.every(Boolean);
      labelToggle.indeterminate = !labelToggle.checked && states.some(Boolean);
    }
  }

  function refresh(): void {
    if (destroyed) return;
    const now = cellsNow();
    if (!now) {
      signature = '';
      renderEmpty('No diagram is open.');
      return;
    }
    const { graph, cells } = now;
    if (cells.length === 0) {
      // the settings are re-read on every refresh (undo, file load) unless being typed in
      const country = root.querySelector<HTMLInputElement>('#rd-rw-country');
      if (signature !== 'empty' || !country || settingsGraph !== graph) renderEmpty('Select a shape to edit its railway data.', graph);
      else {
        if (document.activeElement !== country) country.value = readCountryIdRaw(graph.getDataModel()) ?? '';
        root.querySelectorAll<HTMLInputElement>('input[data-setting]').forEach((i) => (i.checked = isDiagramAutoOn(graph.getDataModel(), i.dataset.setting as AutoSetting)));
      }
      signature = 'empty';
      return;
    }
    // runtime states (their selects) and the ETCS data (its summary) are part of the signature: rebuilt when they change
    const next = cells.map((c) => `${String(c.getId())}:${getRawKind(c) ?? ''}:${readStates(c).state}:${readStates(c).aspect}:${readAttr(c, ETCS_ATTR)}`).join('|');
    if (next !== signature || !kindSelect || !root.contains(kindSelect)) {
      // Rebuild unless the user is typing in this panel (the edit triggered this refresh)
      signature = next;
      renderFields(graph, cells);
    }
    update(cells);
  }

  function focusField(key?: string): void {
    refresh();
    const target =
      (key ? controls.get(key)?.input : undefined) ??
      [...controls.values()].map((c) => c.input).find((i) => !i.disabled) ??
      kindSelect;
    target?.focus();
    if (target instanceof HTMLInputElement) target.select();
  }

  refresh();
  return {
    refresh,
    focusField,
    destroy() {
      destroyed = true;
      root.remove();
    },
  };
}
