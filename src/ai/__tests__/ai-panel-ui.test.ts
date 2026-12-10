/**
 * AI panel layout: chat, then "Connect via MCP to local app" (setup script only) and "Connect AI API"
 * (provider / key / model / base URL / Test key / Advanced); groups remember their open state.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../core/storage-keys';
import { mountAiPanel } from '../ai-panel';
import type { AiPanel } from '../ai-panel';
import { mountApiSettings } from '../chat/api-ui';
import { ProviderError } from '../chat/providers/types';
import type { ProviderAdapter } from '../chat/providers/types';
import { AI_SETTINGS_KEY, defaultSettings, readSettings, writeSettings } from '../chat/settings';
import type { AiSettings } from '../chat/settings';
import type { TabManager } from '../../ui/tabs';
import { HostAiRequests, setHostAiChannel } from '../host-ai';

const tid = (root: ParentNode, id: string): HTMLElement => {
  const n = root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!n) throw new Error(`no ${id}`);
  return n;
};

let panel: AiPanel | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  panel?.destroy();
  panel = null;
  host?.remove();
  host = null;
  localStorage.clear();
  sessionStorage.clear();
  setHostAiChannel(null);
});

function mount(): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  panel = mountAiPanel(host, { tabManager: {} as TabManager, origin: 'https://example.test' });
  return host;
}

describe('AI panel in host mode (embed, AI through the host page)', () => {
  it('no key or MCP groups; the note names the host, its provider and model; Send follows the channel; nothing stored', () => {
    host = document.createElement('div');
    document.body.append(host);
    panel = mountAiPanel(host, { tabManager: {} as TabManager, hostMode: true });
    expect(host.querySelectorAll('details.rd-ai-group')).toHaveLength(0);
    expect(tid(host, 'ai-host-note').textContent).toBe('AI is turned off by the host page.');
    expect((tid(host, 'ai-send') as HTMLButtonElement).disabled).toBe(true);

    setHostAiChannel(new HostAiRequests(() => undefined).channel({ provider: 'anthropic', model: 'claude-opus-5-5', maxTokens: null, label: 'ALM OS' }));
    expect(tid(host, 'ai-host-note').textContent).toBe("AI through ALM OS: anthropic claude-opus-5-5; your administrator's key; requests are recorded.");
    expect((tid(host, 'ai-send') as HTMLButtonElement).disabled).toBe(false);
    expect(tid(host, 'ai-key-hint').hidden).toBe(true);

    const confirm = tid(host, 'ai-confirm-changes') as HTMLInputElement;
    confirm.checked = true;
    confirm.dispatchEvent(new Event('change'));
    expect(localStorage.getItem(AI_SETTINGS_KEY)).toBeNull();
  });
});

describe('AI panel groups', () => {
  it('two groups below the chat: MCP first, then API; no Settings / manual setup fields', async () => {
    const root = mount();
    const groups = Array.from(root.querySelectorAll<HTMLDetailsElement>('details.rd-ai-group'));
    expect(groups.map((g) => g.querySelector('summary')?.textContent)).toEqual(['Connect via MCP to local app', 'Connect AI API']);
    expect(root.querySelector('[data-testid="ai-settings"]')).toBeNull();
    for (const id of ['ai-pair-cmd', 'ai-pair-token', 'ai-pair-url', 'ai-local-config', 'ai-local-port']) expect(root.querySelector(`[data-testid="${id}"]`)).toBeNull();
    // no key: the API group starts open, Send is disabled, the hint is provider-neutral
    expect(tid(root, 'ai-api').hasAttribute('open')).toBe(true);
    expect((tid(root, 'ai-send') as HTMLButtonElement).disabled).toBe(true);
    expect(tid(root, 'ai-key-hint').textContent).toBe("Choose a provider and add your API key in Connect AI API to chat. MCP clients (Connect via MCP to local app) don't need a key.");
    await vi.waitFor(() => tid(root, 'ai-provider'));
  });

  it('remembers the open state of each group', async () => {
    const root = mount();
    const mcp = tid(root, 'ai-connect') as HTMLDetailsElement;
    mcp.open = true;
    mcp.dispatchEvent(new Event('toggle'));
    const api = tid(root, 'ai-api') as HTMLDetailsElement;
    api.open = false;
    api.dispatchEvent(new Event('toggle'));
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.aiPanelGroups) ?? '{}')).toEqual({ mcp: true, api: false });
    // the setup script block (lazy) carries the pairing controls
    await vi.waitFor(() => tid(root, 'ai-setup-os'));
    expect(root.querySelector('[data-testid="ai-setup-pair"]')).not.toBeNull();
    panel?.destroy();
    host?.remove();
    const again = mount();
    expect((tid(again, 'ai-connect') as HTMLDetailsElement).open).toBe(true);
    expect((tid(again, 'ai-api') as HTMLDetailsElement).open).toBe(false);
  });

  it('with a key saved, Send is enabled and the API group stays closed', () => {
    const s = defaultSettings();
    s.providers.anthropic.apiKey = 'sk-ant-test-000000000000';
    writeSettings(s);
    const root = mount();
    expect((tid(root, 'ai-send') as HTMLButtonElement).disabled).toBe(false);
    expect((tid(root, 'ai-api') as HTMLDetailsElement).open).toBe(false);
    expect(tid(root, 'ai-key-hint').hidden).toBe(true);
  });
});

describe('Connect AI API block', () => {
  function block(adapter?: Partial<ProviderAdapter>): { root: HTMLElement; get: () => AiSettings } {
    let settings = defaultSettings();
    host = document.createElement('div');
    document.body.append(host);
    mountApiSettings(host, {
      get: () => settings,
      set: (next) => {
        settings = next;
        writeSettings(next);
      },
      loadAdapter: async () => ({ family: 'openai', step: async () => ({ text: '', toolCalls: [], stop: 'end' }), testKey: async () => 'ok', ...adapter }),
    });
    return { root: host, get: () => settings };
  }

  const change = (node: HTMLElement, value: string): void => {
    (node as HTMLInputElement).value = value;
    node.dispatchEvent(new Event('change'));
  };

  it('offers all major providers; fields follow the provider', () => {
    const { root, get } = block();
    const select = tid(root, 'ai-provider') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['anthropic', 'openai', 'gemini', 'mistral', 'azure', 'openrouter', 'groq', 'deepseek', 'xai', 'custom']);
    expect(tid(root, 'ai-base-url').closest('.rd-ai-field')?.hasAttribute('hidden')).toBe(true);
    expect(tid(root, 'ai-effort').closest('.rd-ai-field')?.hasAttribute('hidden')).toBe(false);
    change(select, 'azure');
    expect(get().provider).toBe('azure');
    expect(tid(root, 'ai-base-url').closest('.rd-ai-field')?.hasAttribute('hidden')).toBe(false);
    expect(tid(root, 'ai-azure-deployment').closest('.rd-ai-field')?.hasAttribute('hidden')).toBe(false);
    expect(tid(root, 'ai-effort').closest('.rd-ai-field')?.hasAttribute('hidden')).toBe(true);
    change(select, 'custom');
    expect((tid(root, 'ai-base-url') as HTMLInputElement).value).toBe('http://localhost:11434/v1');
    change(tid(root, 'ai-base-url'), 'http://192.168.0.9:1234/v1');
    expect(tid(root, 'ai-base-url-error').hidden).toBe(false);
    change(tid(root, 'ai-base-url'), 'http://127.0.0.1:1234/v1/');
    expect(tid(root, 'ai-base-url-error').hidden).toBe(true);
    expect(get().providers.custom.baseUrl).toBe('http://127.0.0.1:1234/v1');
    change(tid(root, 'ai-model'), 'qwen2.5-coder');
    expect(readSettings().providers.custom.model).toBe('qwen2.5-coder');
  });

  it('keys are per provider, masked, removable; the note names the provider host', () => {
    const { root, get } = block();
    change(tid(root, 'ai-provider'), 'openai');
    (tid(root, 'ai-key') as HTMLInputElement).value = 'sk-openai-test-abcdef';
    tid(root, 'ai-key-save').click();
    expect(tid(root, 'ai-key-status').textContent).toBe('Key saved in this browser: sk-open…cdef');
    expect(get().providers.openai.apiKey).toBe('sk-openai-test-abcdef');
    expect(get().providers.anthropic.apiKey).toBe('');
    expect(tid(root, 'ai-key-note').textContent).toContain('sent only to api.openai.com');
    tid(root, 'ai-about-key').click();
    expect(tid(root, 'ai-about-key').getAttribute('aria-expanded')).toBe('true');
    tid(root, 'ai-key-remove').click();
    expect(tid(root, 'ai-key-status').textContent).toBe('No key saved.');
    expect(JSON.parse(localStorage.getItem(AI_SETTINGS_KEY) ?? '{}').providers.openai.apiKey).toBe('');
  });

  it('Test key reports success and readable errors', async () => {
    let fail = false;
    const { root } = block({
      testKey: async () => {
        if (fail) throw new ProviderError('auth', 'bad', 'OpenAI (GPT)', 401);
        return 'Connected to OpenAI (GPT).';
      },
    });
    change(tid(root, 'ai-provider'), 'openai');
    tid(root, 'ai-key-test').click();
    expect(tid(root, 'ai-key-test-result').textContent).toBe('Enter an API key first.');
    (tid(root, 'ai-key') as HTMLInputElement).value = 'sk-typed-but-unsaved-0000';
    tid(root, 'ai-key-test').click();
    await vi.waitFor(() => expect(tid(root, 'ai-key-test-result').dataset.status).toBe('ok'));
    fail = true;
    tid(root, 'ai-key-test').click();
    await vi.waitFor(() => expect(tid(root, 'ai-key-test-result').textContent).toContain('API key was not accepted (401)'));
  });

  it('Advanced: max output tokens (empty = default)', () => {
    const { root, get } = block();
    change(tid(root, 'ai-max-tokens'), '8192');
    expect(get().maxTokens).toBe(8192);
    change(tid(root, 'ai-max-tokens'), '12');
    expect(get().maxTokens).toBe(8192);
    change(tid(root, 'ai-max-tokens'), '');
    expect(get().maxTokens).toBeNull();
  });
});
