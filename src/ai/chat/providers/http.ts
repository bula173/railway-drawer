/**
 * @file http.ts
 * @brief fetch helpers shared by the fetch-based adapters (OpenAI-compatible, Gemini): error mapping
 *        (HTTP status -> ProviderError kind, network / CORS failures), and a server-sent-events reader.
 */
import { ProviderError } from './types';
import type { ProviderErrorKind } from './types';

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A secret never ends up in a message (some APIs echo a key prefix in their errors). */
function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('[key]');
  return out;
}

export function kindForStatus(status: number): ProviderErrorKind {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limit';
  if (status === 400 || status === 422) return 'bad_request';
  return 'server';
}

/** The error message of a JSON error body (`{ error: { message } }`, `{ error: "…" }`, `{ message }`) or the text. */
export function errorText(body: string): string {
  try {
    const v = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof v.error === 'string') return v.error;
    if (v.error && typeof v.error.message === 'string') return v.error.message;
    if (typeof v.message === 'string') return v.message;
  } catch {
    /* not JSON */
  }
  return body.replace(/\s+/g, ' ').trim();
}

export async function httpError(provider: string, response: Response, secrets: readonly string[]): Promise<ProviderError> {
  let body = '';
  try {
    body = await response.text();
  } catch {
    /* no body */
  }
  const message = scrub(errorText(body), secrets).slice(0, 400) || response.statusText || 'error';
  let kind = kindForStatus(response.status);
  // Gemini answers an invalid key with 400 INVALID_ARGUMENT "API key not valid"
  if (kind === 'bad_request' && /api[ _-]?key/i.test(message) && /invalid|not valid/i.test(message)) kind = 'auth';
  return new ProviderError(kind, message, provider, response.status);
}

/** fetch with neutral failures: abort -> 'aborted', a rejected fetch (CORS, offline, CSP) -> 'network'. */
export async function fetchOrThrow(provider: string, url: string, init: RequestInit, fetchImpl?: typeof fetch): Promise<Response> {
  const f = fetchImpl ?? globalThis.fetch.bind(globalThis);
  try {
    return await f(url, init);
  } catch (e) {
    if (init.signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw new ProviderError('aborted', 'Stopped', provider);
    throw new ProviderError('network', e instanceof Error ? e.message : String(e), provider, undefined, hostOf(url));
  }
}

/** Yields the `data:` payloads of a server-sent-events body (one per event). */
export async function* sseData(response: Response, provider: string, signal?: AbortSignal): AsyncGenerator<string> {
  if (!response.body) {
    const text = await response.text();
    yield* parseEvents(text);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e) {
        if (signal?.aborted) throw new ProviderError('aborted', 'Stopped', provider);
        throw new ProviderError('network', e instanceof Error ? e.message : String(e), provider);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n?/g, '\n');
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        yield* parseEvents(event);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield* parseEvents(buffer);
  } finally {
    reader.releaseLock();
  }
}

function* parseEvents(text: string): Generator<string> {
  for (const event of text.replace(/\r\n?/g, '\n').split('\n\n')) {
    const data = event
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (data) yield data;
  }
}

/** Parses tool-call arguments; null when the JSON is broken. */
export function parseArgs(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The tool result JSON back as a value (falls back to the text). */
export function resultValue(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return content;
  }
}
