/**
 * @file chat-loop.ts
 * @brief The in-app agent loop, provider-neutral: the user's message -> the chosen provider's API
 *        (the user's own key, straight from the browser; adapters in providers/*) -> tool calls
 *        executed on the active tab -> tool results -> ... until the model ends its turn. Manual
 *        loop because each tool call may wait for the user (confirm mode), the turn must be
 *        stoppable at any point and every edit is recorded for "Undo AI turn".
 *
 * History is append-only and neutral (providers/types.ts); an assistant message keeps its native
 * form for its own API family (Anthropic thinking blocks, Gemini thought signatures), so caching and
 * preserved thinking keep working. Tool inputs are validated against their schema before running
 * (tools.ts); a refusal or a tool input cut off at the output limit never runs.
 */
import { AI_TOOLS } from '../tool-defs';
import type { ToolOutcome } from '../tools';
import { loadAdapter } from './providers/load';
import type { AdapterLoader } from './providers/load';
import { HostProviderError, ProviderError } from './providers/types';
import type { ChatMessage, ToolCall, ToolResultEntry, ToolSpec, Usage } from './providers/types';
import type { AiSettings } from './settings';
import { activeProvider } from './settings';

export type { ToolCall } from './providers/types';

export const MAX_TOOL_ROUNDS = 30;

export interface ChatEvents {
  /** Streamed assistant text. */
  onText?(delta: string): void;
  /** Streamed (summarized) thinking. */
  onThinking?(delta: string): void;
  /** A new assistant message starts streaming. */
  onMessageStart?(): void;
  onToolStart?(call: ToolCall): void;
  onToolEnd?(call: ToolCall, outcome: ToolOutcome): void;
  /** Usage of each request (tokens; cache reads show caching works). */
  onUsage?(usage: Usage): void;
}

/** Runs one tool call (validation, confirm mode, edit recording are the runner's job). */
export type ToolRunner = (call: ToolCall, signal: AbortSignal) => Promise<ToolOutcome>;

export type TurnEnd = 'end_turn' | 'stopped' | 'refusal' | 'max_tokens' | 'tool_limit' | 'error';

export interface TurnResult {
  end: TurnEnd;
  /** Message for the user when the turn did not end normally. */
  message?: string;
}

export interface ChatSessionOptions {
  fetchImpl?: typeof fetch;
  /** Tests: adapters without dynamic import. */
  loadAdapter?: AdapterLoader;
  /** Tool rounds per turn (default MAX_TOOL_ROUNDS; a whole scenario from a description needs more). */
  maxToolRounds?: number;
}

/** The app's tool definitions as the neutral tool specs (stable order). */
export function apiTools(): ToolSpec[] {
  return AI_TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as Record<string, unknown> }));
}

function resultEntry(call: ToolCall, outcome: ToolOutcome): ToolResultEntry {
  return { call, ok: outcome.ok, content: JSON.stringify(outcome.result), ...(outcome.image ? { image: outcome.image } : {}) };
}

export class ChatSession {
  /** The conversation (append-only, provider-neutral). */
  readonly messages: ChatMessage[] = [];
  private controller: AbortController | null = null;
  private readonly tools = apiTools();

  constructor(
    private readonly system: string,
    private readonly settings: () => AiSettings,
    private readonly options: ChatSessionOptions = {}
  ) {}

  get running(): boolean {
    return this.controller !== null;
  }

  stop(): void {
    this.controller?.abort();
  }

  reset(): void {
    this.stop();
    this.messages.length = 0;
  }

