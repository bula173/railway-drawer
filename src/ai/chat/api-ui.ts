/**
 * @file api-ui.ts
 * @brief The "Connect AI API" group of the AI panel (lazy chunk, loaded when the group is first
 *        opened): provider, API key (stored only in this browser), model (free text with
 *        suggestions), base URL / Azure endpoint + deployment + api-version where the provider needs
 *        them, "Test key" (a model-list request), the confirm-changes toggle and an Advanced
 *        disclosure (Anthropic effort, max output tokens).
 */
import { PROVIDERS, isValidBaseUrl, providerInfo, trimBase } from './providers/catalog';
import type { ProviderId } from './providers/catalog';
import { loadAdapter } from './providers/load';
import type { AdapterLoader } from './providers/load';
import { AZURE_API_VERSION, EFFORTS, activeProvider, isModelId, maskKey, withProvider } from './settings';
import type { AiSettings, Effort } from './settings';
import { describeApiError } from './chat-loop';

export interface ApiSettingsHost {
  get(): AiSettings;
  /** Saves the settings (and updates the composer). */
  set(next: AiSettings): void;
  fetchImpl?: typeof fetch;
  loadAdapter?: AdapterLoader;
}

export interface ApiSettingsBlock {
  /** Focuses the first missing field (key, base URL, …). */
  focusMissing(): void;
}

