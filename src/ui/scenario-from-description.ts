/**
 * @file scenario-from-description.ts
 * @brief Extras > Scenario from Description… (also the Scenarios panel's "From description…"):
 *        paste a free-text scenario (Polish or English), the AI provider configured in the AI panel
 *        draws the layout and the train and builds an animated scenario (runner:
 *        src/ai/scenario-from-description.ts). Progress = the tool log; Cancel stops the run; on
 *        success the dialog closes and the scenario view plays step 1, with one Undo for the whole run
 *        in the notification. No provider configured: explains it and opens the AI tab. Lazy chunk
 *        (loaded by the command on first use).
 */
import './scenario-from-description.css';
import { readSettings, missingForChat, activeProvider } from '../ai/chat/settings';
import type { AdapterLoader } from '../ai/chat/providers/load';
import { DEFAULT_DESCRIPTION_OPTIONS, DESCRIPTION_EXAMPLE, runScenarioFromDescription } from '../ai/scenario-from-description';
import type { DescriptionLanguage, DescriptionLevel, DescriptionOptions, DescriptionRun, DescriptionRunResult } from '../ai/scenario-from-description';
import { activeTabTarget } from '../ai/app-target';
import { getToolDef } from '../ai/tool-defs';
import { undoTurnEdits } from '../ai/undo-edits';
import type { TurnEdits } from '../ai/undo-edits';
import { installedScenarios } from '../scenarios/install-scenarios';
import { openAppModal } from './app-dialogs';
import type { AppModal } from './app-dialogs';
import type { TabManager } from './tabs';

export interface ScenarioFromDescriptionDeps {
  tabManager: TabManager;
  notify: { success(message: string, options?: { duration?: number; action?: { label: string; callback: () => void } }): unknown; error(message: string): unknown };
  /** Tests: fetch for the provider APIs. */
  fetchImpl?: typeof fetch;
  /** Tests: provider adapters without dynamic import. */
  loadAdapter?: AdapterLoader;
}

const LANGUAGES: Array<[DescriptionLanguage, string]> = [
  ['auto', 'Same as the description'],
  ['pl', 'Polski'],
  ['en', 'English'],
];

const LEVELS: Array<[DescriptionLevel, string]> = [
  ['auto', 'From the description'],
  ['1', 'Level 1'],
  ['2', 'Level 2'],
  ['3', 'Level 3'],
  ['none', 'No ETCS (interlocking only)'],
];

let uid = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function btn(label: string, className: string, testId: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className, label);
  b.type = 'button';
  b.dataset.testid = testId;
  b.addEventListener('click', onClick);
  return b;
}

function select<T extends string>(label: string, testId: string, options: Array<[T, string]>, value: T): { box: HTMLLabelElement; field: HTMLSelectElement } {
  const box = el('label', 'rd-sfd-option', label);
  const field = el('select', 'rd-tpl-modal-input rd-sfd-select');
  field.dataset.testid = testId;
  for (const [v, text] of options) {
    const option = el('option', undefined, text);
    option.value = v;
    field.append(option);
  }
  field.value = value;
  box.append(field);
  return { box, field };
}

function checkbox(label: string, testId: string, checked: boolean): { box: HTMLLabelElement; field: HTMLInputElement } {
  const box = el('label', 'rd-sfd-check');
  const field = el('input');
  field.type = 'checkbox';
  field.checked = checked;
  field.dataset.testid = testId;
  box.append(field, document.createTextNode(` ${label}`));
  return { box, field };
}

/** Shows the AI tab of the right panel (where the provider and the key are set). */
function showAiPanel(): void {
  document.querySelector<HTMLButtonElement>('.right-panel-switch-btn[data-right-panel="ai"]')?.click();
}