  /** Sends `text` and runs the turn to its end. Rejects only on API/network errors (ProviderError). */
  async send(text: string, runTool: ToolRunner, events: ChatEvents = {}): Promise<TurnResult> {
    if (this.controller) throw new Error('A turn is already running');
    const controller = new AbortController();
    this.controller = controller;
    this.messages.push({ role: 'user', text });
    let retries = 0;
    const maxRounds = this.options.maxToolRounds ?? MAX_TOOL_ROUNDS;
    try {
      for (let round = 0; round < maxRounds; round++) {
        if (controller.signal.aborted) return { end: 'stopped' };
        const s = this.settings();
        const active = activeProvider(s);
        const adapter = await (this.options.loadAdapter ?? loadAdapter)(active.info.family);
        events.onMessageStart?.();
        let step;
        try {
          step = await adapter.step({
            ...active,
            system: this.system,
            tools: this.tools,
            messages: this.messages,
            effort: s.effort,
            maxTokens: s.maxTokens,
            signal: controller.signal,
            fetchImpl: this.options.fetchImpl,
            onText: (d) => events.onText?.(d),
            onThinking: (d) => events.onThinking?.(d),
          });
          retries = 0;
        } catch (error) {
          if (controller.signal.aborted || (error instanceof ProviderError && error.kind === 'aborted')) return { end: 'stopped' };
          // a tool call that is not even parseable JSON: re-issue the request
          if (error instanceof ProviderError && error.kind === 'malformed' && retries++ < 2) continue;
          throw error;
        }
        if (step.usage) events.onUsage?.(step.usage);
        if (step.stop === 'refusal') {
          // the declined turn is not kept; the conversation stays valid
          return { end: 'refusal', message: 'The model declined this request.' };
        }
        this.messages.push({ role: 'assistant', text: step.text, toolCalls: step.toolCalls, ...(step.native ? { native: step.native } : {}) });
        if (step.stop === 'pause') continue;
        if (step.toolCalls.length === 0) {
          return step.stop === 'max_tokens' ? { end: 'max_tokens', message: 'The answer was cut off (output limit).' } : { end: 'end_turn' };
        }
        const results: ToolResultEntry[] = [];
        if (step.stop === 'max_tokens') {
          for (const call of step.toolCalls) results.push({ call, ok: false, content: 'The tool input was cut off at the output limit; nothing was run. Send smaller pieces.' });
          this.messages.push({ role: 'tool', results });
          continue;
        }
        for (const call of step.toolCalls) {
          if (controller.signal.aborted) {
            results.push({ call, ok: false, content: 'Stopped by the user before this tool ran.' });
            continue;
          }
          events.onToolStart?.(call);
          const outcome = await runTool(call, controller.signal);
          events.onToolEnd?.(call, outcome);
          results.push(resultEntry(call, outcome));
        }
        // all results of one assistant message go back together
        this.messages.push({ role: 'tool', results });
        if (controller.signal.aborted) return { end: 'stopped' };
      }
      return { end: 'tool_limit', message: `Stopped after ${maxRounds} tool rounds.` };
    } finally {
      this.controller = null;
    }
  }
}

function isLocalHost(host: string | undefined): boolean {
  return !!host && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
}

/** A readable message for an API / network error (never includes the key). */
export function describeApiError(error: unknown): string {
  if (!(error instanceof ProviderError)) return error instanceof Error ? error.message : String(error);
  if (error instanceof HostProviderError) return error.message;
  const p = error.provider;
  switch (error.kind) {
    case 'auth':
      return `The ${p} API key was not accepted${error.status ? ` (${error.status})` : ''}. Check it in Connect AI API.`;
    case 'forbidden':
      return `The ${p} API key may not use this model (403).`;
    case 'not_found':
      return `Unknown model or endpoint at ${p} (404). Check the model (and the base URL / deployment) in Connect AI API.`;
    case 'rate_limit':
      return `Rate limited by ${p} (429). Try again in a moment.`;
    case 'bad_request':
      return `The request was rejected by ${p} (${error.status ?? 400}): ${error.message}`;
    case 'network':
      return isLocalHost(error.host)
        ? `Could not reach the local server ${error.host}. Is it running, and does it allow requests from this site (CORS: e.g. OLLAMA_ORIGINS for Ollama, "Enable CORS" in LM Studio)?`
        : `Could not reach ${error.host ?? p}: the provider may not allow calls from a browser (CORS), or a network, firewall or browser extension blocked the request.`;
    case 'aborted':
      return 'Stopped.';
    case 'malformed':
      return `${p} returned an unreadable answer: ${error.message}`;
    default:
      return `${p} API error${error.status ? ` ${error.status}` : ''}: ${error.message}`;
  }
}
