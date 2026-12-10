/**
 * @file host-ai.ts
 * @brief AI through the host page (embed mode): the host (ALM OS) holds the provider key and answers model
 *        requests the editor posts to it; the sandboxed editor itself makes no request (docs/architecture/embed.md).
 * @details
 * The wire shapes are the embed protocol's `ai-request` / `ai-response` (src/ui/embed/embed-protocol.ts);
 * `HostAiRequests` keeps the requests in flight (ids, cancel, timeout) and `setHostAiChannel` publishes the
 * channel the `host` provider adapter (chat/providers/host.ts) and the AI panel use. Tiny and network-free:
 * part of the embed chunk, not of the AI chunk.
 */

export type HostAiStop = 'end' | 'tool_use' | 'max_tokens' | 'refusal';

export interface HostAiToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface HostAiImage {
  media_type: string;
  /** base64 */
  data: string;
}

export interface HostAiToolResult {
  call_id: string;
  ok: boolean;
  content: string;
  image?: HostAiImage;
}

export type HostAiMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; tool_calls: HostAiToolCall[] }
  | { role: 'tool'; results: HostAiToolResult[] };

export interface HostAiToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** One model request (ALM OS: `DiagramAiTurn` without `project`). */
export interface HostAiRequest {
  system: string;
  tools: HostAiToolSpec[];
  messages: HostAiMessage[];
  max_tokens?: number;
}

/** The model's answer to one request. */
export interface HostAiResult {
  text: string;
  tool_calls: HostAiToolCall[];
  stop: HostAiStop;
  usage: { input_tokens?: number; output_tokens?: number };
  model: string;
}

export type HostAiErrorKind = 'forbidden' | 'rate_limit' | 'bad_request' | 'not_configured' | 'server' | 'network';

export interface HostAiError {
  kind: HostAiErrorKind;
  message: string;
  /** Seconds (rate_limit). */
  retryAfter?: number;
}

/** What the host offers (`ai-config` with `available: true`). */
export interface HostAiConfig {
  /** Provider kind as the host names it (shown only). */
  provider: string;
  /** Model the host uses (shown only; the host decides). */
  model: string;
  /** The host's cap on output tokens (null = none given). */
  maxTokens: number | null;
  /** The host's name for the user ("ALM OS"). */
  label: string;
}

/** A request that failed at the host (or got no answer). */
export class HostAiFailure extends Error {
  constructor(readonly error: HostAiError) {
    super(error.message);
    this.name = 'HostAiFailure';
  }
}

/** A request stopped by the user (the host was told with `ai-cancel`). */
export class HostAiCancelled extends Error {
  constructor() {
    super('Stopped.');
    this.name = 'HostAiCancelled';
  }
}

export interface HostAiChannel {
  readonly config: HostAiConfig;
  /** Posts the request and resolves with the host's answer; rejects with HostAiFailure or HostAiCancelled. */
  request(request: HostAiRequest, signal: AbortSignal): Promise<HostAiResult>;
}

/** How long the editor waits for an answer (the host may take up to ~300 s). */
export const HOST_AI_TIMEOUT_MS = 330_000;

/** Messages the editor posts for a request. */
export type HostAiOutgoing = { event: 'ai-request'; id: string; request: HostAiRequest } | { event: 'ai-cancel'; id: string };

/** The host's answer to one request. */
export type HostAiResponse = { id: string; ok: true; result: HostAiResult } | { id: string; ok: false; error: HostAiError };

interface Pending {
  resolve(result: HostAiResult): void;
  reject(error: Error): void;
  done(): void;
}

let requestCounter = 0;

/** The requests in flight to one host: ids, answers, cancel, timeout. */
export class HostAiRequests {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly post: (message: HostAiOutgoing) => void,
    private readonly timeoutMs = HOST_AI_TIMEOUT_MS
  ) {}

  /** A channel that sends its requests through this queue. */
  channel(config: HostAiConfig): HostAiChannel {
    return { config, request: (request, signal) => this.request(request, signal, config.label) };
  }

  get size(): number {
    return this.pending.size;
  }

  request(request: HostAiRequest, signal: AbortSignal, label = 'the host'): Promise<HostAiResult> {
    if (signal.aborted) return Promise.reject(new HostAiCancelled());
    const id = `ai-${++requestCounter}`;
    return new Promise<HostAiResult>((resolve, reject) => {
      const onAbort = (): void => {
        entry.done();
        this.post({ event: 'ai-cancel', id });
        reject(new HostAiCancelled());
      };
      const timer = setTimeout(() => {
        entry.done();
        this.post({ event: 'ai-cancel', id });
        reject(new HostAiFailure({ kind: 'network', message: `${label} did not answer within ${Math.round(this.timeoutMs / 1000)} s.` }));
      }, this.timeoutMs);
      const entry: Pending = {
        resolve,
        reject,
        done: () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          this.pending.delete(id);
        },
      };
      this.pending.set(id, entry);
      signal.addEventListener('abort', onAbort, { once: true });
      this.post({ event: 'ai-request', id, request });
    });
  }

  /** The host's answer: settles its request (unknown or late ids are ignored). */
  receive(response: HostAiResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    entry.done();
    if (response.ok) entry.resolve(response.result);
    else entry.reject(new HostAiFailure(response.error));
  }

  /** Ends every request (the session ends or the host turned AI off). */
  failAll(error: HostAiError): void {
    for (const entry of [...this.pending.values()]) {
      entry.done();
      entry.reject(new HostAiFailure(error));
    }
  }
}

let current: HostAiChannel | null = null;
const listeners = new Set<() => void>();

/** The channel of this page (null: no AI through a host). */
export function hostAiChannel(): HostAiChannel | null {
  return current;
}

export function setHostAiChannel(channel: HostAiChannel | null): void {
  current = channel;
  for (const listener of [...listeners]) listener();
}

/** Called whenever the channel changes; returns the unsubscribe function. */
export function onHostAiChannel(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
