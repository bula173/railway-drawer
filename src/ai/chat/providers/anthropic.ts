/**
 * @file anthropic.ts
 * @brief Adapter for the Anthropic Messages API through the official SDK (lazy chunk): streaming,
 *        adaptive thinking (summarized), effort, prompt caching, eager tool input streaming and the
 *        server-side refusal fallback for models that have it. Assistant content is kept as
 *        returned (thinking blocks with signatures) and sent back unchanged.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlock, BetaContentBlockParam, BetaMessageParam, BetaTool, BetaToolResultBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { modelOption } from '../settings';
import type { Effort } from '../settings';
import { ProviderError } from './types';
import type { ChatMessage, KeyTestRequest, ProviderAdapter, StepRequest, StepResult, StepStop, ToolResultEntry, ToolSpec } from './types';

export const MAX_TOKENS = 64000;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

let cached: { key: string; fetchImpl?: typeof fetch; client: Anthropic } | null = null;

/** Anthropic client for the browser with the user's own key. */
export function createBrowserClient(apiKey: string, fetchImpl?: typeof fetch): Anthropic {
  return new Anthropic({
    apiKey,
    // The key belongs to the user and stays in their browser; requests go straight to
    // api.anthropic.com (the SDK sends `anthropic-dangerous-direct-browser-access: true`).
    dangerouslyAllowBrowser: true,
    maxRetries: 2,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}

function clientFor(key: string, fetchImpl?: typeof fetch): Anthropic {
  if (!cached || cached.key !== key || cached.fetchImpl !== fetchImpl) cached = { key, fetchImpl, client: createBrowserClient(key, fetchImpl) };
  return cached.client;
}

/** Tools as the Messages API wants them (stable order). */
export function anthropicTools(tools: readonly ToolSpec[]): BetaTool[] {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as BetaTool['input_schema'], eager_input_streaming: true }));
}

function toolResultContent(r: ToolResultEntry): BetaToolResultBlockParam['content'] {
  if (!r.image) return r.content;
  return [
    { type: 'image', source: { type: 'base64', media_type: r.image.mediaType as 'image/png', data: r.image.data } },
    { type: 'text', text: r.content },
  ];
}

export function anthropicMessages(messages: readonly ChatMessage[]): BetaMessageParam[] {
  return messages.map((m): BetaMessageParam => {
    if (m.role === 'user') return { role: 'user', content: m.text };
    if (m.role === 'assistant') {
      if (m.native?.family === 'anthropic') return { role: 'assistant', content: m.native.value as BetaContentBlockParam[] };
      const content: BetaContentBlockParam[] = [];
      if (m.text) content.push({ type: 'text', text: m.text });
      for (const c of m.toolCalls) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input ?? {} });
      return { role: 'assistant', content: content.length ? content : [{ type: 'text', text: '(no text)' }] };
    }
    return {
      role: 'user',
      content: m.results.map((r): BetaToolResultBlockParam => ({ type: 'tool_result', tool_use_id: r.call.id, ...(r.ok ? {} : { is_error: true }), content: toolResultContent(r) })),
    };
  });
}

export function anthropicParams(req: StepRequest): Parameters<Anthropic['beta']['messages']['stream']>[0] {
  const fallback = modelOption(req.model)?.fallback === true;
  return {
    model: req.model,
    max_tokens: req.maxTokens ?? MAX_TOKENS,
    system: [{ type: 'text', text: req.system }],
    tools: anthropicTools(req.tools),
    messages: anthropicMessages(req.messages),
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: req.effort as Effort },
    // caches tools + system + the conversation so far
    cache_control: { type: 'ephemeral' },
    ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
  };
}

/** SDK errors -> ProviderError (the SDK never puts the key in messages). */
export function toProviderError(error: unknown, signal?: AbortSignal): ProviderError {
  const p = 'Anthropic';
  if (error instanceof ProviderError) return error;
  if (signal?.aborted || error instanceof Anthropic.APIUserAbortError) return new ProviderError('aborted', 'Stopped', p);
  if (error instanceof Anthropic.APIConnectionError) return new ProviderError('network', error.message, p, undefined, 'api.anthropic.com');
  if (error instanceof Anthropic.APIError) {
    const s = error.status;
    const kind = s === 401 ? 'auth' : s === 403 ? 'forbidden' : s === 404 ? 'not_found' : s === 429 ? 'rate_limit' : s === 400 ? 'bad_request' : 'server';
    return new ProviderError(kind, error.message, p, s);
  }
  // not an API error: a tool input that is not even parseable JSON (eager streaming)
  return new ProviderError('malformed', error instanceof Error ? error.message : String(error), p);
}

export const anthropicAdapter: ProviderAdapter = {
  family: 'anthropic',

  async step(req: StepRequest): Promise<StepResult> {
    try {
      const stream = clientFor(req.config.apiKey, req.fetchImpl).beta.messages.stream(anthropicParams(req), { signal: req.signal });
      stream.on('text', (delta) => req.onText?.(delta));
      stream.on('thinking', (delta) => req.onThinking?.(delta));
      const message = await stream.finalMessage();
      const content = message.content as BetaContentBlock[];
      const text = content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      const toolCalls = content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : []));
      const r = message.stop_reason;
      const stop: StepStop = r === 'refusal' ? 'refusal' : r === 'pause_turn' ? 'pause' : r === 'max_tokens' ? 'max_tokens' : toolCalls.length ? 'tool_use' : 'end';
      return {
        text,
        toolCalls,
        stop,
        native: { family: 'anthropic', value: content },
        usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens, cacheReadTokens: message.usage.cache_read_input_tokens ?? undefined },
      };
    } catch (error) {
      throw toProviderError(error, req.signal);
    }
  },

  async testKey(req: KeyTestRequest): Promise<string> {
    try {
      const page = await clientFor(req.config.apiKey, req.fetchImpl).models.list({ limit: 1 }, { signal: req.signal, maxRetries: 0 });
      return page.data.length ? 'Connected to Anthropic: the key works.' : 'Connected to Anthropic.';
    } catch (error) {
      throw toProviderError(error, req.signal);
    }
  },
};
