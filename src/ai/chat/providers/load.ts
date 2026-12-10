/**
 * @file load.ts
 * @brief Loads the adapter of an API family on demand (each is its own chunk; the Anthropic SDK is
 *        fetched only when Anthropic is used).
 */
import type { ProviderFamily } from './catalog';
import type { ProviderAdapter } from './types';

export type AdapterLoader = (family: ProviderFamily) => Promise<ProviderAdapter>;

export const loadAdapter: AdapterLoader = (family) => {
  switch (family) {
    case 'anthropic':
      return import('./anthropic').then((m) => m.anthropicAdapter);
    case 'gemini':
      return import('./gemini').then((m) => m.geminiAdapter);
    case 'host':
      return import('./host').then((m) => m.hostAdapter);
    default:
      return import('./openai').then((m) => m.openAiAdapter);
  }
};
