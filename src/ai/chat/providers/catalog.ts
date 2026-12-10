/**
 * @file catalog.ts
 * @brief The AI API providers of the in-app chat (metadata only, no network code: small enough
 *        for the AI panel chunk). Each provider belongs to an API family; the family's adapter
 *        (anthropic.ts / openai.ts / gemini.ts, lazy chunks) speaks the wire format. Model lists
 *        are suggestions: the model field is free text.
 */

export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'azure' | 'openrouter' | 'groq' | 'deepseek' | 'xai' | 'custom' | 'host';

/**
 * Wire format: Anthropic Messages, OpenAI Chat Completions (function calling) or Gemini generateContent; `host`:
 * the host page asks its provider for us (embed mode, host.ts).
 */
export type ProviderFamily = 'anthropic' | 'openai' | 'gemini' | 'host';

export interface ModelOption {
  id: string;
  label: string;
  /** Anthropic: server-side refusal fallback (`fallbacks: "default"`) is available. */
  fallback?: boolean;
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  family: ProviderFamily;
  /** Default API base URL ('' = the user must enter it: Azure endpoint). */
  baseUrl: string;
  /** The base URL / endpoint field is shown (custom server, Azure, or an override). */
  baseUrlField: 'none' | 'optional' | 'required';
  /** Azure: deployment + api-version fields. */
  azure?: boolean;
  /** An API key is required (local OpenAI-compatible servers usually need none). */
  keyRequired: boolean;
  keyPlaceholder: string;
  /** Suggested models, the default first. */
  models: readonly ModelOption[];
  /** Tool results may carry images (png exports) for this provider. */
  images: boolean;
  /** Where the key comes from / browser (CORS) notes, shown under the key field. */
  note: string;
}

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    family: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'sk-ant-…',
    models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (recommended)', fallback: true },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (faster, cheaper)', fallback: true },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest, cheapest)', fallback: false },
      { id: 'claude-fable-5-1', label: 'Claude Fable 5.1 (most capable, most expensive)', fallback: true },
    ],
    images: true,
    note: 'Key from console.anthropic.com. Browser calls are allowed (header anthropic-dangerous-direct-browser-access).',
  },
  {
    id: 'openai',
    label: 'OpenAI (GPT)',
    family: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'sk-…',
    models: [
      { id: 'gpt-5', label: 'GPT-5' },
      { id: 'gpt-5-mini', label: 'GPT-5 mini (cheaper)' },
      { id: 'gpt-4.1', label: 'GPT-4.1' },
    ],
    images: true,
    note: 'Key from platform.openai.com. The API allows browser calls (CORS).',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    family: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'AIza…',
    models: [
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (faster, cheaper)' },
    ],
    images: true,
    note: 'Key from aistudio.google.com. The API allows browser calls (CORS).',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    family: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'Mistral API key',
    models: [
      { id: 'mistral-large-latest', label: 'Mistral Large' },
      { id: 'mistral-medium-latest', label: 'Mistral Medium' },
      { id: 'mistral-small-latest', label: 'Mistral Small (cheaper)' },
    ],
    images: false,
    note: 'Key from console.mistral.ai (OpenAI-compatible endpoint).',
  },
  {
    id: 'azure',
    label: 'Azure OpenAI',
    family: 'openai',
    baseUrl: '',
    baseUrlField: 'required',
    azure: true,
    keyRequired: true,
    keyPlaceholder: 'Azure OpenAI key',
    models: [
      { id: 'gpt-5', label: 'GPT-5' },
      { id: 'gpt-4.1', label: 'GPT-4.1' },
    ],
    images: true,
    note: 'Endpoint, key and deployment from the Azure portal. Browser calls need CORS allowed for this site on the resource (or a gateway).',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    family: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'sk-or-…',
    models: [
      { id: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5 (via OpenRouter)' },
      { id: 'openai/gpt-5', label: 'GPT-5 (via OpenRouter)' },
      { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro (via OpenRouter)' },
    ],
    images: true,
    note: 'Key from openrouter.ai. The API allows browser calls (CORS).',
  },
  {
    id: 'groq',
    label: 'Groq',
    family: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'gsk_…',
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B' },
    ],
    images: false,
    note: 'Key from console.groq.com (OpenAI-compatible endpoint).',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    family: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'sk-…',
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
    ],
    images: false,
    note: 'Key from platform.deepseek.com (OpenAI-compatible endpoint).',
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    family: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    baseUrlField: 'none',
    keyRequired: true,
    keyPlaceholder: 'xai-…',
    models: [
      { id: 'grok-4', label: 'Grok 4' },
      { id: 'grok-3-mini', label: 'Grok 3 mini (cheaper)' },
    ],
    images: true,
    note: 'Key from console.x.ai (OpenAI-compatible endpoint).',
  },
  {
    id: 'custom',
    label: 'OpenAI-compatible (custom base URL)',
    family: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    baseUrlField: 'required',
    keyRequired: false,
    keyPlaceholder: 'optional',
    models: [
      { id: 'llama3.1', label: 'llama3.1 (Ollama)' },
      { id: 'qwen2.5', label: 'qwen2.5 (Ollama)' },
    ],
    images: false,
    note: 'Ollama (http://localhost:11434/v1), LM Studio (http://localhost:1234/v1), vLLM or any OpenAI-compatible server. The server must allow this site\'s origin (CORS), e.g. OLLAMA_ORIGINS for Ollama, "Enable CORS" in LM Studio. Plain http works only for localhost / 127.0.0.1; other hosts need https. The model must support tool (function) calling.',
  },
];

export const DEFAULT_PROVIDER: ProviderId = 'anthropic';

/**
 * AI through the host page (embed mode): not one of PROVIDERS (never offered in Connect AI API, never read from
 * stored settings); the host decides provider, model and key.
 */
export const HOST_PROVIDER: ProviderInfo = {
  id: 'host',
  label: 'ALM OS',
  family: 'host',
  baseUrl: '',
  baseUrlField: 'none',
  keyRequired: false,
  keyPlaceholder: '',
  models: [],
  images: true,
  note: 'The host page asks its AI provider with its administrator\'s key.',
};

export function providerInfo(id: ProviderId): ProviderInfo {
  if (id === 'host') return HOST_PROVIDER;
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}

export function isProviderId(id: unknown): id is ProviderId {
  return typeof id === 'string' && PROVIDERS.some((p) => p.id === id);
}

/**
 * A usable API base URL: https, or plain http to localhost / 127.0.0.1 only (the CSP allows no other
 * http, and a key must never travel in clear text). No credentials, query or fragment.
 */
export function isValidBaseUrl(value: string): boolean {
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    return false;
  }
  if (u.username || u.password || u.search || u.hash) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
}

/** `https://host/x/` -> `https://host/x` */
export function trimBase(url: string): string {
  return url.trim().replace(/\/+$/, '');
}
