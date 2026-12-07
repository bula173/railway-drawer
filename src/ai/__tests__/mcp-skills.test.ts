/**
 * MCP prompts and resources (skills/): prompts/list, prompts/get, resources/list, resources/read and
 * the short instructions, over the remote endpoint (handleMcpRequest, as the Worker serves it) and
 * over the server the local stdio bridge runs (createRailwayMcpServer on an in-memory transport).
 */
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { JSONRPCMessage } from '@modelcontextprotocol/server';
import { describe, expect, it, vi } from 'vitest';
import { formatPairingToken, newPairingToken } from '../bridge/protocol';
import { handleMcpRequest } from '../mcp/http';
import { MCP_INSTRUCTIONS, createRailwayMcpServer } from '../mcp/mcp-server';
import { SKILL_NAMES } from '../skills';
import { RESOURCES } from '../skills/resources';

const token = formatPairingToken(newPairingToken());
type Rpc = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** Remote: one stateless JSON request per call. */
const remote: Rpc = async (method, params = {}) => {
  const res = await handleMcpRequest(
    new Request('https://example.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    vi.fn()
  );
  const text = await res.text();
  const data = text.startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data: ')) ?? 'data: {}').slice(6);
  return JSON.parse(data) as Record<string, unknown>;
};

/** Local: the same server factory as tools/mcp-local main.ts, after an initialize handshake. */
async function local(): Promise<{ rpc: Rpc; init: Record<string, unknown>; close: () => Promise<void> }> {
  const [client, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createRailwayMcpServer(async () => ({ ok: true, summary: '', result: {} }));
  await server.connect(serverSide);
  let id = 0;
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  client.onmessage = (m: JSONRPCMessage) => {
    const msg = m as Record<string, unknown>;
    if (typeof msg.id === 'number') pending.get(msg.id)?.(msg);
  };
  await client.start();
  const rpc: Rpc = (method, params = {}) =>
    new Promise((resolve) => {
      id += 1;
      pending.set(id, resolve);
      void client.send({ jsonrpc: '2.0', id, method, params } as JSONRPCMessage);
    });
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' } as JSONRPCMessage);
  return { rpc, init, close: () => server.close() };
}

async function checkPromptsAndResources(rpc: Rpc): Promise<void> {
  const prompts = ((await rpc('prompts/list')).result as { prompts: Array<{ name: string; arguments?: Array<{ name: string; required?: boolean }> }> }).prompts;
  expect(prompts.map((p) => p.name)).toEqual([...SKILL_NAMES]);
  const procedure = prompts.find((p) => p.name === 'subset026-procedure-scenario')!;
  expect(procedure.arguments).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'procedure', required: true })]));
  expect(prompts.find((p) => p.name === 'draw-station')!.arguments!.map((a) => a.name)).toEqual(['layout', 'tracks', 'km', 'direction']);

  const got = (await rpc('prompts/get', { name: 'draw-station', arguments: { tracks: '2', km: '10.0-12.0' } })).result as { messages: Array<{ role: string; content: { type: string; text: string } }> };
  expect(got.messages[0].role).toBe('user');
  expect(got.messages[0].content.text).toContain('- tracks: 2');
  expect(got.messages[0].content.text).toContain('apply_railway_script');
  expect(got.messages[0].content.text).toContain('check_layout');

  const missing = await rpc('prompts/get', { name: 'subset026-procedure-scenario', arguments: {} });
  expect(missing.error).toBeTruthy();

  const resources = ((await rpc('resources/list')).result as { resources: Array<{ uri: string; mimeType: string }> }).resources;
  expect(resources.map((r) => r.uri)).toEqual(RESOURCES.map((r) => r.uri));
  for (const r of RESOURCES) {
    const read = (await rpc('resources/read', { uri: r.uri })).result as { contents: Array<{ uri: string; text: string; mimeType: string }> };
    expect(read.contents[0]).toMatchObject({ uri: r.uri, mimeType: 'text/markdown' });
    expect(read.contents[0].text).toBe(r.text());
  }
}

describe('MCP prompts and resources', () => {
  it('remote endpoint (Worker): prompts/list, prompts/get, resources/list, resources/read', async () => {
    await checkPromptsAndResources(remote);
  });

  it('local server (stdio bridge factory): the same prompts and resources, short instructions', async () => {
    const l = await local();
    try {
      const result = l.init.result as { instructions: string; capabilities: Record<string, unknown> };
      expect(result.instructions).toBe(MCP_INSTRUCTIONS);
      expect(result.instructions.length).toBeLessThan(1500);
      expect(result.capabilities).toMatchObject({ prompts: expect.anything(), resources: expect.anything(), tools: expect.anything() });
      await checkPromptsAndResources(l.rpc);
    } finally {
      await l.close();
    }
  });
});
