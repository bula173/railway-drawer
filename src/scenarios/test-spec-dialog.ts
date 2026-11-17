/**
 * @file test-spec-dialog.ts
 * @brief "Test specification…" (scenario row ⋯ / Export ▾, File > Export > Scenario > Test
 *        Specification…): pick the scenarios, edit the test IDs / prefix and the requirement IDs
 *        (saved in the scenarios), include UML, preview the test cases, export XLSX / CSV /
 *        Markdown / PDF. Loaded on first use (install-scenarios.ts).
 */
import { openModal } from '../core/modal';
import { readItem, writeItem } from '../core/safe-storage';
import { STORAGE_KEYS } from '../core/storage-keys';
import type { ScenarioSet } from './scenario-model';
import { buildTestSpec, cleanTestId, DEFAULT_TEST_PREFIX, testCaseId } from './test-spec';
import type { TestSpec } from './test-spec';
import { thenText, whenText } from './test-spec-export';
import type { TestSpecFormat } from './test-spec-files';
import './test-spec.css';

export interface TestSpecDialogOptions {
  set: ScenarioSet;
  diagramName: string;
  /** Scenario checked at first (null: every scenario with steps). */
  initialScenarioId: string | null;
  /** Builds and saves the file; the dialog closes when it resolves. */
  onExport(spec: TestSpec, format: TestSpecFormat): Promise<void>;
}

interface StoredOptions {
  prefix: string;
  includeUml: boolean;
  format: TestSpecFormat;
}

const FORMATS: Array<[TestSpecFormat, string]> = [
  ['xlsx', 'Excel workbook (.xlsx): summary + sheet per test case'],
  ['csv', 'CSV: one row per test step'],
  ['md', 'Markdown'],
  ['pdf', 'PDF (A4 landscape)'],
];

function readOptions(): StoredOptions {
  const fallback: StoredOptions = { prefix: DEFAULT_TEST_PREFIX, includeUml: false, format: 'xlsx' };
  try {
    const raw = JSON.parse(readItem(STORAGE_KEYS.scenarioTestSpec) ?? 'null') as Partial<StoredOptions> | null;
    if (!raw || typeof raw !== 'object') return fallback;
    return {
      prefix: typeof raw.prefix === 'string' ? cleanTestId(raw.prefix) : fallback.prefix,
      includeUml: raw.includeUml === true,
      format: FORMATS.some(([f]) => f === raw.format) ? (raw.format as TestSpecFormat) : fallback.format,
    };
  } catch {
    return fallback;
  }
}

