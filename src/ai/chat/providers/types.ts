/**
 * @file types.ts
 * @brief The provider-neutral chat model of the agent loop (chat-loop.ts) and the adapter contract.
 *        The conversation is kept in this neutral form; each adapter translates it to its API on
 *        every request. `native` keeps an assistant message exactly as its API returned it (Anthropic
 *        thinking blocks with signatures, Gemini thought signatures) so the same family gets it back
 *        unchanged; another family rebuilds it from text + tool calls.
 */
import type { ProviderConfig } from '../settings';
import type { ProviderFamily, ProviderInfo } from './catalog';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolImage {
  mediaType: string;
  data: string;
}

export interface ToolResultEntry {
  call: ToolCall;
  ok: boolean;
  /** JSON text of the result (or an error message). */
  content: string;
  image?: ToolImage;
}

export type ChatMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls: ToolCall[]; native?: { family: ProviderFamily; value: unknown } }
  | { role: 'tool'; results: ToolResultEntry[] };

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
}

export interface StepRequest {
  info: ProviderInfo;
  config: ProviderConfig;
  model: string;
  baseUrl: string;
  system: string;
  tools: readonly ToolSpec[];
  messages: readonly ChatMessage[];
  effort: string;
  maxTokens: number | null;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  onText?(delta: string): void;
  onThinking?(delta: string): void;
}

/** Why the model stopped: end of turn, tools requested, output limit, declined, or paused (continue). */
export type StepStop = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'pause';

export interface StepResult {
  text: string;
  toolCalls: ToolCall[];
  stop: StepStop;
  native?: { family: ProviderFamily; value: unknown };
  usage?: Usage;
}

export interface KeyTestRequest {
  info: ProviderInfo;
  config: ProviderConfig;
  model: string;
  baseUrl: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface ProviderAdapter {
  family: ProviderFamily;
  /** One model request (streamed when the API streams). Throws ProviderError. */
  step(req: StepRequest): Promise<StepResult>;
  /** A cheap authenticated request (model list); resolves with a short success text. Throws ProviderError. */
  testKey(req: KeyTestRequest): Promise<string>;
}

export type ProviderErrorKind = 'auth' | 'forbidden' | 'not_found' | 'rate_limit' | 'bad_request' | 'network' | 'server' | 'aborted' | 'malformed';

/** An API / network failure in provider-neutral terms. The message never contains the key. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly provider: string,
    readonly status?: number,
    /** Host that was called (network errors). */
    readonly host?: string
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** An error of AI through the host page: its message is already written for the user (host.ts). */
export class HostProviderError extends ProviderError {
  constructor(kind: ProviderErrorKind, message: string, provider: string) {
    super(kind, message, provider);
    this.name = 'HostProviderError';
  }
}
