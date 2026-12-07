/**
 * Provider adapters (OpenAI-compatible incl. Azure, Gemini, Anthropic error mapping) with fetch
 * mocked: request shape incl. tools, streamed response parsing incl. tool calls, multi-turn tool
 * results, error mapping. No network; never a real key.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ChatSession, apiTools, describeApiError } from '../chat/chat-loop';
import { isValidBaseUrl, providerInfo } from '../chat/providers/catalog';
import type { ProviderId } from '../chat/providers/catalog';
import { geminiAdapter, geminiSchema, geminiTools } from '../chat/providers/gemini';
import { anthropicAdapter, toProviderError } from '../chat/providers/anthropic';
import { openAiAdapter } from '../chat/providers/openai';
import type { AdapterLoader } from '../chat/providers/load';
import { ProviderError } from '../chat/providers/types';
import { AI_SETTINGS_KEY, activeProvider, defaultSettings, missingForChat, readSettings, withProvider } from '../chat/settings';
import type { ProviderConfig } from '../chat/settings';
import type { ToolOutcome } from '../tools';

const KEY = 'test-key-0000000000000000';

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A fetch answering each request with the next scripted Response (recorded). */
function scripted(responses: Array<() => Response>): { fetch: typeof fetch; requests: Recorded[] } {
  const requests: Recorded[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    requests.push({ url: String(input), method: init?.method ?? 'GET', headers, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    const next = responses.shift();
    if (!next) return new Response('{"error":{"message":"no more replies"}}', { status: 500 });
    return next();
  }) as typeof fetch;
  return { fetch: f, requests };
}

const sse = (events: unknown[], done = false): (() => Response) => () =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : ''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

const loader: AdapterLoader = async (family) => (family === 'gemini' ? geminiAdapter : family === 'anthropic' ? anthropicAdapter : openAiAdapter);

function sessionFor(id: ProviderId, fetchImpl: typeof fetch, config: Partial<ProviderConfig> = {}, maxTokens: number | null = null): ChatSession {
  const s = { ...withProvider({ ...defaultSettings(), provider: id }, id, { apiKey: KEY, ...config }), maxTokens };
  return new ChatSession('SYSTEM', () => s, { fetchImpl, loadAdapter: loader });
}

const okTool = async (): Promise<ToolOutcome> => ({ ok: true, summary: 'checked', result: { ok: true, findings: 0 }, edits: [] });

afterEach(() => {
  localStorage.clear();
});

describe('OpenAI-compatible adapter', () => {
  it('streams text + a tool call, runs it, sends the result back as a tool message', async () => {
    const api = scripted([
      sse(
        [
          { choices: [{ delta: { role: 'assistant', content: 'Checking' } }] },
          { choices: [{ delta: { content: ' now.', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'check_drawing', arguments: '' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ],
        true
      ),
      sse([{ choices: [{ delta: { content: 'All good.' }, finish_reason: 'stop' }] }], true),
    ]);
    const s = sessionFor('openai', api.fetch);
    const texts: string[] = [];
    const tools: string[] = [];
    const result = await s.send('Check it', okTool, { onText: (d) => texts.push(d), onToolEnd: (c) => tools.push(c.name) });
    expect(result).toEqual({ end: 'end_turn' });
    expect(texts.join('')).toBe('Checking now.All good.');
    expect(tools).toEqual(['check_drawing']);
    const [first, second] = api.requests;
    expect(first.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(first.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(first.body).toMatchObject({ model: 'gpt-5', stream: true });
    expect(first.body.max_tokens).toBeUndefined();
    const msgs = first.body.messages as Array<{ role: string; content: unknown }>;
    expect(msgs).toEqual([{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'Check it' }]);
    const tools0 = first.body.tools as Array<{ type: string; function: { name: string; parameters: object } }>;
    expect(tools0).toHaveLength(apiTools().length);
    expect(tools0[0]).toMatchObject({ type: 'function', function: { name: apiTools()[0].name } });
    const m2 = second.body.messages as Array<Record<string, unknown>>;
    expect(m2.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(m2[2]).toMatchObject({ content: 'Checking now.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'check_drawing', arguments: '{}' } }] });
    expect(m2[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: JSON.stringify({ ok: true, findings: 0 }) });
  });

  it('custom server: base URL, no key header without a key, plain JSON answer, max_tokens', async () => {
    const api = scripted([
      () =>
        new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: 'x1', function: { name: 'check_drawing', arguments: '{"a":1}' } }] }, finish_reason: 'tool_calls' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      () => new Response(JSON.stringify({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    ]);
    const s = sessionFor('custom', api.fetch, { apiKey: '', baseUrl: 'http://localhost:1234/v1/', model: 'qwen2.5' }, 2048);
    const calls: unknown[] = [];
    await s.send('x', async (call) => {
      calls.push(call.input);
      return okTool();
    });
    expect(calls).toEqual([{ a: 1 }]);
    expect(api.requests[0].url).toBe('http://localhost:1234/v1/chat/completions');
    expect(api.requests[0].headers.authorization).toBeUndefined();
    expect(api.requests[0].body).toMatchObject({ model: 'qwen2.5', max_tokens: 2048 });
  });

  it('Azure: deployment URL, api-key header, api-version, max_completion_tokens', async () => {
    const api = scripted([sse([{ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }])]);
    const s = sessionFor('azure', api.fetch, { baseUrl: 'https://res.openai.azure.com', deployment: 'gpt5-prod' }, 4096);
    await s.send('hi', okTool);
    const r = api.requests[0];
    expect(r.url).toBe('https://res.openai.azure.com/openai/deployments/gpt5-prod/chat/completions?api-version=2024-10-21');
    expect(r.headers['api-key']).toBe(KEY);
    expect(r.headers.authorization).toBeUndefined();
    expect(r.body).toMatchObject({ model: 'gpt5-prod', max_completion_tokens: 4096 });
  });

  it('images of tool results follow as a user message (vision providers only); Mistral names tool messages', async () => {
    const img: ToolOutcome = { ok: true, summary: 'png', result: { format: 'png' }, image: { mediaType: 'image/png', data: 'iVBORw0KGgo=' }, edits: [] };
    for (const id of ['openai', 'mistral'] as const) {
      const api = scripted([
        sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'export_drawing', arguments: '{"format":"png"}' } }] }, finish_reason: 'tool_calls' }] }]),
        sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]),
      ]);
      await sessionFor(id, api.fetch).send('x', async () => img);
      const msgs = api.requests[1].body.messages as Array<Record<string, unknown>>;
      if (id === 'openai') {
        expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
        expect(JSON.stringify(msgs[4])).toContain('data:image/png;base64,iVBORw0KGgo=');
      } else {
        expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
        expect(msgs[3]).toMatchObject({ name: 'export_drawing', tool_call_id: 'c1' });
      }
    }
  });

  it('broken tool JSON is re-issued; cut off at the length limit is answered as an error', async () => {
    const api = scripted([
      sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'check_drawing', arguments: '{"a":' } }] }, finish_reason: 'tool_calls' }] }]),
      sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c2', function: { name: 'check_drawing', arguments: '{"a":' } }] }, finish_reason: 'length' }] }]),
      sse([{ choices: [{ delta: { content: 'sorry' }, finish_reason: 'stop' }] }]),
    ]);
    const s = sessionFor('groq', api.fetch);
    let ran = 0;
    const r = await s.send('x', async () => {
      ran++;
      return okTool();
    });
    expect(r.end).toBe('end_turn');
    expect(ran).toBe(0);
    expect(api.requests).toHaveLength(3);
    expect(api.requests[0].url).toBe('https://api.groq.com/openai/v1/chat/completions');
    const msgs = api.requests[2].body.messages as Array<Record<string, unknown>>;
    expect(String(msgs[msgs.length - 1].content)).toContain('cut off');
  });

  it('errors: 401 / 429 / network (CORS) are readable and never contain the key', async () => {
    const e401 = scripted([() => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 })]);
    const err1 = await sessionFor('openai', e401.fetch).send('x', okTool).catch((e: unknown) => e);
    expect(err1).toBeInstanceOf(ProviderError);
    expect((err1 as ProviderError).kind).toBe('auth');
    expect(describeApiError(err1)).toContain('OpenAI (GPT) API key was not accepted (401)');
    expect(describeApiError(err1)).not.toContain(KEY);
    expect((err1 as ProviderError).message).not.toContain(KEY);

    const e429 = scripted([() => new Response('slow down', { status: 429 })]);
    const err2 = await sessionFor('deepseek', e429.fetch).send('x', okTool).catch((e: unknown) => e);
    expect(describeApiError(err2)).toBe('Rate limited by DeepSeek (429). Try again in a moment.');

    const offline = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const err3 = await sessionFor('xai', offline).send('x', okTool).catch((e: unknown) => e);
    expect(describeApiError(err3)).toContain('Could not reach api.x.ai');
    expect(describeApiError(err3)).toContain('CORS');
    const err4 = await sessionFor('custom', offline, { baseUrl: 'http://127.0.0.1:11434/v1' }).send('x', okTool).catch((e: unknown) => e);
    expect(describeApiError(err4)).toContain('local server 127.0.0.1:11434');
  });

  it('Test key lists the models', async () => {
    const api = scripted([() => new Response(JSON.stringify({ data: [{ id: 'a' }, { id: 'b' }] }), { status: 200, headers: { 'content-type': 'application/json' } })]);
    const s = withProvider({ ...defaultSettings(), provider: 'openrouter' }, 'openrouter', { apiKey: KEY });
    const msg = await openAiAdapter.testKey({ ...activeProvider(s), fetchImpl: api.fetch });
    expect(msg).toBe('Connected to OpenRouter: 2 models available.');
    expect(api.requests[0]).toMatchObject({ url: 'https://openrouter.ai/api/v1/models', method: 'GET' });
  });
});

