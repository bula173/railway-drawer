/**
 * @file ai-providers.spec.ts
 * @brief The in-app chat with other API providers, end to end and offline (page.route mocks, no
 *        real key, no network): "Connect AI API" > OpenAI-compatible (custom base URL on localhost,
 *        allowed by the CSP) and Google Gemini. Each turn makes one tool call (apply_railway_script)
 *        that draws on the canvas, the tool result goes back in the provider's own format, and the
 *        model's final text is shown. Any port.
 */
import { test, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';

const KEY = 'e2e-fake-provider-key-0123456789';

const SCRIPT = `railwayScript: 1
name: AI line
tracks:
  - { id: T1, startKm: 0.000, endKm: 2.000 }
signals:
  - { id: S1, track: T1, at: 0.300, direction: nominal, type: main }
  - { id: S2, track: T1, at: 1.500, direction: nominal, type: main }
`;

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };

async function railwayObjects(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const registry = await import('/src/services/service-registry.ts' as string);
    const validation = await import('/src/railway/validation.ts' as string);
    const tab = registry.ServiceRegistry.getTabManager().getActiveTab();
    return validation
      .collectObjects(tab.graph.getDataModel())
      .map((o: { kind: { id: string }; id: string }) => `${o.kind.id}:${o.id}`)
      .sort();
  });
}

async function openApiGroup(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#graph-container').waitFor();
  await expect(async () => {
    await page.locator('[data-right-panel="ai"]').click();
    await expect(page.getByTestId('ai-panel')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const group = page.getByTestId('ai-api');
  if (!(await group.evaluate((d) => (d as HTMLDetailsElement).open))) await page.getByTestId('ai-api-summary').click();
  await expect(page.getByTestId('ai-provider')).toBeVisible();
}

const sse = (events: unknown[]): string => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');

/** Answers POSTs with the scripted SSE bodies (CORS preflight allowed), recording the JSON bodies. */
function scripted(bodies: string[], captured: Array<Record<string, unknown>>, headers: Array<Record<string, string>>) {
  return async (route: Route): Promise<void> => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (req.method() === 'GET') return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: '{"data":[{"id":"m"}],"models":[{"name":"models/m"}]}' });
    captured.push(req.postDataJSON() as Record<string, unknown>);
    headers.push(await req.allHeaders());
    const body = bodies.shift();
    if (body === undefined) return route.fulfill({ status: 500, headers: { ...CORS, 'content-type': 'application/json' }, body: '{"error":{"message":"no reply scripted"}}' });
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body });
  };
}

async function chat(page: Page, text: string): Promise<void> {
  await expect(page.getByTestId('ai-send')).toBeEnabled();
  await page.getByTestId('ai-input').fill(text);
  await page.getByTestId('ai-send').click();
}

test.describe('AI chat with other providers', () => {
  test('OpenAI-compatible server on localhost: one tool call end to end', async ({ page }) => {
    const captured: Array<Record<string, unknown>> = [];
    const headers: Array<Record<string, string>> = [];
    await page.route(
      'http://localhost:11434/**',
      scripted(
        [
          sse([
            { choices: [{ delta: { role: 'assistant', content: 'Drawing the line.' } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'apply_railway_script', arguments: '' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ script: SCRIPT }) } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
          ]) + 'data: [DONE]\n\n',
          sse([{ choices: [{ delta: { content: 'Done: T1 with S1 and S2.' }, finish_reason: 'stop' }] }]) + 'data: [DONE]\n\n',
        ],
        captured,
        headers
      )
    );
    await openApiGroup(page);
    await page.getByTestId('ai-provider').selectOption('custom');
    await expect(page.getByTestId('ai-base-url')).toHaveValue('http://localhost:11434/v1');
    await page.getByTestId('ai-model').fill('qwen2.5');
    await page.getByTestId('ai-model').dispatchEvent('change');
    // Test key (GET /models) works without a key on a local server
    await page.getByTestId('ai-key-test').click();
    await expect(page.getByTestId('ai-key-test-result')).toHaveAttribute('data-status', 'ok');
    await chat(page, 'Draw a line with two signals');
    const log = page.getByTestId('ai-log');
    await expect(log.locator('.rd-ai-tool[data-tool="apply_railway_script"]')).toHaveText('✓ Applied Railway Script: 1 track, 2 signals');
    await expect(log.locator('.rd-ai-assistant').last()).toHaveText('Done: T1 with S1 and S2.');
    expect(await railwayObjects(page)).toEqual(['signal:S1', 'signal:S2', 'track:T1']);
    expect(captured).toHaveLength(2);
    expect(captured[0]).toMatchObject({ model: 'qwen2.5', stream: true });
    expect(headers[0].authorization).toBeUndefined();
    const msgs = captured[1].messages as Array<{ role: string; tool_call_id?: string; content?: string }>;
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(msgs[3].tool_call_id).toBe('call_1');
    expect(JSON.parse(msgs[3].content!)).toMatchObject({ ok: true, applied: true });
  });

  test('Google Gemini: one tool call end to end, the key only in its header', async ({ page }) => {
    const captured: Array<Record<string, unknown>> = [];
    const headers: Array<Record<string, string>> = [];
    await page.route(
      'https://generativelanguage.googleapis.com/**',
      scripted(
        [
          sse([
            { candidates: [{ content: { role: 'model', parts: [{ text: 'Drawing the line.' }] } }] },
            { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'apply_railway_script', args: { script: SCRIPT } }, thoughtSignature: 'c2ln' }] }, finishReason: 'STOP' }] },
          ]),
          sse([{ candidates: [{ content: { role: 'model', parts: [{ text: 'Done: T1 with S1 and S2.' }] }, finishReason: 'STOP' }] }]),
        ],
        captured,
        headers
      )
    );
    await openApiGroup(page);
    await page.getByTestId('ai-provider').selectOption('gemini');
    await page.getByTestId('ai-key').fill(KEY);
    await page.getByTestId('ai-key-save').click();
    await expect(page.getByTestId('ai-key-status')).toHaveText('Key saved in this browser: e2e-fak…6789');
    await chat(page, 'Draw a line with two signals');
    const log = page.getByTestId('ai-log');
    await expect(log.locator('.rd-ai-tool[data-tool="apply_railway_script"]')).toHaveText('✓ Applied Railway Script: 1 track, 2 signals');
    await expect(log.locator('.rd-ai-assistant').last()).toHaveText('Done: T1 with S1 and S2.');
    expect(await railwayObjects(page)).toEqual(['signal:S1', 'signal:S2', 'track:T1']);
    expect(headers[0]['x-goog-api-key']).toBe(KEY);
    const contents = captured[1].contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[1].parts[1]).toMatchObject({ thoughtSignature: 'c2ln' });
    expect(contents[2].parts[0]).toMatchObject({ functionResponse: { name: 'apply_railway_script', response: { output: { ok: true, applied: true } } } });
  });
});
