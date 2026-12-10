/**
 * @file ai-panel.ts
 * @brief The right panel "AI" (lazy chunk): chat with the user's own key of the chosen provider
 *        (adapters in chat/providers/*, each a lazy chunk), streaming answer, visible tool log,
 *        confirm-changes mode (each drawing change is shown and waits for Keep / Discard), Stop,
 *        Undo AI turn, New conversation; below it two groups: "Connect via MCP to local app" (the
 *        setup script generator with the pairing controls; lazy setup-script/setup-ui.ts) and
 *        "Connect AI API" (provider, key stored only in this browser, model; lazy chat/api-ui.ts).
 *        Tool calls from the chat and from MCP clients run through the same runner on the ACTIVE tab.
 *        Host mode (embed mode, AI through the host page: host-ai.ts): no key, no MCP, settings only in
 *        memory; a note says whose key and model answer.
 */
import './ai-panel.css';
import { EMBED_MODE } from '../config/embed-mode';
import { STORAGE_KEYS } from '../core/storage-keys';
import { getStorage } from '../core/safe-storage';
import { renderMarkdown, sanitizeHtml } from '../scenarios/markdown';
import { diffCountsText, diffSnapshots } from '../scenarios/scenario-diff';
import type { TabManager } from '../ui/tabs';
import { activeTabTarget } from './app-target';
import { BridgeClient } from './bridge/client';
import type { BridgeStatus } from './bridge/client';
import { clearRemotePairing, createRemotePairing, localBridgeUrl, readLocalBridge, readRemotePairing, remoteBridgeUrl } from './bridge/pairing';
import type { RemotePairing } from './bridge/pairing';
import { CALL_TIMEOUT_MS, hashSecret } from './bridge/protocol';
import type { ApiSettingsBlock } from './chat/api-ui';
import { ChatSession, describeApiError } from './chat/chat-loop';
import type { ToolCall } from './chat/chat-loop';
import type { AdapterLoader } from './chat/providers/load';
import { activeProvider, defaultSettings, missingForChat, readSettings, writeSettings } from './chat/settings';
import type { AiSettings } from './chat/settings';
import { buildSystemPrompt } from './system-prompt';
import { hostAiChannel, onHostAiChannel } from './host-ai';
import { getToolDef } from './tool-defs';
import { executeAiTool } from './tools';
import type { ToolOutcome } from './tools';
import { undoOwnEdits, undoTurnEdits } from './undo-edits';
import type { TurnEdits } from './undo-edits';

export { undoOwnEdits } from './undo-edits';

export interface AiNotifier {
  success(message: string): void;
  error(message: string): void;
}

export interface AiPanelOptions {
  tabManager: TabManager;
  notify?: AiNotifier;
  /** Tests: fetch for the provider APIs. */
  fetchImpl?: typeof fetch;
  /** Tests: provider adapters without dynamic import. */
  loadAdapter?: AdapterLoader;
  /** Site origin for the remote MCP URLs (default location.origin). */
  origin?: string;
  /** AI through the host page only (default: embed mode). */
  hostMode?: boolean;
}

export interface AiPanel {
  focus(): void;
  destroy(): void;
}

/** chat = in-app chat, mcp = local MCP bridge (127.0.0.1), mcp-remote = paired remote MCP client. */
type Source = 'chat' | 'mcp' | 'mcp-remote';

/** Open state of the two groups below the chat (remembered in this browser). */
interface GroupState {
  mcp?: boolean;
  api?: boolean;
}

function readGroups(): GroupState {
  try {
    const raw = getStorage('local')?.getItem(STORAGE_KEYS.aiPanelGroups);
    const v = raw ? (JSON.parse(raw) as GroupState) : {};
    return { ...(typeof v.mcp === 'boolean' ? { mcp: v.mcp } : {}), ...(typeof v.api === 'boolean' ? { api: v.api } : {}) };
  } catch {
    return {};
  }
}

