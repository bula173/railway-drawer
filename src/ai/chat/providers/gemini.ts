/**
 * @file gemini.ts
 * @brief Adapter for the Google Gemini API (`models/{model}:streamGenerateContent?alt=sse`, lazy chunk):
 *        tools as `functionDeclarations` (JSON Schema in `parametersJsonSchema`, sanitized), model
 *        turns with `functionCall` parts, results as `functionResponse` parts. The model's parts are
 *        sent back unchanged (they may carry thought signatures that later turns need).
 */
import { fetchOrThrow, httpError, resultValue, sseData } from './http';
import { ProviderError } from './types';
import type { ChatMessage, KeyTestRequest, ProviderAdapter, StepRequest, StepResult, StepStop, ToolCall, ToolSpec } from './types';

/** Ids the adapter made up (Gemini returned none): not sent back in functionResponse. */
const LOCAL_ID = 'rdgem-';

/** JSON Schema keywords Gemini rejects or that only add noise. */
const STRIP = new Set(['$schema', '$id', '$comment', 'examples', 'default', 'deprecated', 'readOnly', 'writeOnly']);

/** A tool schema as Gemini's `parametersJsonSchema` accepts it (deep copy, unsupported keywords removed). */
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (STRIP.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([name, s]) => [name, geminiSchema(s)]));
    } else if (k === 'enum' || k === 'required') out[k] = v;
    else out[k] = geminiSchema(v);
  }
  return out;
}

export function geminiTools(tools: readonly ToolSpec[]): object[] {
  if (!tools.length) return [];
  return [
    {
      functionDeclarations: tools.map((t) => {
        const props = (t.input_schema.properties ?? {}) as Record<string, unknown>;
        // a tool without parameters declares none (an empty object schema is refused)
        return Object.keys(props).length ? { name: t.name, description: t.description, parametersJsonSchema: geminiSchema(t.input_schema) } : { name: t.name, description: t.description };
      }),
    },
  ];
}

interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name?: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: object;
  inlineData?: { mimeType: string; data: string };
}

export function geminiContents(messages: readonly ChatMessage[], images: boolean): object[] {
  const out: object[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', parts: [{ text: m.text }] });
    else if (m.role === 'assistant') {
      if (m.native?.family === 'gemini') out.push({ role: 'model', parts: m.native.value });
      else {
        const parts: Part[] = [];
        if (m.text) parts.push({ text: m.text });
        for (const c of m.toolCalls) parts.push({ functionCall: { name: c.name, args: (c.input ?? {}) as Record<string, unknown> } });
        out.push({ role: 'model', parts: parts.length ? parts : [{ text: ' ' }] });
      }
    } else {
      const parts: Part[] = [];
      for (const r of m.results) {
        const id = r.call.id.startsWith(LOCAL_ID) ? {} : { id: r.call.id };
        parts.push({ functionResponse: { name: r.call.name, ...id, response: r.ok ? { output: resultValue(r.content) } : { error: resultValue(r.content) } } });
      }
      for (const r of m.results) if (r.image && images) parts.push({ inlineData: { mimeType: r.image.mediaType, data: r.image.data } });
      out.push({ role: 'user', parts });
    }
  }
  return out;
}

export function geminiBody(req: StepRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: geminiContents(req.messages, req.info.images),
  };
  const tools = geminiTools(req.tools);
  if (tools.length) body.tools = tools;
  if (req.maxTokens) body.generationConfig = { maxOutputTokens: req.maxTokens };
  return body;
}

function headers(key: string, json: boolean): Record<string, string> {
  return { ...(json ? { 'content-type': 'application/json' } : {}), ...(key ? { 'x-goog-api-key': key } : {}) };
}

const REFUSED = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY']);

export const geminiAdapter: ProviderAdapter = {
  family: 'gemini',

  async step(req: StepRequest): Promise<StepResult> {
    const provider = req.info.label;
    const url = `${req.baseUrl}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;
    const response = await fetchOrThrow(provider, url, { method: 'POST', headers: headers(req.config.apiKey, true), body: JSON.stringify(geminiBody(req)), signal: req.signal }, req.fetchImpl);
    if (!response.ok) throw await httpError(provider, response, [req.config.apiKey]);
    let text = '';
    let finish = '';
    let blocked = false;
    const parts: Part[] = [];
    const toolCalls: ToolCall[] = [];
    let usage: StepResult['usage'];
    for await (const data of sseData(response, provider, req.signal)) {
      let chunk: {
        candidates?: Array<{ content?: { parts?: Part[] }; finishReason?: string }>;
        promptFeedback?: { blockReason?: string };
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number };
        error?: { message?: string };
      };
      try {
        chunk = JSON.parse(data) as typeof chunk;
      } catch {
        continue;
      }
      if (chunk.error) throw new ProviderError('server', chunk.error.message ?? 'stream error', provider);
      if (chunk.promptFeedback?.blockReason) blocked = true;
      if (chunk.usageMetadata) usage = { inputTokens: chunk.usageMetadata.promptTokenCount, outputTokens: chunk.usageMetadata.candidatesTokenCount, cacheReadTokens: chunk.usageMetadata.cachedContentTokenCount };
      const cand = chunk.candidates?.[0];
      if (!cand) continue;
      for (const p of cand.content?.parts ?? []) {
        if (p.thought) {
          if (p.text) req.onThinking?.(p.text);
          // a thought summary is not sent back, unless it carries a signature
          if (p.thoughtSignature) parts.push(p);
          continue;
        }
        parts.push(p);
        if (typeof p.text === 'string' && p.text) {
          text += p.text;
          req.onText?.(p.text);
        }
        if (p.functionCall?.name) {
          toolCalls.push({ id: p.functionCall.id || `${LOCAL_ID}${toolCalls.length + 1}`, name: p.functionCall.name, input: p.functionCall.args ?? {} });
        }
      }
      if (cand.finishReason) finish = cand.finishReason;
    }
    if (finish === 'MALFORMED_FUNCTION_CALL') throw new ProviderError('malformed', 'Gemini produced a malformed function call', provider);
    let stop: StepStop = toolCalls.length ? 'tool_use' : 'end';
    if (blocked || REFUSED.has(finish)) stop = 'refusal';
    else if (finish === 'MAX_TOKENS') stop = 'max_tokens';
    return { text, toolCalls, stop, native: parts.length ? { family: 'gemini', value: parts } : undefined, usage };
  },

  async testKey(req: KeyTestRequest): Promise<string> {
    const provider = req.info.label;
    const response = await fetchOrThrow(provider, `${req.baseUrl}/models?pageSize=50`, { method: 'GET', headers: headers(req.config.apiKey, false), signal: req.signal }, req.fetchImpl);
    if (!response.ok) throw await httpError(provider, response, [req.config.apiKey]);
    let count = 0;
    try {
      count = ((await response.json()) as { models?: unknown[] }).models?.length ?? 0;
    } catch {
      /* any 2xx counts */
    }
    return count ? `Connected to ${provider}: ${count}+ models available.` : `Connected to ${provider}.`;
  },
};