function writeOptions(value: StoredOptions): void {
  try {
    writeItem(STORAGE_KEYS.scenarioTestSpec, JSON.stringify(value));
  } catch {
    // storage blocked
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function input(className: string, value: string, label: string, placeholder = ''): HTMLInputElement {
  const field = el('input', className);
  field.type = 'text';
  field.value = value;
  field.placeholder = placeholder;
  field.setAttribute('aria-label', label);
  field.spellcheck = false;
  return field;
}

/** Opens the dialog; resolves when it is closed (exported or cancelled). */
export function openTestSpecDialog(opts: TestSpecDialogOptions): Promise<void> {
  return new Promise((resolve) => {
    const stored = readOptions();
    const scenarios = opts.set.list().filter((s) => s.steps.length > 0);
    const overlay = el('div', 'rd-tpl-modal-overlay');
    const dialog = el('div', 'rd-tpl-modal rd-ts-dialog');
    dialog.appendChild(el('h2', 'rd-tpl-modal-title', 'Test specification'));
    dialog.appendChild(
      el(
        'p',
        'rd-ts-hint',
        'One test case per scenario: preconditions = the states of step 1, one Given / When / Then row per step from the state changes, ' +
          'expected results from an "Expected" section of the step text. Requirement IDs are saved in the scenarios.'
      )
    );

    // options
    const options = el('div', 'rd-ts-options');
    const prefixLabel = el('label', 'rd-ts-field', 'Test ID prefix ');
    const prefix = input('rd-ts-prefix', stored.prefix, 'Test ID prefix');
    prefix.dataset.testid = 'test-spec-prefix';
    prefix.maxLength = 40;
    prefixLabel.appendChild(prefix);
    const umlLabel = el('label', 'rd-ts-check');
    const uml = el('input');
    uml.type = 'checkbox';
    uml.name = 'includeUml';
    uml.checked = stored.includeUml;
    uml.dataset.testid = 'test-spec-uml';
    umlLabel.append(uml, document.createTextNode('Include UML (PlantUML of the steps)'));
    options.append(prefixLabel, umlLabel);
    dialog.appendChild(options);

    // scenarios: include, test ID, requirement IDs
    const fsCases = el('fieldset', 'rd-ts-cases');
    fsCases.appendChild(el('legend', undefined, 'Test cases'));
    const head = el('div', 'rd-ts-case-row rd-ts-case-head');
    head.append(el('span', undefined, 'Scenario'), el('span', undefined, 'Test ID'), el('span', undefined, 'Requirement IDs'));
    fsCases.appendChild(head);
    const rows = scenarios.map((s) => {
      const row = el('div', 'rd-ts-case-row rd-ts-scenario');
      row.dataset.scenarioId = s.id;
      const check = el('label', 'rd-ts-check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = opts.initialScenarioId ? s.id === opts.initialScenarioId : true;
      box.setAttribute('aria-label', `Include ${s.name}`);
      const name = el('span', 'rd-ts-name', `${s.name} (${s.steps.length} step${s.steps.length === 1 ? '' : 's'})`);
      name.title = s.name;
      check.append(box, name);
      const id = input('rd-ts-id', '', `Test ID of ${s.name}`);
      id.maxLength = 40;
      const req = input('rd-ts-req', (s.requirements ?? []).join(', '), `Requirement IDs of ${s.name}`, 'e.g. SRS-12, SRS-14');
      req.addEventListener('change', () => {
        opts.set.update(s.id, { requirements: req.value });
        req.value = (opts.set.get(s.id)?.requirements ?? []).join(', ');
        schedule();
      });
      row.append(check, id, req);
      fsCases.appendChild(row);
      return { scenarioId: s.id, box, id };
    });
    if (scenarios.length === 0) fsCases.appendChild(el('p', 'rd-ts-empty', 'No scenario has steps yet.'));
    dialog.appendChild(fsCases);

    // format
    const fsFormat = el('fieldset', 'rd-ts-format');
    fsFormat.appendChild(el('legend', undefined, 'Format'));
    const radios = FORMATS.map(([value, text]) => {
      const row = el('label', 'rd-ts-check');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'format';
      radio.value = value;
      radio.checked = value === stored.format;
      row.append(radio, document.createTextNode(text));
      fsFormat.appendChild(row);
      return radio;
    });
    dialog.appendChild(fsFormat);

    // preview
    const previewTitle = el('h3', 'rd-ts-preview-title', 'Preview');
    const preview = el('div', 'rd-ts-preview');
    preview.dataset.testid = 'test-spec-preview';
    preview.tabIndex = 0;
    preview.setAttribute('aria-label', 'Preview of the test cases');
    dialog.append(previewTitle, preview);

    const status = el('p', 'rd-ts-status');
    status.setAttribute('role', 'status');
    const actions = el('div', 'rd-tpl-modal-actions');
    const cancel = el('button', 'rd-tpl-btn', 'Cancel');
    cancel.type = 'button';
    const ok = el('button', 'rd-tpl-btn rd-tpl-btn-primary rd-ts-export', 'Export');
    ok.type = 'button';
    actions.append(cancel, ok);
    dialog.append(status, actions);
    overlay.appendChild(dialog);

    const currentSpec = (): TestSpec => {
      const chosen = rows.filter((r) => r.box.checked);
      const ids: Record<string, string> = {};
      for (const r of chosen) if (r.id.value.trim()) ids[r.scenarioId] = r.id.value;
      const wanted = new Set(chosen.map((r) => r.scenarioId));
      return buildTestSpec(
        opts.set.list().filter((s) => wanted.has(s.id)),
        { prefix: prefix.value, ids, includeUml: uml.checked, diagramName: opts.diagramName }
      );
    };

    const renderPreview = (): void => {
      // generated IDs as placeholders (numbered over the checked scenarios)
      let n = 0;
      for (const r of rows) r.id.placeholder = r.box.checked ? testCaseId(cleanTestId(prefix.value), ++n) : '';
      const spec = currentSpec();
      preview.replaceChildren();
      ok.disabled = spec.cases.length === 0;
      if (spec.cases.length === 0) {
        preview.appendChild(el('p', 'rd-ts-empty', 'Choose at least one scenario.'));
        return;
      }
      for (const c of spec.cases) {
        const section = el('section', 'rd-ts-case');
        section.dataset.caseId = c.id;
        section.appendChild(el('h4', undefined, `${c.id} ${c.title}`));
        section.appendChild(el('p', 'rd-ts-objective', c.objective));
        if (c.requirements.length) section.appendChild(el('p', 'rd-ts-reqs', `Requirements: ${c.requirements.join(', ')}`));
        const pre = el('ul', 'rd-ts-pre');
        for (const p of c.preconditions) pre.appendChild(el('li', undefined, p));
        section.append(el('p', 'rd-ts-label', 'Preconditions'), pre);
        const table = el('table', 'rd-ts-table');
        const tr = el('tr');
        for (const h of ['#', 'Given', 'When', 'Then', 'Expected result', 'Requirement IDs']) tr.appendChild(el('th', undefined, h));
        table.appendChild(el('thead')).appendChild(tr);
        const body = table.appendChild(el('tbody'));
        for (const s of c.steps) {
          const row = el('tr');
          row.append(el('td', undefined, String(s.no)), el('td', undefined, s.given), el('td', 'rd-ts-pre-line', whenText(s)), el('td', 'rd-ts-pre-line', thenText(s)), el('td', 'rd-ts-pre-line', s.expected));
          const cell = el('td');
          const req = input('rd-ts-step-req', s.requirements.join(', '), `Requirement IDs of step ${s.no} of ${c.title}`);
          req.addEventListener('change', () => {
            opts.set.updateStep(c.scenarioId, s.stepId, { requirements: req.value });
            schedule();
          });
          cell.appendChild(req);
          row.appendChild(cell);
          body.appendChild(row);
        }
        section.appendChild(table);
        preview.appendChild(section);
      }
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        renderPreview();
      }, 120);
    };
    for (const r of rows) {
      r.box.addEventListener('change', schedule);
      r.id.addEventListener('input', schedule);
    }
    prefix.addEventListener('input', schedule);
    uml.addEventListener('change', schedule);

    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      modal.close();
      resolve();
    };
    const submit = async (): Promise<void> => {
      if (ok.disabled) return;
      const format = (radios.find((r) => r.checked)?.value ?? 'xlsx') as TestSpecFormat;
      writeOptions({ prefix: cleanTestId(prefix.value), includeUml: uml.checked, format });
      const spec = currentSpec();
      if (spec.cases.length === 0) return;
      ok.disabled = true;
      status.textContent = format === 'pdf' ? 'Creating the PDF…' : 'Exporting…';
      try {
        await opts.onExport(spec, format);
        finish();
      } catch (error) {
        status.textContent = `Export failed: ${error instanceof Error ? error.message : String(error)}`;
        ok.disabled = false;
      }
    };
    cancel.addEventListener('click', finish);
    ok.addEventListener('click', () => void submit());
    // Esc cancels; Enter in a field does not export (fields commit on change); focus trap: core/modal.ts
    const modal = openModal({ overlay, dialog, label: 'Test specification', testId: 'test-spec-dialog', closeOnBackdrop: false, onCancel: finish });
    renderPreview();
    ok.focus();
  });
}