describe('Gemini adapter', () => {
  it('functionDeclarations with sanitized JSON Schema; functionCall -> functionResponse; parts sent back unchanged', async () => {
    const api = scripted([
      sse([
        { candidates: [{ content: { role: 'model', parts: [{ text: 'Plan', thought: true }] } }] },
        { candidates: [{ content: { role: 'model', parts: [{ text: 'Let me check.' }] } }] },
        { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'check_drawing', args: {} }, thoughtSignature: 'SIG' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } },
      ]),
      sse([{ candidates: [{ content: { role: 'model', parts: [{ text: 'Fine.' }] }, finishReason: 'STOP' }] }]),
    ]);
    const s = sessionFor('gemini', api.fetch);
    const thinking: string[] = [];
    const texts: string[] = [];
    const r = await s.send('Check', okTool, { onThinking: (d) => thinking.push(d), onText: (d) => texts.push(d) });
    expect(r.end).toBe('end_turn');
    expect(thinking.join('')).toBe('Plan');
    expect(texts.join('')).toBe('Let me check.Fine.');
    const [first, second] = api.requests;
    expect(first.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse');
    expect(first.headers['x-goog-api-key']).toBe(KEY);
    expect(first.body.systemInstruction).toEqual({ parts: [{ text: 'SYSTEM' }] });
    expect(first.body.contents).toEqual([{ role: 'user', parts: [{ text: 'Check' }] }]);
    const decls = (first.body.tools as Array<{ functionDeclarations: Array<Record<string, unknown>> }>)[0].functionDeclarations;
    expect(decls).toHaveLength(apiTools().length);
    expect(decls.find((d) => d.name === 'check_drawing')).toEqual({ name: 'check_drawing', description: expect.any(String) as string });
    expect(JSON.stringify(decls)).not.toContain('$schema');
    const contents = second.body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[1].parts).toEqual([{ text: 'Let me check.' }, { functionCall: { name: 'check_drawing', args: {} }, thoughtSignature: 'SIG' }]);
    expect(contents[2].parts).toEqual([{ functionResponse: { name: 'check_drawing', response: { output: { ok: true, findings: 0 } } } }]);
  });

  it('echoes Gemini call ids, reports failures as error responses, refusals end the turn', async () => {
    const api = scripted([
      sse([{ candidates: [{ content: { parts: [{ functionCall: { id: 'fc-9', name: 'check_drawing', args: { x: 1 } } }] }, finishReason: 'STOP' }] }]),
      sse([{ candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] }]),
    ]);
    const s = sessionFor('gemini', api.fetch, { model: 'gemini-2.5-flash' });
    const r = await s.send('x', async () => ({ ok: false, summary: 'bad', result: { error: 'nope' }, edits: [] }));
    expect(r.end).toBe('refusal');
    const contents = api.requests[1].body.contents as Array<{ parts: Array<Record<string, unknown>> }>;
    expect(contents[2].parts[0]).toEqual({ functionResponse: { name: 'check_drawing', id: 'fc-9', response: { error: { error: 'nope' } } } });
    expect(s.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool']);
  });

  it('an invalid key (400 "API key not valid") maps to auth', async () => {
    const api = scripted([() => new Response(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }), { status: 400 })]);
    const err = await sessionFor('gemini', api.fetch).send('x', okTool).catch((e: unknown) => e);
    expect((err as ProviderError).kind).toBe('auth');
    expect(describeApiError(err)).toContain('Google Gemini API key was not accepted');
  });

  it('schema sanitizer strips unsupported keywords but keeps property names', () => {
    const out = geminiSchema({ $schema: 'x', type: 'object', properties: { default: { type: 'string', default: 'a', examples: ['b'] } }, required: ['default'], additionalProperties: false });
    expect(out).toEqual({ type: 'object', properties: { default: { type: 'string' } }, required: ['default'], additionalProperties: false });
    expect(geminiTools([])).toEqual([]);
  });

  it('Test key', async () => {
    const api = scripted([() => new Response(JSON.stringify({ models: [{ name: 'models/a' }] }), { status: 200 })]);
    const s = withProvider({ ...defaultSettings(), provider: 'gemini' }, 'gemini', { apiKey: KEY });
    expect(await geminiAdapter.testKey({ ...activeProvider(s), fetchImpl: api.fetch })).toContain('Connected to Google Gemini');
    expect(api.requests[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=50');
  });
});

