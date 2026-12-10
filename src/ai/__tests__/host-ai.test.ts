import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatSession, describeApiError } from '../chat/chat-loop';
import { HOST_IMAGE_MESSAGES, MAX_HOST_IMAGE_BYTES, MAX_HOST_MESSAGES, base64Bytes, hostAdapter, hostErrorMessage, hostMessages, hostRequest } from '../chat/providers/host';
import { loadAdapter } from '../chat/providers/load';
import { HostProviderError, ProviderError } from '../chat/providers/types';
import type { ChatMessage, StepRequest } from '../chat/providers/types';
import { defaultSettings, missingForChat } from '../chat/settings';
import { HostAiCancelled, HostAiFailure, HostAiRequests, hostAiChannel, onHostAiChannel, setHostAiChannel } from '../host-ai';
import type { HostAiOutgoing, HostAiRequest, HostAiResult } from '../host-ai';

const CONFIG = { provider: 'anthropic', model: 'claude-opus-5-5', maxTokens: 8192, label: 'ALM OS' };
const answer = (over: Partial<HostAiResult> = {}): HostAiResult => ({ text: '', tool_calls: [], stop: 'end', usage: {}, model: 'm', ...over });
const REQUEST: HostAiRequest = { system: 's', tools: [], messages: [{ role: 'user', text: 'hi' }] };

/** A host that records the editor's messages. */
function queue(timeoutMs?: number) {
  const posted: HostAiOutgoing[] = [];
  const requests = new HostAiRequests((m) => posted.push(m), timeoutMs);
  const lastId = (): string => (posted.filter((m) => m.event === 'ai-request').at(-1) as { id: string }).id;
  return { posted, requests, lastId };
}

afterEach(() => {
  setHostAiChannel(null);
  vi.useRealTimers();
});