function writeGroups(state: GroupState): void {
  try {
    getStorage('local')?.setItem(STORAGE_KEYS.aiPanelGroups, JSON.stringify(state));
  } catch {
    /* not remembered: fine */
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function btn(label: string, className: string, testId: string, onClick: () => void, title?: string): HTMLButtonElement {
  const b = el('button', `rd-btn rd-ai-btn ${className}`.trim(), label);
  b.type = 'button';
  b.dataset.testid = testId;
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

/** Example prompts of the empty chat ("Try:" chips): EN and PL like the users' requests. */
export const AI_EXAMPLE_PROMPTS: readonly string[] = [
  'A single-track station with two points and main signals at both ends',
  'A double-track line from km 0 to 5 with ETCS L2 marker boards every kilometre',
  'Przygotuj scenariusz wjazdu pociągu na tor 2',
];

let idCounter = 0;
const uid = (p: string): string => `${p}-${++idCounter}`;

/** Markdown of an assistant message as a safe fragment: no images (they would load URLs the model chose). */
function markdownFragment(text: string): DocumentFragment {
  const frag = sanitizeHtml(renderMarkdown(text));
  frag.querySelectorAll('img').forEach((img) => img.replaceWith(document.createTextNode(img.getAttribute('alt') ?? '')));
  return frag;
}

/** A collapsible group below the chat (details/summary: keyboard + expanded state built in). */
function group(title: string, testId: string, open: boolean, onToggle: (open: boolean) => void): { box: HTMLDetailsElement; body: HTMLElement } {
  const box = el('details', 'rd-ai-section rd-ai-group');
  box.dataset.testid = testId;
  const summary = el('summary', 'rd-ai-summary', title);
  summary.dataset.testid = `${testId}-summary`;
  const body = el('div', 'rd-ai-group-body');
  box.append(summary, body);
  box.open = open;
  box.addEventListener('toggle', () => onToggle(box.open));
  return { box, body };
}

export function mountAiPanel(container: HTMLElement, options: AiPanelOptions): AiPanel {
  const { tabManager } = options;
  const origin = options.origin ?? window.location.origin;
  const hostMode = options.hostMode ?? EMBED_MODE;
  // host mode: the host's provider (host.ts), settings in memory only (an embedded editor has no storage)
  let settings: AiSettings = hostMode ? { ...defaultSettings(), provider: 'host' } : readSettings();
  const saveSettings = (next: AiSettings): void => {
    settings = next;
    if (!hostMode && !writeSettings(settings)) options.notify?.error('The browser did not allow saving the AI settings (they last until the page is closed).');
    updateComposer();
  };
  const chat = new ChatSession(buildSystemPrompt(), () => settings, { fetchImpl: options.fetchImpl, loadAdapter: options.loadAdapter });
  let turnEdits: TurnEdits[] = [];
  const pendingDecisions = new Set<(keep: boolean) => void>();
  const groups = readGroups();
  const rememberGroup = (key: keyof GroupState, open: boolean): void => {
    groups[key] = open;
    writeGroups(groups);
  };

  container.replaceChildren();
  const root = el('div', 'rd-ai-panel');
  root.dataset.testid = 'ai-panel';

  // ------------------------------------------------------------------ log
  const log = el('div', 'rd-ai-log');
  log.setAttribute('role', 'log');
  log.setAttribute('aria-live', 'polite');
  log.setAttribute('aria-label', 'AI conversation');
  log.tabIndex = 0;
  log.dataset.testid = 'ai-log';
  // Empty state: what to do + example prompts as chips (a click puts the prompt into the composer); not styled like
  // the input, so the example is never mistaken for typed text
  const empty = el('div', 'rd-ai-empty');
  empty.append(el('p', 'rd-ai-empty-text', 'Describe what to draw or change in the diagram.'));
  const tryRow = el('div', 'rd-ai-try');
  tryRow.setAttribute('role', 'group');
  tryRow.setAttribute('aria-label', 'Example prompts');
  tryRow.append(el('span', 'rd-ai-try-label', 'Try:'));
  for (const example of AI_EXAMPLE_PROMPTS) {
    const chip = btn(example, 'rd-ai-chip', 'ai-example', () => {
      input.value = example;
      input.focus();
      input.setSelectionRange(example.length, example.length);
    }, 'Put this example into the message box');
    tryRow.append(chip);
  }
  empty.append(tryRow);
  log.append(empty);
  const scroll = (): void => {
    log.scrollTop = log.scrollHeight;
  };
  const addEntry = (node: HTMLElement): HTMLElement => {
    empty.remove();
    log.append(node);
    scroll();
    return node;
  };

  // ------------------------------------------------------------------ composer
  const composer = el('div', 'rd-ai-composer');
  const inputId = uid('rd-ai-input');
  const inputLabel = el('label', 'rd-visually-hidden rd-ai-sr', 'Message to the AI assistant');
  inputLabel.htmlFor = inputId;
  const input = el('textarea', 'rd-input rd-ai-input');
  input.id = inputId;
  input.rows = 3;
  input.placeholder = 'What should the drawing show? (Enter sends, Shift+Enter: new line)';
  input.dataset.testid = 'ai-input';
  const sendBtn = btn('Send', 'rd-btn-solid rd-btn-primary', 'ai-send', () => void send());
  const stopBtn = btn('Stop', 'rd-btn-solid rd-btn-danger', 'ai-stop', () => stop());
  stopBtn.hidden = true;
  const undoBtn = btn('Undo AI turn', '', 'ai-undo-turn', () => undoTurn(), 'Undo every change of the last AI turn');
  const resetBtn = btn('New conversation', '', 'ai-reset', () => resetConversation(), 'Forget the conversation (the drawing stays)');
  const composerButtons = el('div', 'rd-ai-row rd-ai-composer-buttons');
  composerButtons.append(sendBtn, stopBtn, undoBtn, resetBtn);
  const keyHint = el('p', 'rd-ai-note rd-ai-key-hint');
  keyHint.dataset.testid = 'ai-key-hint';
  composer.append(inputLabel, input, composerButtons, keyHint);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === 'Escape' && chat.running) {
      e.preventDefault();
      stop();
    }
  });

  const updateComposer = (): void => {
    const running = chat.running;
    sendBtn.hidden = running;
    stopBtn.hidden = !running;
    const missing = hostMode ? (hostAiChannel() ? '' : 'host') : missingForChat(settings);
    sendBtn.disabled = missing !== '';
    undoBtn.disabled = running || turnEdits.every((t) => t.edits.length === 0);
    resetBtn.disabled = running;
    keyHint.textContent = hostMode
      ? missing
        ? 'AI is turned off by the host page.'
        : ''
      : missing
      ? `Choose a provider and add your ${missing === 'API key' ? 'API key' : `${activeProvider(settings).info.label} ${missing}`} in Connect AI API to chat. MCP clients (Connect via MCP to local app) don't need a key.`
      : '';
    keyHint.hidden = !missing;
  };

  // ------------------------------------------------------------------ tool runner (chat + MCP)
  const decide = (card: HTMLElement, signal?: AbortSignal): Promise<boolean> =>
    new Promise((resolve) => {
      const done = (keep: boolean): void => {
        pendingDecisions.delete(done);
        card.dataset.decision = keep ? 'kept' : 'discarded';
        card.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = true));
        resolve(keep);
      };
      pendingDecisions.add(done);
      const keep = btn('Keep', 'rd-btn-solid rd-btn-primary', 'ai-keep', () => done(true));
      const discard = btn('Discard', '', 'ai-discard', () => done(false));
      const row = el('div', 'rd-ai-row');
      row.append(keep, discard);
      card.append(row);
      signal?.addEventListener('abort', () => done(false), { once: true });
      keep.focus();
    });

  const runTool = async (source: Source, name: string, toolInput: unknown, signal?: AbortSignal): Promise<ToolOutcome> => {
    const def = getToolDef(name);
    const line = addEntry(el('div', 'rd-ai-tool'));
    line.dataset.tool = name;
    line.dataset.status = 'pending';
    line.dataset.source = source;
    const prefix = source === 'chat' ? '' : 'MCP · ';
    line.textContent = `${prefix}${def?.title ?? name}…`;
    const target = activeTabTarget(tabManager);
    if (!target) {
      line.dataset.status = 'error';
      line.textContent = 'No diagram tab is open.';
      return { ok: false, summary: 'No tab', result: { error: 'No diagram tab is open in Railway Drawer.' }, edits: [] };
    }
    // remote MCP clients act on the user's drawing from outside: confirmed by default
    const confirm = source === 'mcp-remote' ? settings.confirmRemoteChanges : settings.confirmChanges;
    const preview = confirm && def?.mutating === true && name !== 'undo';
    const before = preview ? target.modelXml() : null;
    let outcome = await executeAiTool(target, name, toolInput);
    if (before !== null && outcome.ok && outcome.edits.length > 0) {
      const diff = diffSnapshots(before, target.modelXml());
      const card = addEntry(el('div', 'rd-ai-confirm'));
      card.dataset.testid = 'ai-confirm-card';
      card.dataset.source = source;
      card.append(el('div', 'rd-ai-confirm-title', outcome.summary), el('div', 'rd-ai-confirm-diff', `Changes on the canvas: ${diffCountsText(diff.counts) || 'none visible'}`));
      // scenario tools change the Scenarios panel too; Discard undoes both (one undo step)
      if (name.includes('scenario')) card.append(el('div', 'rd-ai-confirm-diff', 'Scenarios: changed (Discard removes this change too)'));
      const keep = await decide(card, signal);
      if (!keep) {
        undoOwnEdits(target, outcome.edits);
        outcome = { ok: false, summary: `Discarded: ${outcome.summary}`, result: { error: 'The user discarded this change; it was undone. Ask what to do differently, or adjust and try again.' }, edits: [] };
      }
    }
    if (source === 'chat' && outcome.edits.length > 0) turnEdits.push({ target, edits: outcome.edits });
    line.dataset.status = outcome.ok ? 'ok' : 'error';
    line.textContent = `${prefix}${outcome.ok ? '✓' : '✗'} ${outcome.summary}`;
    if (!outcome.ok && typeof outcome.result.error === 'string' && !outcome.summary.includes(outcome.result.error)) {
      line.append(el('span', 'rd-ai-tool-detail', ` — ${outcome.result.error.slice(0, 300)}`));
    }
    const errors = outcome.result.errors as Array<{ line: number; col: number; message: string }> | undefined;
    if (errors?.length) line.append(el('span', 'rd-ai-tool-detail', ` — ${errors.slice(0, 3).map((e) => `${e.line}:${e.col} ${e.message}`).join('; ')}`));
    scroll();
    updateComposer();
    return outcome;
  };

  // ------------------------------------------------------------------ chat turn
  const send = async (): Promise<void> => {
    const text = input.value.trim();
    if (!text || chat.running) return;
    if (hostMode) {
      if (!hostAiChannel()) return;
    } else if (missingForChat(settings)) {
      openApiSettings();
      return;
    }
    input.value = '';
    turnEdits = [];
    addEntry(el('div', 'rd-ai-msg rd-ai-user', text));
    let current: { box: HTMLElement; text: string } | null = null;
    let thinking: { box: HTMLDetailsElement; body: HTMLElement } | null = null;
    const finishMessage = (): void => {
      if (current && current.text.trim()) current.box.replaceChildren(markdownFragment(current.text));
      else current?.box.remove();
      current = null;
      thinking = null;
    };
    const turn = chat.send(text, (call: ToolCall, signal) => runTool('chat', call.name, call.input, signal), {
      onMessageStart: () => finishMessage(),
      onText: (delta) => {
        if (!current) current = { box: addEntry(el('div', 'rd-ai-msg rd-ai-assistant')), text: '' };
        current.text += delta;
        current.box.textContent = current.text;
        scroll();
      },
      onThinking: (delta) => {
        if (!thinking) {
          const box = addEntry(el('details', 'rd-ai-thinking')) as HTMLDetailsElement;
          box.append(el('summary', undefined, 'Thinking'));
          thinking = { box, body: box.appendChild(el('div', 'rd-ai-thinking-body')) };
        }
        thinking.body.textContent += delta;
      },
      onToolStart: () => finishMessage(),
    });
    updateComposer();
    try {
      const result = await turn;
      finishMessage();
      if (result.message) addEntry(el('div', 'rd-ai-status', result.end === 'stopped' ? 'Stopped.' : result.message));
      else if (result.end === 'stopped') addEntry(el('div', 'rd-ai-status', 'Stopped.'));
    } catch (error) {
      finishMessage();
      const box = addEntry(el('div', 'rd-ai-status rd-ai-error', describeApiError(error)));
      box.setAttribute('role', 'alert');
    } finally {
      updateComposer();
      input.focus();
    }
  };

  const stop = (): void => {
    chat.stop();
    for (const d of [...pendingDecisions]) d(false);
  };

  const undoTurn = (): void => {
    const { undone, total } = undoTurnEdits(turnEdits);
    turnEdits = [];
    addEntry(el('div', 'rd-ai-status', undone === total ? `Undid the AI turn (${undone} step${undone === 1 ? '' : 's'}).` : `Undid ${undone} of ${total} steps; later edits were kept (use Edit > Undo for the rest).`));
    updateComposer();
  };

  const resetConversation = (): void => {
    chat.reset();
    turnEdits = [];
    log.replaceChildren(empty);
    updateComposer();
  };

  // ------------------------------------------------------------------ group 1: Connect via MCP to local app
  const mcp = group('Connect via MCP to local app', 'ai-connect', groups.mcp === true, (open) => {
    rememberGroup('mcp', open);
    if (open) loadSetup();
  });
  const connectIntro = el(
    'p',
    'rd-ai-note',
    'Let Claude Desktop or Claude Code draw in this tab: run the script below once on your computer. No API key is needed here; the pairing code inside the script is the only credential — keep it private. It works while this tab stays open, for up to 12 hours.'
  );

  // remote pairing controls (placed into the setup block in remote mode)
  const remoteStatus = el('div', 'rd-ai-conn-status');
  remoteStatus.dataset.testid = 'ai-pair-status';
  remoteStatus.setAttribute('aria-live', 'polite');
  remoteStatus.textContent = 'Not paired.';
  let setupBlock: { refresh(): void } | null = null;
  let remote: { pairing: RemotePairing; client: BridgeClient } | null = null;
  const statusText = (s: BridgeStatus, detail?: string, expiresAt?: number): string => {
    switch (s) {
      case 'connected':
        return `Connected${expiresAt ? ` — valid until ${new Date(expiresAt).toLocaleTimeString()}` : ''}. MCP tool calls run on the active tab.`;
      case 'connecting':
        return detail ? `Connecting… (${detail})` : 'Connecting…';
      case 'refused':
        return `Not connected: ${detail ?? 'refused'}`;
      default:
        return detail ? `Disconnected (${detail})` : 'Disconnected.';
    }
  };
  const bridgeRun = async (tool: string, toolInput: unknown) => {
    const out = await runTool('mcp', tool, toolInput);
    return { ok: out.ok, summary: out.summary, result: out.result, image: out.image };
  };
  // a remote call waits at most CALL_TIMEOUT_MS on the relay: an undecided change is discarded
  // shortly before, so the drawing never keeps a change the client was told failed
  const remoteBridgeRun = async (tool: string, toolInput: unknown) => {
    const out = await runTool('mcp-remote', tool, toolInput, AbortSignal.timeout(CALL_TIMEOUT_MS - 10_000));
    return { ok: out.ok, summary: out.summary, result: out.result, image: out.image };
  };
  const startRemote = (pairing: RemotePairing): void => {
    remote?.client.close();
    let everConnected = false;
    const client = new BridgeClient({
      url: remoteBridgeUrl(origin, pairing.token),
      auth: hashSecret(pairing.token.secret),
      ttlSeconds: Math.max(60, Math.round((pairing.expiresAt - Date.now()) / 1000)),
      run: remoteBridgeRun,
      onStatus: (s, detail, expiresAt) => {
        if (s === 'connected') everConnected = true;
        remoteStatus.dataset.status = s;
        remoteStatus.textContent =
          s === 'connecting' && !everConnected && detail
            ? `Waiting for the AI bridge (${detail.toLowerCase()}). It needs the Railway Drawer Worker: the production site has it, a plain static or dev server does not.`
            : statusText(s, detail, expiresAt);
      },
    });
    remote = { pairing, client };
    client.connect();
    setupBlock?.refresh();
  };
  const pairNew = btn('New code', '', 'ai-pair-new', () => {
    remote?.client.close();
    startRemote(createRemotePairing());
  }, 'Replace the pairing code (the old one stops working; run the new script)');
  const pairStop = btn('Disconnect', '', 'ai-pair-disconnect', () => {
    remote?.client.close();
    remote = null;
    clearRemotePairing();
    remoteStatus.textContent = 'Not paired.';
    remoteStatus.dataset.status = 'closed';
    setupBlock?.refresh();
  }, 'Stop the pairing (the code stops working)');
  const remoteButtons = el('div', 'rd-ai-row');
  remoteButtons.append(pairNew, pairStop);
  const remoteControls = el('div', 'rd-ai-remote');
  remoteControls.append(remoteStatus, remoteButtons);

  // local MCP server (tools/mcp-local; the default port and the token are in the script)
  const local = readLocalBridge();
  let localClient: BridgeClient | null = null;
  const localStatus = el('div', 'rd-ai-conn-status');
  localStatus.dataset.testid = 'ai-local-status';
  localStatus.setAttribute('aria-live', 'polite');
  localStatus.textContent = 'Not connected.';
  const localConnect = btn('Connect local server', 'rd-btn-solid rd-btn-primary', 'ai-local-connect', () => {
    localClient?.close();
    let localEver = false;
    localClient = new BridgeClient({
      url: localBridgeUrl(local.port),
      auth: hashSecret(local.token.secret),
      run: bridgeRun,
      onStatus: (s, detail, expiresAt) => {
        if (s === 'connected') localEver = true;
        localStatus.dataset.status = s;
        localStatus.textContent =
          s === 'connecting' && !localEver && detail
            ? `Waiting for the local MCP server on port ${local.port} (${detail.toLowerCase()}). Is it running (started by your MCP client)?`
            : statusText(s, detail, expiresAt);
      },
    });
    localClient.connect();
  });
  const localDisconnect = btn('Disconnect', '', 'ai-local-disconnect', () => {
    localClient?.close();
    localClient = null;
  });
  const localButtons = el('div', 'rd-ai-row');
  localButtons.append(localConnect, localDisconnect);
  const localControls = el('div', 'rd-ai-local');
  localControls.append(localButtons, localStatus);

  const setupBody = el('div', 'rd-ai-setup');
  setupBody.dataset.testid = 'ai-setup';
  let setupLoading = false;
  function loadSetup(): void {
    if (setupBlock || setupLoading) return;
    setupLoading = true;
    setupBody.textContent = 'Loading…';
    import('./setup-script/setup-ui').then(
      (m) => {
        setupBlock = m.mountSetupScript(setupBody, {
          origin,
          remote: () => remote?.pairing ?? null,
          local: () => local,
          createPairing: () => startRemote(createRemotePairing()),
          remoteControls,
          localControls,
          notify: options.notify,
        });
      },
      () => {
        setupLoading = false;
        setupBody.textContent = 'Could not load the setup script generator (offline?). Close and open this group to retry.';
      }
    );
  }
  const confirmRemoteLabel = el('label', 'rd-ai-check');
  const confirmRemoteBox = el('input');
  confirmRemoteBox.type = 'checkbox';
  confirmRemoteBox.dataset.testid = 'ai-confirm-remote';
  confirmRemoteBox.checked = settings.confirmRemoteChanges;
  confirmRemoteBox.addEventListener('change', () => saveSettings({ ...settings, confirmRemoteChanges: confirmRemoteBox.checked }));
  confirmRemoteLabel.append(confirmRemoteBox, document.createTextNode(' Confirm changes from remote MCP clients (Keep / Discard)'));
  mcp.body.append(connectIntro, setupBody, confirmRemoteLabel);
  const stored = hostMode ? null : readRemotePairing();
  if (stored) startRemote(stored);

  // ------------------------------------------------------------------ group 2: Connect AI API
  let apiBlock: ApiSettingsBlock | null = null;
  let apiLoading: Promise<void> | null = null;
  const api = group('Connect AI API', 'ai-api', groups.api ?? missingForChat(settings) !== '', (open) => {
    rememberGroup('api', open);
    if (open) void loadApi();
  });
  const apiIntro = el('p', 'rd-ai-note', 'Chat here with your own API key: Anthropic, OpenAI, Google Gemini, Mistral, Azure OpenAI, OpenRouter, Groq, DeepSeek, xAI or any OpenAI-compatible server (Ollama, LM Studio, vLLM).');
  const apiBody = el('div');
  api.body.append(apiIntro, apiBody);
  function loadApi(): Promise<void> {
    if (apiBlock) return Promise.resolve();
    apiLoading ??= import('./chat/api-ui').then(
      (m) => {
        apiBlock = m.mountApiSettings(apiBody, { get: () => settings, set: saveSettings, fetchImpl: options.fetchImpl, loadAdapter: options.loadAdapter });
      },
      () => {
        apiLoading = null;
        apiBody.textContent = 'Could not load the API settings (offline?). Close and open this group to retry.';
      }
    );
    apiBody.textContent ||= 'Loading…';
    return apiLoading;
  }
  const openApiSettings = (): void => {
    api.box.open = true;
    void loadApi().then(() => apiBlock?.focusMissing());
  };

  // ------------------------------------------------------------------ host mode: whose AI answers
  const hostBox = el('div', 'rd-ai-section rd-ai-host');
  hostBox.dataset.testid = 'ai-host';
  const hostNote = el('p', 'rd-ai-note');
  hostNote.dataset.testid = 'ai-host-note';
  const confirmHostLabel = el('label', 'rd-ai-check');
  const confirmHostBox = el('input');
  confirmHostBox.type = 'checkbox';
  confirmHostBox.dataset.testid = 'ai-confirm-changes';
  confirmHostBox.checked = settings.confirmChanges;
  confirmHostBox.addEventListener('change', () => saveSettings({ ...settings, confirmChanges: confirmHostBox.checked }));
  confirmHostLabel.append(confirmHostBox, document.createTextNode(' Confirm each change (Keep / Discard)'));
  hostBox.append(hostNote, confirmHostLabel);
  const renderHost = (): void => {
    const channel = hostAiChannel();
    const model = channel ? [channel.config.provider, channel.config.model].filter(Boolean).join(' ') : '';
    hostNote.textContent = channel
      ? `AI through ${channel.config.label}${model ? `: ${model}` : ''}; your administrator's key; requests are recorded.`
      : 'AI is turned off by the host page.';
    updateComposer();
  };
  const stopHostWatch = hostMode ? onHostAiChannel(renderHost) : (): void => undefined;

  if (hostMode) root.append(log, composer, hostBox);
  else root.append(log, composer, mcp.box, api.box);
  container.append(root);
  if (hostMode) renderHost();
  else {
    if (mcp.box.open) loadSetup();
    if (api.box.open) void loadApi();
  }
  updateComposer();

  return {
    // the message box, never the API key field (the key hint says what is missing)
    focus: () => input.focus(),
    destroy: () => {
      stop();
      stopHostWatch();
      remote?.client.close();
      localClient?.close();
      root.remove();
    },
  };
}
