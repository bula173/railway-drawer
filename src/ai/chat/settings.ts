import { STORAGE_KEYS } from '../../core/storage-keys';
import { getStorage } from '../../core/safe-storage';
import { DEFAULT_PROVIDER, PROVIDERS, isProviderId, providerInfo } from './providers/catalog';
import type { ModelOption, ProviderId, ProviderInfo } from './providers/catalog';
/**
 * @file settings.ts
 * @brief AI chat settings in THIS browser only (localStorage `rd.ai.settings`): the chosen provider,
 *        per provider the user's own API key, model and base URL (Azure: deployment, api-version),
 *        effort / max output tokens and the confirm-changes toggles. Keys never go to any Railway
 *        Drawer server, the cache, files or share links; each is sent only to its provider's API
 *        with the user's requests. Never logged.
 *
 * Older settings (`{ apiKey, model, effort, … }`, Anthropic only) are read as the Anthropic entry.
 */

export const AI_SETTINGS_KEY = STORAGE_KEYS.aiSettings;

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Anthropic models offered (the default first). Any other model id can be typed in. */
export const AI_MODELS: readonly ModelOption[] = providerInfo('anthropic').models;

export const DEFAULT_MODEL = AI_MODELS[0].id;
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface ProviderConfig {
  apiKey: string;
  /** '' = the provider's default model. */
  model: string;
  /** '' = the provider's default base URL (Azure: the resource endpoint). */
  baseUrl: string;
  /** Azure OpenAI deployment name. */
  deployment: string;
  /** Azure OpenAI api-version ('' = AZURE_API_VERSION). */
  apiVersion: string;
}

export const AZURE_API_VERSION = '2024-10-21';

export interface AiSettings {
  provider: ProviderId;
  providers: Record<ProviderId, ProviderConfig>;
  /** Anthropic: output effort. */
  effort: Effort;
  /** Max output tokens (null = default: 64000 for Anthropic, the provider's own default otherwise). */
  maxTokens: number | null;
  /** Show each drawing change and wait for Keep / Discard (in-app chat and the local MCP bridge). */
  confirmChanges: boolean;
  /** The same for calls from REMOTE MCP clients (pairing code via the Worker); on by default. */
  confirmRemoteChanges: boolean;
}

export const EMPTY_PROVIDER_CONFIG: ProviderConfig = { apiKey: '', model: '', baseUrl: '', deployment: '', apiVersion: '' };

function emptyProviders(): Record<ProviderId, ProviderConfig> {
  return Object.fromEntries(PROVIDERS.map((p) => [p.id, { ...EMPTY_PROVIDER_CONFIG }])) as Record<ProviderId, ProviderConfig>;
}

export const DEFAULT_SETTINGS: AiSettings = Object.freeze({
  provider: DEFAULT_PROVIDER,
  providers: emptyProviders(),
  effort: 'high',
  maxTokens: null,
  confirmChanges: false,
  confirmRemoteChanges: true,
}) as AiSettings;

/** Fresh default settings (own provider records). */
export function defaultSettings(): AiSettings {
  return { ...DEFAULT_SETTINGS, providers: emptyProviders() };
}

function storage(): Storage | null {
  try {
    return getStorage('local');
  } catch {
    return null;
  }
}

/** A plausible model id (letters, digits, dots, dashes, slashes for routers like OpenRouter). */
export function isModelId(id: string): boolean {
  return /^[a-z0-9][a-z0-9.\-_:@/]{1,120}$/i.test(id);
}

const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function readProvider(v: unknown): ProviderConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof ProviderConfig, unknown>>;
  const model = str(o.model, 200);
  return {
    apiKey: str(o.apiKey, 4000),
    model: isModelId(model) ? model : '',
    baseUrl: str(o.baseUrl, 500),
    deployment: str(o.deployment, 200),
    apiVersion: str(o.apiVersion, 50),
  };
}

export function readSettings(): AiSettings {
  try {
    const raw = storage()?.getItem(AI_SETTINGS_KEY);
    if (!raw) return defaultSettings();
    const v = JSON.parse(raw) as Record<string, unknown>;
    const providers = emptyProviders();
    const stored = (v.providers && typeof v.providers === 'object' ? v.providers : {}) as Record<string, unknown>;
    for (const p of PROVIDERS) providers[p.id] = readProvider(stored[p.id]);
    // legacy (Anthropic only): top-level apiKey / model
    if (!stored.anthropic && (typeof v.apiKey === 'string' || typeof v.model === 'string')) {
      providers.anthropic = readProvider({ apiKey: v.apiKey, model: v.model });
    }
    const maxTokens = typeof v.maxTokens === 'number' && Number.isInteger(v.maxTokens) && v.maxTokens >= 256 && v.maxTokens <= 1_000_000 ? v.maxTokens : null;
    return {
      provider: isProviderId(v.provider) ? v.provider : DEFAULT_PROVIDER,
      providers,
      effort: EFFORTS.includes(v.effort as Effort) ? (v.effort as Effort) : DEFAULT_SETTINGS.effort,
      maxTokens,
      confirmChanges: v.confirmChanges === true,
      confirmRemoteChanges: v.confirmRemoteChanges !== false,
    };
  } catch {
    return defaultSettings();
  }
}

/** Saves the settings; false when the browser refuses (private mode, quota). */
export function writeSettings(settings: AiSettings): boolean {
  try {
    storage()?.setItem(AI_SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/** The settings with `patch` applied to one provider's entry. */
export function withProvider(settings: AiSettings, id: ProviderId, patch: Partial<ProviderConfig>): AiSettings {
  return { ...settings, providers: { ...settings.providers, [id]: { ...settings.providers[id], ...patch } } };
}

export interface ActiveProvider {
  info: ProviderInfo;
  config: ProviderConfig;
  /** The model to request (the configured one or the provider's default). */
  model: string;
  /** The base URL to call (configured or default, no trailing slash). */
  baseUrl: string;
}

export function activeProvider(settings: AiSettings): ActiveProvider {
  const info = providerInfo(settings.provider);
  const config = settings.providers[info.id] ?? EMPTY_PROVIDER_CONFIG;
  return {
    info,
    config,
    model: config.model || info.models[0]?.id || '',
    baseUrl: (config.baseUrl || info.baseUrl).trim().replace(/\/+$/, ''),
  };
}

/** What is still missing before the chat can send ('' = ready). */
export function missingForChat(settings: AiSettings): string {
  const { info, config, baseUrl, model } = activeProvider(settings);
  // the host page decides the model and holds the key
  if (info.family === 'host') return '';
  if (info.keyRequired && !config.apiKey) return 'API key';
  if (info.baseUrlField === 'required' && !baseUrl) return info.azure ? 'endpoint' : 'base URL';
  if (info.azure && !config.deployment) return 'deployment';
  if (!model) return 'model';
  return '';
}

/** `sk-ant-…abcd` style mask for display (never the whole key). */
export function maskKey(key: string): string {
  const k = key.trim();
  if (!k) return '';
  if (k.length <= 12) return '•'.repeat(k.length);
  return `${k.slice(0, 7)}…${k.slice(-4)}`;
}

export function modelOption(id: string): ModelOption | undefined {
  return AI_MODELS.find((m) => m.id === id);
}
