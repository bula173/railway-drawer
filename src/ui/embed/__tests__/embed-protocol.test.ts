import { describe, expect, it } from 'vitest';
import { embedOptionsAfterLoad, embedOptionsFromUrl, embedTexts, encodeEmbedEvent, parseEmbedAction } from '../embed-protocol';

/** ReqManTool's URL (view/src/components/drawio.ts editorParams). */
const REQMAN =
  '?embed=1&proto=json&spin=1&libraries=1&saveAndExit=1&noSaveBtn=0&noExitBtn=0&modified=unsavedChanges&lang=pl&ui=kennedy&stealth=1&lockdown=1&pwa=0&plugins=0';

describe('embed protocol: URL options', () => {
  it.each([
    ['ReqManTool', REQMAN, { lang: 'pl', saveButton: true, saveAndExitButton: true, exitButton: true }],
    ['defaults', '?embed=1&proto=json', { lang: 'en', saveButton: true, saveAndExitButton: false, exitButton: true }],
    ['noSaveBtn turns Save into Save and close', '?embed=1&noSaveBtn=1', { lang: 'en', saveButton: false, saveAndExitButton: true, exitButton: true }],
    ['noExitBtn', '?embed=1&noExitBtn=1&lang=en', { lang: 'en', saveButton: true, saveAndExitButton: false, exitButton: false }],
  ])('%s', (_name, search, expected) => {
    expect(embedOptionsFromUrl(search)).toEqual(expected);
  });

  it('a load action may change the buttons', () => {
    const options = embedOptionsFromUrl('?embed=1');
    expect(embedOptionsAfterLoad(options, { action: 'load', saveAndExit: '1', noExitBtn: 0 })).toEqual({
      lang: 'en',
      saveButton: true,
      saveAndExitButton: true,
      exitButton: true,
    });
    expect(embedOptionsAfterLoad(options, { action: 'load', noExitBtn: 1 }).exitButton).toBe(false);
    expect(embedOptionsAfterLoad(options, { action: 'load' })).toEqual(options);
  });
});

describe('embed protocol: messages', () => {
  it('parses the host actions ReqManTool sends', () => {
    expect(
      parseEmbedAction(JSON.stringify({ action: 'load', autosave: 0, saveAndExit: '1', modified: 'unsavedChanges', title: 'REQ-1', noExitBtn: 0, xml: '' }))
    ).toEqual({ action: 'load', xml: '', xmlpng: undefined, title: 'REQ-1', saveAndExit: '1', noSaveBtn: undefined, noExitBtn: 0 });
    expect(parseEmbedAction(JSON.stringify({ action: 'load', xmlpng: 'data:image/png;base64,AA' }))).toMatchObject({ xmlpng: 'data:image/png;base64,AA' });
    expect(
      parseEmbedAction(JSON.stringify({ action: 'export', format: 'xmlpng', xml: '<mxfile/>', spinKey: 'saving', scale: 1, border: 8, background: '#ffffff' }))
    ).toEqual({ action: 'export', format: 'xmlpng', xml: '<mxfile/>', spinKey: 'saving', scale: 1, border: 8, background: '#ffffff' });
    expect(parseEmbedAction(JSON.stringify({ action: 'status', message: 'Put into the text', modified: false }))).toEqual({
      action: 'status',
      message: 'Put into the text',
      modified: false,
    });
  });

  it.each([
    ['an object (not a JSON string)', { action: 'load' }],
    ['not JSON', '{oops'],
    ['an unknown action', JSON.stringify({ action: 'merge' })],
    ['an editor event', JSON.stringify({ event: 'init' })],
    ['a string that is no object', '"load"'],
  ])('ignores %s', (_name, data) => {
    expect(parseEmbedAction(data)).toBeNull();
  });

  it('events are JSON strings, as draw.io posts them', () => {
    expect(encodeEmbedEvent({ event: 'init' })).toBe('{"event":"init"}');
    expect(JSON.parse(encodeEmbedEvent({ event: 'save', xml: '<mxfile/>', exit: true }))).toEqual({ event: 'save', xml: '<mxfile/>', exit: true });
    expect(JSON.parse(encodeEmbedEvent({ event: 'exit', modified: false }))).toEqual({ event: 'exit', modified: false });
  });

  it('has the bar texts in both languages', () => {
    expect(embedTexts('pl').saveAndExit).toBe('Zapisz i zamknij');
    expect(embedTexts('en').saveAndExit).toBe('Save and close');
    expect(Object.keys(embedTexts('pl')).sort()).toEqual(Object.keys(embedTexts('en')).sort());
  });
});

