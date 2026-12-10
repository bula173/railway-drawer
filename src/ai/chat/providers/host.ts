/**
 * @file host.ts
 * @brief The `host` family: the model request goes to the host page (embed mode, ALM OS) by postMessage, the
 *        host calls the provider with its administrator's key and posts the answer back (not streamed). The
 *        editor sends no network request and holds no key (src/ai/host-ai.ts, docs/architecture/embed.md).
 * @details
 * The neutral conversation maps 1:1 onto the host's `DiagramAiTurn`; provider-native extras (thinking,
 * signatures, effort) are dropped. Images: only those of the last HOST_IMAGE_MESSAGES tool messages,
 * each at most MAX_HOST_IMAGE_BYTES decoded and png / jpeg / gif / webp; others are left out with a note.
 */
import { HostAiCancelled, HostAiFailure, hostAiChannel } from '../../host-ai';
import type { HostAiError, HostAiMessage, HostAiRequest, HostAiToolResult } from '../../host-ai';
import { HostProviderError, ProviderError } from './types';
import type { ChatMessage, ProviderAdapter, ProviderErrorKind, StepRequest, StepResult } from './types';

/** The host's limit per image (decoded bytes). */
export const MAX_HOST_IMAGE_BYTES = 2 * 1024 * 1024;
/** The host's limit of messages per request. */
export const MAX_HOST_MESSAGES = 400;
/** Images are sent only from this many of the latest tool messages (older ones: text only). */
export const HOST_IMAGE_MESSAGES = 2;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Decoded size of base64 text. */
export function base64Bytes(data: string): number {
  const clean = data.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/** The neutral conversation as the host's messages. */
export function hostMessages(messages: readonly ChatMessage[]): HostAiMessage[] {
  let toolMessagesLeft = messages.filter((m) => m.role === 'tool').length;
  return messages.map((m): HostAiMessage => {
    if (m.role === 'user') return { role: 'user', text: m.text };
    if (m.role === 'assistant') return { role: 'assistant', text: m.text, tool_calls: m.toolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })) };
    const withImages = toolMessagesLeft-- <= HOST_IMAGE_MESSAGES;
    return {
      role: 'tool',
      results: m.results.map((r): HostAiToolResult => {
        const result: HostAiToolResult = { call_id: r.call.id, ok: r.ok, content: r.content };
        if (!r.image) return result;
        if (!withImages) return { ...result, content: `${r.content}\n[image left out: older than the last ${HOST_IMAGE_MESSAGES} tool results]` };
        if (!IMAGE_TYPES.has(r.image.mediaType)) return { ...result, content: `${r.content}\n[image left out: ${r.image.mediaType} is not sent]` };
        if (base64Bytes(r.image.data) > MAX_HOST_IMAGE_BYTES) return { ...result, content: `${r.content}\n[image left out: larger than 2 MiB]` };
        return { ...result, image: { media_type: r.image.mediaType, data: r.image.data } };
      }),
    };
  });
}

/** The host request of one step. */
export function hostRequest(req: Pick<StepRequest, 'system' | 'tools' | 'messages' | 'maxTokens'>, hostMaxTokens: number | null): HostAiRequest {
  const caps = [req.maxTokens, hostMaxTokens].filter((n): n is number => typeof n === 'number' && n > 0);
  return {
    system: req.system,
    tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
    messages: hostMessages(req.messages),
    ...(caps.length ? { max_tokens: Math.min(...caps) } : {}),
  };
}

const KINDS: Record<HostAiError['kind'], ProviderErrorKind> = {
  forbidden: 'forbidden',
  not_configured: 'forbidden',
  rate_limit: 'rate_limit',
  bad_request: 'bad_request',
  server: 'server',
  network: 'network',
};

/** The user's message for a host error (the host's own text is shown as text, never as markup). */
export function hostErrorMessage(error: HostAiError, label: string): string {
  const title = label.charAt(0).toUpperCase() + label.slice(1);
  const detail = error.message.trim().slice(0, 500);
  const suffix = detail ? `: ${detail}` : '.';
  switch (error.kind) {
    case 'forbidden':
      return `${title} does not let you use the diagram AI${suffix}`;
    case 'not_configured':
      return `The diagram AI is not set up in ${label} (ask your administrator)${suffix}`;
    case 'rate_limit':
      return `Too many AI requests for now${error.retryAfter ? `: try again in ${Math.ceil(error.retryAfter)} s` : ''} (${label}).`;
    case 'bad_request':
      return `${title} refused the request${suffix}`;
    case 'network':
      return `No answer through ${label}${suffix}`;
    default:
      return `${title} or its AI provider failed${suffix}`;
  }
}

export const hostAdapter: ProviderAdapter = {
  family: 'host',
  async step(req: StepRequest): Promise<StepResult> {
    const channel = hostAiChannel();
    const label = channel?.config.label || 'the host';
    if (!channel) throw new HostProviderError('forbidden', 'AI is turned off in the host page.', label);
    if (req.messages.length > MAX_HOST_MESSAGES) {
      throw new HostProviderError('bad_request', `This conversation is too long for ${label} (more than ${MAX_HOST_MESSAGES} messages). Start a New conversation; the drawing stays.`, label);
    }
    let answer;
    try {
      answer = await channel.request(hostRequest(req, channel.config.maxTokens), req.signal);
    } catch (error) {
      if (error instanceof HostAiCancelled) throw new ProviderError('aborted', 'Stopped.', label);
      if (error instanceof HostAiFailure) throw new HostProviderError(KINDS[error.error.kind] ?? 'server', hostErrorMessage(error.error, label), label);
      throw error;
    }
    if (answer.text) req.onText?.(answer.text);
    return {
      text: answer.text,
      toolCalls: answer.tool_calls.map((c) => ({ id: c.id, name: c.name, input: c.input })),
      stop: answer.stop,
      usage: { inputTokens: answer.usage.input_tokens, outputTokens: answer.usage.output_tokens },
    };
  },
  testKey(): Promise<string> {
    const channel = hostAiChannel();
    return channel ? Promise.resolve(`AI through ${channel.config.label}`) : Promise.reject(new HostProviderError('forbidden', 'AI is turned off in the host page.', 'The host'));
  },
};