let counter = 0;
const uid = (p: string): string => `${p}-${++counter}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, testId: string, onClick: () => void, extra = ''): HTMLButtonElement {
  const b = el('button', `rd-btn rd-ai-btn ${extra}`.trim(), label);
  b.type = 'button';
  b.dataset.testid = testId;
  b.addEventListener('click', onClick);
  return b;
}

function field(label: string, testId: string, type = 'text'): { wrap: HTMLElement; label: HTMLLabelElement; input: HTMLInputElement } {
  const wrap = el('div', 'rd-ai-field');
  const id = uid('rd-ai-api');
  const l = el('label', 'rd-field-label', label);
  l.htmlFor = id;
  const input = el('input', 'rd-input');
  input.id = id;
  input.type = type;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.dataset.testid = testId;
  wrap.append(l, input);
  return { wrap, label: l, input };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the provider';
  }
}

export function mountApiSettings(container: HTMLElement, host: ApiSettingsHost): ApiSettingsBlock {
  const root = el('div', 'rd-ai-api-body');
  root.dataset.testid = 'ai-api-body';

  // ---------------------------------------------------------------- provider
  const providerId = uid('rd-ai-provider');
  const providerLabel = el('label', 'rd-field-label', 'Provider');
  providerLabel.htmlFor = providerId;
  const providerSelect = el('select', 'rd-input');
  providerSelect.id = providerId;
  providerSelect.dataset.testid = 'ai-provider';
  for (const p of PROVIDERS) providerSelect.append(new Option(p.label, p.id));
  const providerNote = el('p', 'rd-ai-note');
  providerNote.dataset.testid = 'ai-provider-note';

  // ---------------------------------------------------------------- base URL / Azure
  const base = field('Base URL', 'ai-base-url', 'url');
  const baseError = el('p', 'rd-ai-field-error');
  baseError.dataset.testid = 'ai-base-url-error';
  baseError.setAttribute('role', 'alert');
  baseError.hidden = true;
  base.wrap.append(baseError);
  const deployment = field('Deployment name', 'ai-azure-deployment');
  const apiVersion = field('API version', 'ai-azure-api-version');
  apiVersion.input.placeholder = AZURE_API_VERSION;

  // ---------------------------------------------------------------- key
  const key = field('API key', 'ai-key', 'password');
  const keyNote = el('p', 'rd-ai-note rd-ai-key-note');
  keyNote.id = uid('rd-ai-key-note');
  keyNote.dataset.testid = 'ai-key-note';
  keyNote.hidden = true;
  key.input.setAttribute('aria-describedby', keyNote.id);
  const keyToggle = button('Show', 'ai-key-toggle', () => {
    key.input.type = key.input.type === 'password' ? 'text' : 'password';
    keyToggle.textContent = key.input.type === 'password' ? 'Show' : 'Hide';
    keyToggle.setAttribute('aria-pressed', String(key.input.type === 'text'));
  });
  keyToggle.setAttribute('aria-pressed', 'false');
  key.wrap.removeChild(key.input);
  const keyRow = el('div', 'rd-ai-row');
  keyRow.append(key.input, keyToggle);
  key.wrap.append(keyRow);
  const keySave = button(
    'Save key',
    'ai-key-save',
    () => {
      const k = key.input.value.trim();
      if (!k) return;
      host.set(withProvider(host.get(), current(), { apiKey: k }));
      key.input.value = '';
      key.input.type = 'password';
      keyToggle.textContent = 'Show';
      keyToggle.setAttribute('aria-pressed', 'false');
      render();
    },
    'rd-btn-solid rd-btn-primary'
  );
  const keyRemove = button('Remove', 'ai-key-remove', () => {
    host.set(withProvider(host.get(), current(), { apiKey: '' }));
    render();
  });
  key.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      keySave.click();
    }
  });
  const keyButtons = el('div', 'rd-ai-row');
  keyButtons.append(keySave, keyRemove);
  const keyStatus = el('div', 'rd-ai-key-status');
  keyStatus.dataset.testid = 'ai-key-status';
  keyStatus.setAttribute('aria-live', 'polite');
  const aboutKey = button('About your key', 'ai-about-key', () => {
    keyNote.hidden = !keyNote.hidden;
    aboutKey.setAttribute('aria-expanded', String(!keyNote.hidden));
  }, 'rd-ai-disclosure');
  aboutKey.setAttribute('aria-expanded', 'false');
  aboutKey.setAttribute('aria-controls', keyNote.id);

  // ---------------------------------------------------------------- model
  const model = field('Model', 'ai-model');
  const listId = uid('rd-ai-models');
  const datalist = el('datalist');
  datalist.id = listId;
  model.input.setAttribute('list', listId);
  model.wrap.append(datalist);
  const modelHint = el('p', 'rd-ai-note');
  modelHint.dataset.testid = 'ai-model-hint';
  model.wrap.append(modelHint);

  // ---------------------------------------------------------------- test
  const testResult = el('p', 'rd-ai-test-result');
  testResult.dataset.testid = 'ai-key-test-result';
  testResult.setAttribute('aria-live', 'polite');
  const testBtn = button('Test key', 'ai-key-test', () => void testKey(), '');
  testBtn.title = 'A cheap request (the model list) with this key';
  const testRow = el('div', 'rd-ai-row');
  testRow.append(testBtn);

  // ---------------------------------------------------------------- confirm + advanced
  const confirmLabel = el('label', 'rd-ai-check');
  const confirmBox = el('input');
  confirmBox.type = 'checkbox';
  confirmBox.dataset.testid = 'ai-confirm';
  confirmBox.addEventListener('change', () => host.set({ ...host.get(), confirmChanges: confirmBox.checked }));
  confirmLabel.append(confirmBox, document.createTextNode(' Confirm each change (Keep / Discard) — chat and local MCP server'));

  const advanced = el('details', 'rd-ai-advanced');
  advanced.dataset.testid = 'ai-api-advanced';
  const advSummary = el('summary', 'rd-ai-summary-small', 'Advanced');
  const effortId = uid('rd-ai-effort');
  const effortWrap = el('div', 'rd-ai-field');
  const effortLabel = el('label', 'rd-field-label', 'Effort (Anthropic)');
  effortLabel.htmlFor = effortId;
  const effortSelect = el('select', 'rd-input');
  effortSelect.id = effortId;
  effortSelect.dataset.testid = 'ai-effort';
  for (const e of EFFORTS) effortSelect.append(new Option(e, e));
  effortSelect.addEventListener('change', () => host.set({ ...host.get(), effort: effortSelect.value as Effort }));
  effortWrap.append(effortLabel, effortSelect);
  const maxTokens = field('Max output tokens (empty = default)', 'ai-max-tokens', 'number');
  maxTokens.input.min = '256';
  maxTokens.input.step = '256';
  maxTokens.input.addEventListener('change', () => {
    const v = maxTokens.input.value.trim();
    const n = Number(v);
    if (!v) host.set({ ...host.get(), maxTokens: null });
    else if (Number.isInteger(n) && n >= 256 && n <= 1_000_000) host.set({ ...host.get(), maxTokens: n });
    else maxTokens.input.value = host.get().maxTokens ? String(host.get().maxTokens) : '';
  });
  advanced.append(advSummary, effortWrap, maxTokens.wrap);

  root.append(providerLabel, providerSelect, providerNote, base.wrap, deployment.wrap, apiVersion.wrap, key.wrap, keyButtons, keyStatus, aboutKey, keyNote, model.wrap, testRow, testResult, confirmLabel, advanced);
  container.replaceChildren(root);

  // ---------------------------------------------------------------- behaviour
  const current = (): ProviderId => host.get().provider;

  providerSelect.addEventListener('change', () => {
    host.set({ ...host.get(), provider: providerSelect.value as ProviderId });
    testResult.textContent = '';
    delete testResult.dataset.status;
    render();
  });

  base.input.addEventListener('change', () => {
    const v = trimBase(base.input.value);
    const info = providerInfo(current());
    if (v && !isValidBaseUrl(v)) {
      baseError.textContent = 'Use an https:// URL (plain http only for localhost / 127.0.0.1).';
      baseError.hidden = false;
      base.input.setAttribute('aria-invalid', 'true');
      return;
    }
    baseError.hidden = true;
    base.input.removeAttribute('aria-invalid');
    host.set(withProvider(host.get(), info.id, { baseUrl: v === info.baseUrl ? '' : v }));
    render();
  });
  deployment.input.addEventListener('change', () => host.set(withProvider(host.get(), current(), { deployment: deployment.input.value.trim() })));
  apiVersion.input.addEventListener('change', () => host.set(withProvider(host.get(), current(), { apiVersion: apiVersion.input.value.trim() })));
  model.input.addEventListener('change', () => {
    const v = model.input.value.trim();
    if (v && !isModelId(v)) {
      modelHint.textContent = 'Not a valid model id (letters, digits, . - _ : @ /).';
      return;
    }
    host.set(withProvider(host.get(), current(), { model: v }));
    render();
  });

  async function testKey(): Promise<void> {
    const s = host.get();
    const typed = key.input.value.trim();
    const active = activeProvider(typed ? withProvider(s, s.provider, { apiKey: typed }) : s);
    if (active.info.keyRequired && !active.config.apiKey) {
      testResult.dataset.status = 'error';
      testResult.textContent = 'Enter an API key first.';
      key.input.focus();
      return;
    }
    if (!active.baseUrl || !isValidBaseUrl(active.baseUrl)) {
      testResult.dataset.status = 'error';
      testResult.textContent = `Enter a valid ${active.info.azure ? 'endpoint' : 'base URL'} first.`;
      base.input.focus();
      return;
    }
    testBtn.disabled = true;
    testResult.dataset.status = 'pending';
    testResult.textContent = 'Testing…';
    try {
      const adapter = await (host.loadAdapter ?? loadAdapter)(active.info.family);
      const message = await adapter.testKey({ ...active, signal: AbortSignal.timeout(20_000), fetchImpl: host.fetchImpl });
      testResult.dataset.status = 'ok';
      testResult.textContent = message;
    } catch (error) {
      testResult.dataset.status = 'error';
      testResult.textContent = describeApiError(error);
    } finally {
      testBtn.disabled = false;
    }
  }

  function render(): void {
    const s = host.get();
    const { info, config, baseUrl } = activeProvider(s);
    providerSelect.value = info.id;
    providerNote.textContent = info.note;
    base.wrap.hidden = info.baseUrlField === 'none';
    base.label.textContent = info.azure ? 'Endpoint (https://<resource>.openai.azure.com)' : 'Base URL';
    base.input.placeholder = info.azure ? 'https://my-resource.openai.azure.com' : info.baseUrl;
    if (document.activeElement !== base.input) base.input.value = config.baseUrl || info.baseUrl;
    deployment.wrap.hidden = !info.azure;
    apiVersion.wrap.hidden = !info.azure;
    deployment.input.value = config.deployment;
    apiVersion.input.value = config.apiVersion;
    key.label.textContent = info.keyRequired ? `${info.label} API key` : 'API key (optional)';
    key.input.placeholder = info.keyPlaceholder;
    keyStatus.textContent = config.apiKey ? `Key saved in this browser: ${maskKey(config.apiKey)}` : 'No key saved.';
    keyRemove.disabled = !config.apiKey;
    keyNote.textContent = `Your key is stored only in this browser (localStorage) and sent only to ${hostOf(baseUrl)} with your requests — never to a Railway Drawer server, file or share link. The browser calls the API directly: any script running on this page or anyone using this browser profile could read the key, so use a key with a spending limit, avoid shared computers and remove it when done. Your prompts and the diagram data the assistant reads go to ${info.label}.`;
    datalist.replaceChildren(...info.models.map((m) => new Option(m.label, m.id)));
    model.input.placeholder = info.models[0]?.id ?? 'model id';
    if (document.activeElement !== model.input) model.input.value = config.model;
    modelHint.textContent = info.models[0] ? `Empty = ${info.models[0].id}. Any model id of ${info.label} can be typed in.` : 'Type the model id.';
    confirmBox.checked = s.confirmChanges;
    effortWrap.hidden = info.family !== 'anthropic';
    effortSelect.value = s.effort;
    if (document.activeElement !== maxTokens.input) maxTokens.input.value = s.maxTokens ? String(s.maxTokens) : '';
  }

  render();
  return {
    focusMissing: () => {
      const { info, config, baseUrl } = activeProvider(host.get());
      if (info.keyRequired && !config.apiKey) key.input.focus();
      else if (!baseUrl) base.input.focus();
      else if (info.azure && !config.deployment) deployment.input.focus();
      else model.input.focus();
    },
  };
}
