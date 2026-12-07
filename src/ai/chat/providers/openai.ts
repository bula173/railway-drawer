/**
 * @file openai.ts
 * @brief Adapter for the OpenAI Chat Completions API with function calling (lazy chunk). Also used by
 *        the OpenAI-compatible providers: Azure OpenAI (deployment URL, `api-key` header), Mistral,
 *        OpenRouter, Groq, DeepSeek, xAI and custom servers (Ollama, LM Studio, vLLM). Streams
 *        (`stream: true`) and also accepts a plain JSON answer from servers that ignore it.
 */
import { AZURE_API_VERSION } from '../settings';
import { fetchOrThrow, httpError, parseArgs, sseData } from './http';
import { ProviderError } from './types';
import type { ChatMessage, KeyTestRequest, ProviderAdapter, StepRequest, StepResult, StepStop, ToolCall, ToolSpec } from './types';

type Req = Pick<StepRequest, 'info' | 'config' | 'baseUrl'>;

export function openAiUrl(req: Req, path: 'chat' | 'models'): string {
  if (req.info.azure) {
    const v = encodeURIComponent(req.config.apiVersion || AZURE_API_VERSION);
    return path === 'chat'
      ? `${req.baseUrl}/openai/deployments/${encodeURIComponent(req.config.deployment)}/chat/completions?api-version=${v}`
      : `${req.baseUrl}/openai/models?api-version=${v}`;
  }
  return `${req.baseUrl}/${path === 'chat' ? 'chat/completions' : 'models'}`;
}

export function openAiHeaders(req: Req, json: boolean): Record<string, string> {
  const h: Record<string, string> = {};
  if (json) h['content-type'] = 'application/json';
  const key = req.config.apiKey;
  if (key) {
    if (req.info.azure) h['api-key'] = key;
    else h.authorization = `Bearer ${key}`;
  }
  return h;
}

export function openAiTools(tools: readonly ToolSpec[]): object[] {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
}

/** The neutral conversation as Chat Completions messages (system first). */
export function openAiMessages(system: string, messages: readonly ChatMessage[], req: Pick<StepRequest, 'info'>): object[] {
  const out: object[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.text || null,
        ...(m.toolCalls.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) }
          : {}),
      });
    } else {
      const images: object[] = [];
      for (const r of m.results) {
        out.push({ role: 'tool', tool_call_id: r.call.id, ...(req.info.id === 'mistral' ? { name: r.call.name } : {}), content: r.ok ? r.content : `Error: ${r.content}` });
        if (r.image) {
          if (req.info.images) images.push({ type: 'image_url', image_url: { url: `data:${r.image.mediaType};base64,${r.image.data}` } });
        }
      }
      // tool messages carry text only: images follow as one user message
      if (images.length) out.push({ role: 'user', content: [{ type: 'text', text: 'Image(s) returned by the tool call(s) above.' }, ...images] });
    }
  }
  return out;
}

export function openAiBody(req: StepRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.info.azure ? req.config.deployment || req.model : req.model,
    messages: openAiMessages(req.system, req.messages, req),
    stream: true,
  };
  if (req.tools.length) body.tools = openAiTools(req.tools);
  if (req.maxTokens) body[req.info.id === 'openai' || req.info.azure ? 'max_completion_tokens' : 'max_tokens'] = req.maxTokens;
  return body;
}

function stopFor(finish: string | null | undefined, toolCalls: number): StepStop {
  if (finish === 'length') return 'max_tokens';
  if (finish === 'content_filter') return 'refusal';
  return toolCalls > 0 ? 'tool_use' : 'end';
}

interface PartialCall {
  id: string;
  name: string;
  args: string;
}

function finishCalls(parts: PartialCall[], finish: string | null | undefined, provider: string): ToolCall[] {
  return parts
    .filter((p) => p.name)
    .map((p, i) => {
      const input = parseArgs(p.args);
      // broken JSON: cut off at the output limit (reported as max_tokens) or a model slip (re-issued)
      if (input === null && finish !== 'length') throw new ProviderError('malformed', `Tool call ${p.name} had invalid JSON arguments`, provider);
      return { id: p.id || `call_${i + 1}`, name: p.name, input: input ?? {} };
    });
}

interface CompletionMessage {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
}

export const openAiAdapter: ProviderAdapter = {
  family: 'openai',

  async step(req: StepRequest): Promise<StepResult> {
    const provider = req.info.label;
    const response = await fetchOrThrow(provider, openAiUrl(req, 'chat'), { method: 'POST', headers: openAiHeaders(req, true), body: JSON.stringify(openAiBody(req)), signal: req.signal }, req.fetchImpl);
    if (!response.ok) throw await httpError(provider, response, [req.config.apiKey]);
    const type = response.headers.get('content-type') ?? '';
    let text = '';
    let finish: string | null | undefined = null;
    const calls: PartialCall[] = [];
    let usage: StepResult['usage'];
    if (!type.includes('event-stream')) {
      // a server that ignored stream: true
      const json = (await response.json()) as { choices?: Array<{ message?: CompletionMessage; finish_reason?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      const choice = json.choices?.[0];
      text = choice?.message?.content ?? '';
      if (choice?.message?.reasoning_content) req.onThinking?.(choice.message.reasoning_content);
      if (text) req.onText?.(text);
      for (const c of choice?.message?.tool_calls ?? []) calls.push({ id: c.id ?? '', name: c.function?.name ?? '', args: c.function?.arguments ?? '' });
      finish = choice?.finish_reason;
      if (json.usage) usage = { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens };
    } else {
      for await (const data of sseData(response, provider, req.signal)) {
        if (data === '[DONE]') break;
        let chunk: {
          choices?: Array<{ delta?: CompletionMessage & { reasoning?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string | null }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          error?: { message?: string };
        };
        try {
          chunk = JSON.parse(data) as typeof chunk;
        } catch {
          continue;
        }
        if (chunk.error) throw new ProviderError('server', chunk.error.message ?? 'stream error', provider);
        if (chunk.usage) usage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens };
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const d = choice.delta ?? {};
        const thinking = d.reasoning_content ?? d.reasoning;
        if (thinking) req.onThinking?.(thinking);
        if (d.content) {
          text += d.content;
          req.onText?.(d.content);
        }
        for (const tc of d.tool_calls ?? []) {
          const i = tc.index ?? calls.length;
          calls[i] ??= { id: '', name: '', args: '' };
          if (tc.id) calls[i].id = tc.id;
          if (tc.function?.name) calls[i].name += tc.function.name;
          if (tc.function?.arguments) calls[i].args += tc.function.arguments;
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    }
    const toolCalls = finishCalls(calls.filter(Boolean), finish, provider);
    return { text, toolCalls, stop: stopFor(finish, toolCalls.length), usage };
  },

  async testKey(req: KeyTestRequest): Promise<string> {
    const provider = req.info.label;
    const response = await fetchOrThrow(provider, openAiUrl(req, 'models'), { method: 'GET', headers: openAiHeaders(req, false), signal: req.signal }, req.fetchImpl);
    if (!response.ok) throw await httpError(provider, response, [req.config.apiKey]);
    let count = 0;
    try {
      const json = (await response.json()) as { data?: Array<{ id?: string }> };
      count = json.data?.length ?? 0;
    } catch {
      /* any 2xx counts */
    }
    return count ? `Connected to ${provider}: ${count} model${count === 1 ? '' : 's'} available.` : `Connected to ${provider}.`;
  },
};