/** Opens the dialog (one at a time is enough: the modal primitive keeps it on top). */
export function openScenarioFromDescription(deps: ScenarioFromDescriptionDeps): AppModal {
  let run: DescriptionRun | null = null;
  let edits: TurnEdits[] = [];

  const modal = openAppModal({
    title: 'Scenario from Description',
    testId: 'scenario-from-description',
    className: 'rd-sfd-dialog',
    onCancel: () => {
      if (run) run.stop();
      else modal.close();
    },
  });

  const intro = el('p', 'rd-tpl-modal-hint rd-sfd-intro');
  intro.id = `rd-sfd-intro-${++uid}`;
  modal.dialog.setAttribute('aria-describedby', intro.id);

  // provider notice (no key: what to do, and a way to the AI tab)
  const notice = el('div', 'rd-sfd-notice');
  notice.dataset.testid = 'sfd-no-provider';
  notice.setAttribute('role', 'status');
  const noticeText = el('p', 'rd-sfd-notice-text');
  const openAi = btn('Open the AI tab', 'rd-tpl-btn rd-tpl-btn-small', 'sfd-open-ai', () => {
    modal.close();
    showAiPanel();
  });
  notice.append(noticeText, openAi);

  const textId = `rd-sfd-text-${uid}`;
  const textLabel = el('label', 'rd-tpl-modal-label', 'Scenario description');
  textLabel.htmlFor = textId;
  const text = el('textarea', 'rd-tpl-modal-input rd-sfd-text');
  text.id = textId;
  text.rows = 6;
  text.spellcheck = true;
  text.placeholder = `e.g. ${DESCRIPTION_EXAMPLE}`;
  text.dataset.testid = 'sfd-text';
  const example = btn('Insert example', 'rd-tpl-btn rd-tpl-btn-small rd-sfd-example', 'sfd-example', () => {
    text.value = DESCRIPTION_EXAMPLE;
    text.focus();
  });

  const lang = select('Language', 'sfd-language', LANGUAGES, DEFAULT_DESCRIPTION_OPTIONS.language);
  const level = select('ETCS level', 'sfd-level', LEVELS, DEFAULT_DESCRIPTION_OPTIONS.level);
  const template = checkbox('Start from a matching template', 'sfd-template', DEFAULT_DESCRIPTION_OPTIONS.useTemplate);
  const newTab = checkbox('Draw in a new tab', 'sfd-new-tab', DEFAULT_DESCRIPTION_OPTIONS.newTab);
  const options = el('div', 'rd-sfd-options');
  options.append(lang.box, level.box, template.box, newTab.box);

  const error = el('div', 'rd-tpl-modal-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;

  // progress: the tool log and the model's text
  const progress = el('div', 'rd-sfd-progress');
  progress.hidden = true;
  const status = el('p', 'rd-sfd-status');
  status.dataset.testid = 'sfd-status';
  status.setAttribute('aria-live', 'polite');
  const log = el('ol', 'rd-sfd-log');
  log.dataset.testid = 'sfd-log';
  log.setAttribute('role', 'log');
  log.setAttribute('aria-label', 'Tool log');
  log.tabIndex = 0;
  const reply = el('p', 'rd-sfd-reply');
  reply.dataset.testid = 'sfd-reply';
  reply.hidden = true;
  progress.append(status, log, reply);

  const undoBtn = btn('Undo changes', 'rd-tpl-btn', 'sfd-undo', () => undo());
  undoBtn.hidden = true;
  const cancelBtn = btn('Close', 'rd-tpl-btn', 'sfd-cancel', () => {
    if (run) run.stop();
    else modal.close();
  });
  const drawBtn = btn('Draw scenario', 'rd-tpl-btn rd-tpl-btn-primary', 'sfd-draw', () => void start());

  modal.body.append(intro, notice, textLabel, text, example, options, error, progress);
  modal.actions.append(undoBtn, cancelBtn, drawBtn);

  const fields = [text, example, lang.field, level.field, template.field, newTab.field];

  const refreshProvider = (): boolean => {
    const settings = readSettings();
    const missing = missingForChat(settings);
    const provider = activeProvider(settings);
    intro.textContent =
      'Paste or type the scenario in Polish or English: the trains, signals, balise groups, RBC, km and what happens in which order. ' +
      `The AI assistant${missing ? '' : ` (${provider.info.label}, ${provider.model || 'default model'})`} draws the layout and the train and builds a scenario that plays in the scenario view.`;
    notice.hidden = !missing;
    noticeText.textContent = missing
      ? `No AI provider is ready: add your ${missing === 'API key' ? 'API key' : `${provider.info.label} ${missing}`} in the AI tab (Connect AI API). The key stays in this browser.`
      : '';
    drawBtn.disabled = !!missing || !!run;
    return !missing;
  };

  const setRunning = (running: boolean): void => {
    for (const f of fields) f.disabled = running;
    drawBtn.hidden = running;
    cancelBtn.textContent = running ? 'Cancel' : 'Close';
    cancelBtn.classList.toggle('rd-tpl-btn-danger', running);
    undoBtn.hidden = running || edits.every((e) => e.edits.length === 0);
    refreshProvider();
  };

  const toolLine = (name: string): HTMLLIElement => {
    const line = el('li', 'rd-sfd-tool', `${getToolDef(name)?.title ?? name}…`);
    line.dataset.tool = name;
    line.dataset.status = 'pending';
    log.append(line);
    log.scrollTop = log.scrollHeight;
    return line;
  };

  function undo(): void {
    const { undone, total } = undoTurnEdits(edits);
    edits = [];
    undoBtn.hidden = true;
    status.textContent = undone === total ? `Undid ${undone} change${undone === 1 ? '' : 's'}.` : `Undid ${undone} of ${total} changes; later edits were kept (use Edit > Undo for the rest).`;
  }

  const finish = (result: DescriptionRunResult, opts: DescriptionOptions): void => {
    run = null;
    edits = result.edits;
    const { turn, scenario } = result;
    if (result.reply) {
      reply.textContent = result.reply;
      reply.hidden = false;
    }
    if (scenario && turn.end !== 'stopped' && turn.end !== 'error') {
      modal.close();
      try {
        scenario.target.showScenario?.(scenario.id, 0);
        installedScenarios()?.viewer.play();
      } catch (e) {
        deps.notify.error(`The scenario was built but could not be shown: ${e instanceof Error ? e.message : String(e)}`);
      }
      const runEdits = edits;
      deps.notify.success(`Scenario "${scenario.name}" (${scenario.steps} step${scenario.steps === 1 ? '' : 's'}) is playing${opts.newTab ? ' in a new tab' : ''}.`, {
        duration: 10_000,
        action: {
          label: 'Undo',
          callback: () => {
            installedScenarios()?.viewer.close();
            const { undone, total } = undoTurnEdits(runEdits);
            if (undone < total) deps.notify.error(`Undid ${undone} of ${total} changes; later edits were kept (use Edit > Undo for the rest).`);
          },
        },
      });
      return;
    }
    setRunning(false);
    const changes = edits.reduce((n, e) => n + e.edits.length, 0);
    const kept = changes > 0 ? ` ${changes} change${changes === 1 ? ' was' : 's were'} made: Undo changes removes them.` : '';
    if (turn.end === 'stopped') status.textContent = `Cancelled.${kept}`;
    else if (turn.end === 'error') status.textContent = `${turn.message ?? 'The AI request failed.'}${kept}`;
    else status.textContent = `${turn.message ?? 'The AI finished without building a scenario.'}${kept}`;
    status.dataset.state = 'error';
  };

  async function start(): Promise<void> {
    if (run) return;
    const description = text.value.trim();
    if (!description) {
      error.textContent = 'Please describe the scenario first.';
      error.hidden = false;
      text.focus();
      return;
    }
    error.hidden = true;
    if (!refreshProvider()) return;
    const opts: DescriptionOptions = {
      language: lang.field.value as DescriptionLanguage,
      level: level.field.value as DescriptionLevel,
      useTemplate: template.field.checked,
      newTab: newTab.field.checked,
    };
    if (opts.newTab || !deps.tabManager.getActiveTab()) deps.tabManager.openNewTab();
    edits = [];
    log.replaceChildren();
    reply.textContent = '';
    reply.hidden = true;
    progress.hidden = false;
    status.textContent = 'Asking the AI assistant… (Cancel stops it)';
    delete status.dataset.state;
    const lines = new Map<string, HTMLLIElement>();
    let streamed = '';
    run = runScenarioFromDescription({
      description,
      options: opts,
      settings: () => readSettings(),
      target: () => activeTabTarget(deps.tabManager),
      fetchImpl: deps.fetchImpl,
      loadAdapter: deps.loadAdapter,
      events: {
        onMessageStart: () => {
          streamed = '';
        },
        onText: (delta) => {
          streamed += delta;
          reply.textContent = streamed;
          reply.hidden = !streamed.trim();
        },
        onToolStart: (call) => {
          lines.set(call.id, toolLine(call.name));
          status.textContent = `Working: ${getToolDef(call.name)?.title ?? call.name}… (${log.children.length} tool call${log.children.length === 1 ? '' : 's'})`;
        },
        onToolEnd: (call, outcome) => {
          const line = lines.get(call.id) ?? toolLine(call.name);
          line.dataset.status = outcome.ok ? 'ok' : 'error';
          line.textContent = `${outcome.ok ? '✓' : '✗'} ${outcome.summary}`;
          if (!outcome.ok && typeof outcome.result.error === 'string' && !outcome.summary.includes(outcome.result.error)) {
            line.append(el('span', 'rd-sfd-tool-detail', ` — ${outcome.result.error.slice(0, 200)}`));
          }
        },
      },
    });
    setRunning(true);
    finish(await run.done, opts);
  }

  refreshProvider();
  (drawBtn.disabled ? openAi : text).focus();
  return modal;
}
