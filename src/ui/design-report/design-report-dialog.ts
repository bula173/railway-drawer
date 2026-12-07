/**
 * @file design-report-dialog.ts
 * @brief File > Export > Design Report (PDF)…: the sections (checkboxes, order with up / down),
 *        the language (after the title block), progress with Cancel, then the PDF download.
 *        The choice is stored (STORAGE_KEYS.designReport). Loaded on first use (ui/commands/print.ts).
 */
import { openModal } from '../../core/modal';
import { readItem, writeItem } from '../../core/safe-storage';
import { STORAGE_KEYS } from '../../core/storage-keys';
import { globalNotificationManager } from '../notification';
import type { ReportSource } from './report-data';
import { enabledSections, moveSection, normalizeChoice, sectionDef, type ReportChoice, type ReportLang } from './report-plan';
import './design-report.css';

interface Stored extends ReportChoice {
  lang?: ReportLang;
}

function readStored(): Stored {
  try {
    const raw = JSON.parse(readItem(STORAGE_KEYS.designReport) ?? 'null') as Record<string, unknown> | null;
    const choice = normalizeChoice(raw);
    return { ...choice, lang: raw?.lang === 'pl' || raw?.lang === 'en' ? raw.lang : undefined };
  } catch {
    return normalizeChoice(null);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Opens the dialog for a tab; resolves when it is closed. */
export function openDesignReportDialog(source: ReportSource): Promise<void> {
  return new Promise((resolve) => {
    const stored = readStored();
    let choice: ReportChoice = { order: stored.order, disabled: stored.disabled };
    const overlay = el('div', 'rd-tpl-modal-overlay');
    const dialog = el('div', 'rd-tpl-modal rd-dr-dialog');
    const title = el('h2', 'rd-tpl-modal-title', 'Design report (PDF)');
    dialog.appendChild(title);
    dialog.appendChild(
      el('p', 'rd-dr-hint', 'One PDF of the whole design: choose the sections and their order. Railway tables come from the shown page; drawing sheets from every page.')
    );

    const langRow = el('label', 'rd-dr-field', 'Language ');
    const lang = el('select', 'rd-dr-lang');
    lang.dataset.testid = 'design-report-lang';
    for (const [value, text] of [
      ['pl', 'Polski'],
      ['en', 'English'],
    ] as const) {
      const o = el('option', undefined, text);
      o.value = value;
      lang.appendChild(o);
    }
    lang.value = stored.lang ?? source.document.titleBlock.get().lang ?? 'pl';
    langRow.appendChild(lang);
    dialog.appendChild(langRow);

    const fs = el('fieldset', 'rd-dr-sections');
    fs.appendChild(el('legend', undefined, 'Sections'));
    const list = el('ol', 'rd-dr-list');
    list.dataset.testid = 'design-report-sections';
    fs.appendChild(list);
    dialog.appendChild(fs);

    const renderList = (focusId?: string, focusDir?: 'up' | 'down'): void => {
      list.replaceChildren();
      const off = new Set(choice.disabled);
      for (const id of choice.order) {
        const def = sectionDef(id);
        const li = el('li', 'rd-dr-row');
        li.dataset.section = id;
        const label = el('label', 'rd-dr-check');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = !off.has(id);
        box.dataset.section = id;
        box.addEventListener('change', () => {
          const set = new Set(choice.disabled);
          if (box.checked) set.delete(id);
          else set.add(id);
          choice = { ...choice, disabled: [...set] };
          update();
        });
        const name = el('span', 'rd-dr-name', def.title.en);
        label.append(box, name);
        const hint = el('span', 'rd-dr-row-hint', def.hint);
        const moves = el('span', 'rd-dr-moves');
        for (const [dir, delta, glyph] of [
          ['up', -1, '▲'],
          ['down', 1, '▼'],
        ] as const) {
          const b = el('button', 'rd-tpl-btn rd-dr-move', glyph);
          b.type = 'button';
          b.dataset.dir = dir;
          b.setAttribute('aria-label', `Move ${def.title.en} ${dir}`);
          const next = moveSection(choice, id, delta);
          b.disabled = next === choice;
          b.addEventListener('click', () => {
            choice = moveSection(choice, id, delta);
            renderList(id, dir);
          });
          moves.appendChild(b);
        }
        li.append(label, hint, moves);
        list.appendChild(li);
      }
      if (focusId) {
        const btn = list.querySelector<HTMLButtonElement>(`li[data-section="${focusId}"] button[data-dir="${focusDir}"]`);
        (btn && !btn.disabled ? btn : list.querySelector<HTMLInputElement>(`li[data-section="${focusId}"] input`))?.focus();
      }
      update();
    };

    const progress = el('progress', 'rd-dr-progress');
    progress.max = 1;
    progress.value = 0;
    progress.hidden = true;
    progress.dataset.testid = 'design-report-progress';
    const status = el('p', 'rd-dr-status');
    status.setAttribute('role', 'status');
    const actions = el('div', 'rd-tpl-modal-actions');
    const cancel = el('button', 'rd-tpl-btn', 'Cancel');
    cancel.type = 'button';
    const ok = el('button', 'rd-tpl-btn rd-tpl-btn-primary rd-dr-create', 'Create PDF');
    ok.type = 'button';
    actions.append(cancel, ok);
    dialog.append(progress, status, actions);
    overlay.appendChild(dialog);

    let running: AbortController | null = null;
    const update = (): void => {
      const body = enabledSections(choice).filter((id) => id !== 'cover' && id !== 'toc');
      ok.disabled = running !== null || body.length === 0;
      if (!running) status.textContent = body.length === 0 ? 'Choose at least one section besides the cover and contents.' : '';
    };

    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      modal.close();
      resolve();
    };
    const save = (): void => {
      try {
        writeItem(STORAGE_KEYS.designReport, JSON.stringify({ order: choice.order, disabled: choice.disabled, lang: lang.value }));
      } catch {
        // storage blocked
      }
    };
    const submit = async (): Promise<void> => {
      if (ok.disabled) return;
      save();
      running = new AbortController();
      ok.disabled = true;
      fs.disabled = true;
      lang.disabled = true;
      progress.hidden = false;
      status.textContent = 'Preparing…';
      try {
        const { exportDesignReport } = await import('./design-report');
        const file = await exportDesignReport(source, {
          sections: enabledSections(choice),
          lang: lang.value === 'en' ? 'en' : 'pl',
          signal: running.signal,
          onProgress: (n, total, label) => {
            progress.max = Math.max(1, total);
            progress.value = n;
            status.textContent = `${label}…`;
          },
        });
        globalNotificationManager.success(`Design report (${file.pages} pages) exported as ${file.fileName}`);
        running = null;
        finish();
      } catch (error) {
        const cancelled = running?.signal.aborted || (error instanceof Error && error.name === 'AbortError');
        running = null;
        fs.disabled = false;
        lang.disabled = false;
        progress.hidden = true;
        update();
        status.textContent = cancelled ? 'Cancelled.' : `The report failed: ${error instanceof Error ? error.message : String(error)}`;
        if (!cancelled) console.error('[DesignReport]', error);
      }
    };
    const onCancel = (): void => {
      // the first Cancel during a run stops it; otherwise it closes the dialog
      if (running) running.abort();
      else finish();
    };
    cancel.addEventListener('click', onCancel);
    ok.addEventListener('click', () => void submit());
    const modal = openModal({ overlay, dialog, labelledBy: title, testId: 'design-report-dialog', closeOnBackdrop: false, onCancel });
    renderList();
    ok.focus();
  });
}