describe('Anthropic adapter', () => {
  it('maps SDK / unknown errors to provider-neutral kinds', () => {
    expect(toProviderError(new SyntaxError('Unexpected end of JSON')).kind).toBe('malformed');
    const aborted = new AbortController();
    aborted.abort();
    expect(toProviderError(new Error('x'), aborted.signal).kind).toBe('aborted');
  });

  it('Test key: GET /v1/models with the browser header', async () => {
    const api = scripted([() => new Response(JSON.stringify({ data: [{ id: 'claude-opus-5-5', type: 'model' }], has_more: false, first_id: 'a', last_id: 'a' }), { status: 200, headers: { 'content-type': 'application/json' } })]);
    const s = withProvider(defaultSettings(), 'anthropic', { apiKey: KEY });
    expect(await anthropicAdapter.testKey({ ...activeProvider(s), fetchImpl: api.fetch })).toContain('Connected to Anthropic');
    expect(api.requests[0].url).toContain('https://api.anthropic.com/v1/models');
    expect(api.requests[0].headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  });
});

describe('settings and catalog', () => {
  it('reads legacy Anthropic-only settings, keeps per-provider keys', () => {
    localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify({ apiKey: ' sk-ant-legacy-000000 ', model: 'claude-haiku-5-5', effort: 'low', confirmChanges: true }));
    const s = readSettings();
    expect(s.provider).toBe('anthropic');
    expect(s.providers.anthropic).toMatchObject({ apiKey: 'sk-ant-legacy-000000', model: 'claude-haiku-5-5' });
    expect(s.providers.openai.apiKey).toBe('');
    expect(s).toMatchObject({ effort: 'low', confirmChanges: true, confirmRemoteChanges: true, maxTokens: null });
    expect(missingForChat(s)).toBe('');
    expect(missingForChat({ ...s, provider: 'openai' })).toBe('API key');
    expect(missingForChat({ ...s, provider: 'custom' })).toBe('');
    expect(missingForChat(withProvider({ ...s, provider: 'azure' }, 'azure', { apiKey: 'k' }))).toBe('endpoint');
  });

  it('base URLs: https, or http only to localhost', () => {
    expect(isValidBaseUrl('https://api.example.com/v1')).toBe(true);
    expect(isValidBaseUrl('http://localhost:11434/v1')).toBe(true);
    expect(isValidBaseUrl('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isValidBaseUrl('http://192.168.1.5:1234/v1')).toBe(false);
    expect(isValidBaseUrl('https://user:pw@host/v1')).toBe(false);
    expect(isValidBaseUrl('ftp://host')).toBe(false);
    expect(providerInfo('mistral').family).toBe('openai');
  });
});