describe('embed protocol: AI through the host', () => {
  const parse = (m: Record<string, unknown>) => parseEmbedAction(JSON.stringify(m));

  it('ai-config: available with provider, model, cap and label; anything else = no AI', () => {
    expect(parse({ action: 'ai-config', available: true, provider: 'anthropic', model: 'claude-opus-5-5', maxTokens: 8192, label: 'ALM OS' })).toEqual({
      action: 'ai-config', available: true, provider: 'anthropic', model: 'claude-opus-5-5', maxTokens: 8192, label: 'ALM OS',
    });
    expect(parse({ action: 'ai-config', available: true, maxTokens: -1 })).toEqual({ action: 'ai-config', available: true, provider: '', model: '', maxTokens: null, label: 'the host' });
    expect(parse({ action: 'ai-config', available: false, model: 'x' })).toEqual({ action: 'ai-config', available: false });
    expect(parse({ action: 'ai-config', available: 'yes' })).toEqual({ action: 'ai-config', available: false });
  });

  it('ai-response ok: the answer with defaults; a wrong shape becomes a server error', () => {
    expect(parse({ action: 'ai-response', id: 'ai-1', ok: true, result: { text: 'hi', tool_calls: [{ id: 'c', name: 'get_drawing', input: { a: 1 } }], stop: 'tool_use', usage: { input_tokens: 3, output_tokens: 4 }, model: 'm' } })).toEqual({
      action: 'ai-response', id: 'ai-1', ok: true,
      result: { text: 'hi', tool_calls: [{ id: 'c', name: 'get_drawing', input: { a: 1 } }], stop: 'tool_use', usage: { input_tokens: 3, output_tokens: 4 }, model: 'm' },
    });
    expect(parse({ action: 'ai-response', id: 'ai-2', ok: true, result: { stop: 'weird' } })).toEqual({
      action: 'ai-response', id: 'ai-2', ok: true, result: { text: '', tool_calls: [], stop: 'end', usage: { input_tokens: undefined, output_tokens: undefined }, model: '' },
    });
    expect(parse({ action: 'ai-response', id: 'ai-3', ok: true, result: { tool_calls: [{ name: 'no id' }] } })).toEqual({
      action: 'ai-response', id: 'ai-3', ok: false, error: { kind: 'server', message: 'The answer had an unexpected shape.' },
    });
    expect(parse({ action: 'ai-response', ok: true, result: {} })).toBeNull();
  });

  it('ai-response error: known kinds, retryAfter; an unknown kind is a server error', () => {
    expect(parse({ action: 'ai-response', id: 'a', ok: false, error: { kind: 'rate_limit', message: 'slow', retryAfter: 30 } })).toEqual({
      action: 'ai-response', id: 'a', ok: false, error: { kind: 'rate_limit', message: 'slow', retryAfter: 30 },
    });
    expect(parse({ action: 'ai-response', id: 'a', ok: false, error: { kind: 'teapot' } })).toEqual({ action: 'ai-response', id: 'a', ok: false, error: { kind: 'server', message: '' } });
  });

  it('ai-request / ai-cancel are JSON events', () => {
    const request = { system: 's', tools: [], messages: [{ role: 'user' as const, text: 'x' }] };
    expect(JSON.parse(encodeEmbedEvent({ event: 'ai-request', id: 'ai-1', request }))).toEqual({ event: 'ai-request', id: 'ai-1', request });
    expect(JSON.parse(encodeEmbedEvent({ event: 'ai-cancel', id: 'ai-1' }))).toEqual({ event: 'ai-cancel', id: 'ai-1' });
  });
});