describe('HostAiRequests', () => {
  it('posts ai-request with a fresh id and resolves with the matching answer; unknown ids are ignored', async () => {
    const { posted, requests, lastId } = queue();
    const pending = requests.request(REQUEST, new AbortController().signal);
    expect(posted).toEqual([{ event: 'ai-request', id: lastId(), request: REQUEST }]);
    requests.receive({ id: 'ai-other', ok: true, result: answer({ text: 'wrong' }) });
    requests.receive({ id: lastId(), ok: true, result: answer({ text: 'right' }) });
    await expect(pending).resolves.toMatchObject({ text: 'right' });
    expect(requests.size).toBe(0);
    // a second answer to the same id changes nothing
    requests.receive({ id: lastId(), ok: true, result: answer() });
  });

  it('rejects with the host error', async () => {
    const { requests, lastId } = queue();
    const pending = requests.request(REQUEST, new AbortController().signal);
    requests.receive({ id: lastId(), ok: false, error: { kind: 'forbidden', message: 'no role' } });
    await expect(pending).rejects.toEqual(new HostAiFailure({ kind: 'forbidden', message: 'no role' }));
  });

  it('abort posts ai-cancel and rejects as cancelled', async () => {
    const { posted, requests, lastId } = queue();
    const controller = new AbortController();
    const pending = requests.request(REQUEST, controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(HostAiCancelled);
    expect(posted.at(-1)).toEqual({ event: 'ai-cancel', id: lastId() });
    expect(requests.size).toBe(0);
  });

  it('gives up after the timeout (and tells the host)', async () => {
    vi.useFakeTimers();
    const { posted, requests } = queue(1000);
    const pending = requests.request(REQUEST, new AbortController().signal, 'ALM OS');
    const check = expect(pending).rejects.toMatchObject({ error: { kind: 'network', message: 'ALM OS did not answer within 1 s.' } });
    vi.advanceTimersByTime(1000);
    await check;
    expect(posted.at(-1)?.event).toBe('ai-cancel');
  });

  it('failAll ends every request', async () => {
    const { requests } = queue();
    const a = requests.request(REQUEST, new AbortController().signal);
    const b = requests.request(REQUEST, new AbortController().signal);
    requests.failAll({ kind: 'not_configured', message: 'off' });
    await expect(a).rejects.toBeInstanceOf(HostAiFailure);
    await expect(b).rejects.toBeInstanceOf(HostAiFailure);
    expect(requests.size).toBe(0);
  });

  it('publishes the channel to listeners', () => {
    const seen: boolean[] = [];
    const stop = onHostAiChannel(() => seen.push(hostAiChannel() !== null));
    setHostAiChannel(queue().requests.channel(CONFIG));
    setHostAiChannel(null);
    stop();
    setHostAiChannel(queue().requests.channel(CONFIG));
    expect(seen).toEqual([true, false]);
  });
});

describe('host provider: request shape', () => {
  const PNG = 'iVBORw0KGgo=';
  const call = { id: 'c1', name: 'get_drawing', input: {} };
  const toolMessage = (image?: { mediaType: string; data: string }): ChatMessage => ({ role: 'tool', results: [{ call, ok: true, content: '{"a":1}', ...(image ? { image } : {}) }] });

  it('maps the neutral conversation 1:1 (native extras dropped)', () => {
    const messages: ChatMessage[] = [
      { role: 'user', text: 'draw' },
      { role: 'assistant', text: 'ok', toolCalls: [call], native: { family: 'anthropic', value: { thinking: 'x' } } },
      toolMessage({ mediaType: 'image/png', data: PNG }),
    ];
    expect(hostMessages(messages)).toEqual([
      { role: 'user', text: 'draw' },
      { role: 'assistant', text: 'ok', tool_calls: [{ id: 'c1', name: 'get_drawing', input: {} }] },
      { role: 'tool', results: [{ call_id: 'c1', ok: true, content: '{"a":1}', image: { media_type: 'image/png', data: PNG } }] },
    ]);
  });

  it('sends images only of the latest tool messages, only png/jpeg/gif/webp, at most 2 MiB decoded', () => {
    const messages = Array.from({ length: HOST_IMAGE_MESSAGES + 1 }, () => toolMessage({ mediaType: 'image/png', data: PNG }));
    const out = hostMessages(messages) as Array<{ results: Array<{ image?: unknown; content: string }> }>;
    expect(out.map((m) => m.results[0].image !== undefined)).toEqual([false, true, true]);
    expect(out[0].results[0].content).toContain('[image left out: older than the last 2 tool results]');

    const svg = hostMessages([toolMessage({ mediaType: 'image/svg+xml', data: PNG })]) as typeof out;
    expect(svg[0].results[0].image).toBeUndefined();
    expect(svg[0].results[0].content).toContain('image/svg+xml is not sent');

    const big = 'A'.repeat(Math.ceil(((MAX_HOST_IMAGE_BYTES + 3) * 4) / 3));
    expect(base64Bytes(big)).toBeGreaterThan(MAX_HOST_IMAGE_BYTES);
    const large = hostMessages([toolMessage({ mediaType: 'image/png', data: big })]) as typeof out;
    expect(large[0].results[0].image).toBeUndefined();
    expect(large[0].results[0].content).toContain('larger than 2 MiB');
  });

  it('max_tokens: the smaller of the user setting and the host cap; left out when neither is set', () => {
    const base = { system: 's', tools: [{ name: 't', description: 'd', input_schema: { type: 'object' } }], messages: [] };
    expect(hostRequest({ ...base, maxTokens: 64000 }, 8192).max_tokens).toBe(8192);
    expect(hostRequest({ ...base, maxTokens: 1000 }, 8192).max_tokens).toBe(1000);
    expect(hostRequest({ ...base, maxTokens: null }, null)).not.toHaveProperty('max_tokens');
    expect(hostRequest({ ...base, maxTokens: null }, null).tools).toEqual(base.tools);
  });

  it.each([
    [{ kind: 'forbidden', message: 'no role' }, 'ALM OS does not let you use the diagram AI: no role'],
    [{ kind: 'not_configured', message: '' }, 'The diagram AI is not set up in ALM OS (ask your administrator).'],
    [{ kind: 'rate_limit', message: 'x', retryAfter: 12.2 }, 'Too many AI requests for now: try again in 13 s (ALM OS).'],
    [{ kind: 'bad_request', message: 'too big' }, 'ALM OS refused the request: too big'],
    [{ kind: 'server', message: '502' }, 'ALM OS or its AI provider failed: 502'],
    [{ kind: 'network', message: 'timeout' }, 'No answer through ALM OS: timeout'],
  ] as const)('error %o -> %s', (error, text) => {
    expect(hostErrorMessage(error, 'ALM OS')).toBe(text);
  });
});

describe('host provider: adapter and chat', () => {
  const step = (messages: ChatMessage[], over: Partial<StepRequest> = {}): StepRequest =>
    ({ system: 's', tools: [], messages, maxTokens: null, signal: new AbortController().signal, ...over }) as StepRequest;

  it('is the adapter of the host family; the host needs no key or model', async () => {
    expect(await loadAdapter('host')).toBe(hostAdapter);
    expect(missingForChat({ ...defaultSettings(), provider: 'host' })).toBe('');
  });

  it('without a channel: a host error, no request', async () => {
    await expect(hostAdapter.step(step([{ role: 'user', text: 'x' }]))).rejects.toBeInstanceOf(HostProviderError);
  });

  it('a step: one request, text given once, tool calls and usage mapped', async () => {
    const { requests, lastId, posted } = queue();
    setHostAiChannel(requests.channel(CONFIG));
    const onText = vi.fn();
    const pending = hostAdapter.step(step([{ role: 'user', text: 'x' }], { onText, maxTokens: 64000 }));
    await Promise.resolve();
    expect((posted[0] as { request: HostAiRequest }).request.max_tokens).toBe(8192);
    requests.receive({ id: lastId(), ok: true, result: answer({ text: 'hi', tool_calls: [{ id: 'c', name: 'get_drawing', input: {} }], stop: 'tool_use', usage: { input_tokens: 5, output_tokens: 2 } }) });
    await expect(pending).resolves.toEqual({ text: 'hi', toolCalls: [{ id: 'c', name: 'get_drawing', input: {} }], stop: 'tool_use', usage: { inputTokens: 5, outputTokens: 2 } });
    expect(onText).toHaveBeenCalledExactlyOnceWith('hi');
  });

  it('a host error becomes a ProviderError with the message for the user; abort becomes aborted', async () => {
    const { requests, lastId } = queue();
    setHostAiChannel(requests.channel(CONFIG));
    const failing = hostAdapter.step(step([{ role: 'user', text: 'x' }]));
    await Promise.resolve();
    requests.receive({ id: lastId(), ok: false, error: { kind: 'forbidden', message: 'no role' } });
    const error = await failing.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HostProviderError);
    expect((error as ProviderError).kind).toBe('forbidden');
    expect(describeApiError(error)).toBe('ALM OS does not let you use the diagram AI: no role');

    const controller = new AbortController();
    const stopped = hostAdapter.step(step([{ role: 'user', text: 'x' }], { signal: controller.signal }));
    controller.abort();
    await expect(stopped).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('refuses a conversation longer than the host allows', async () => {
    setHostAiChannel(queue().requests.channel(CONFIG));
    const long = Array.from({ length: MAX_HOST_MESSAGES + 1 }, (): ChatMessage => ({ role: 'user', text: 'x' }));
    await expect(hostAdapter.step(step(long))).rejects.toThrow(/Start a New conversation/);
  });

  it('a whole chat turn through the host: tool round trip', async () => {
    const { requests, lastId } = queue();
    setHostAiChannel(requests.channel(CONFIG));
    const chat = new ChatSession('system', () => ({ ...defaultSettings(), provider: 'host' }));
    const runTool = vi.fn(async () => ({ ok: true, summary: 'read', result: { cells: 0 }, edits: [] }));
    const turn = chat.send('draw', runTool);
    await vi.waitFor(() => expect(requests.size).toBe(1));
    requests.receive({ id: lastId(), ok: true, result: answer({ tool_calls: [{ id: 'c1', name: 'get_drawing', input: {} }], stop: 'tool_use' }) });
    await vi.waitFor(() => expect(runTool).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(requests.size).toBe(1));
    requests.receive({ id: lastId(), ok: true, result: answer({ text: 'done' }) });
    await expect(turn).resolves.toEqual({ end: 'end_turn' });
    expect(chat.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  });
});
