/**
 * The tools added for MCP clients, through the MCP JSON-RPC path the Worker's /mcp uses
 * (handleMcpRequest: tools/list, tools/call with the browser tab relay replaced by the real tool
 * executor on a test tab) and through the local server's headless .drawio mode.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDrawioFile } from '../../../tools/mcp-local/src/headless-core';
import { formatPairingToken, newPairingToken } from '../bridge/protocol';
import { handleMcpRequest } from '../mcp/http';
import { AI_TOOLS } from '../tool-defs';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';
import { LLM_STATION } from './script-tools.test';

const NEW_TOOLS = [
  'list_libraries',
  'list_library_shapes',
  'search_shapes',
  'add_shapes',
  'connect_cells',
  'update_cells',
  'arrange_cells',
  'place_on_track',
  'get_railway_script',
  'validate_railway_script',
  'describe_railway_script',
  'create_uml_diagram',
  'get_uml_source',
  'update_uml_diagram',
  'pages',
];

const token = formatPairingToken(newPairingToken());

async function rpc(body: unknown, relay: Parameters<typeof handleMcpRequest>[1]): Promise<Record<string, unknown>> {
  const res = await handleMcpRequest(
    new Request('https://example.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    relay
  );
  const text = await res.text();
  const data = text.startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data: ')) ?? 'data: {}').slice(6);
  return JSON.parse(data) as Record<string, unknown>;
}

let t: TestTarget | null = null;
let dir = '';
afterEach(() => {
  t?.destroy();
  t = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('new tools over the remote MCP endpoint', () => {
  it('tools/list advertises them with their schemas, descriptions with examples and annotations', async () => {
    const list = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, vi.fn());
    const tools = (list.result as { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, boolean> }> }).tools;
    expect(tools.map((x) => x.name)).toEqual(AI_TOOLS.map((x) => x.name));
    for (const name of NEW_TOOLS) {
      const tool = tools.find((x) => x.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.description, name).toMatch(/Example: \{|\(id from|topic:|Without id/);
    }
    // a sanity bound against accidental tool sprawl (no MCP client limit at this size); raise deliberately
    expect(tools.length).toBeLessThanOrEqual(64);
    expect(tools.find((x) => x.name === 'pages')!.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    expect(tools.find((x) => x.name === 'list_libraries')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find((x) => x.name === 'connect_cells')!.inputSchema).toMatchObject({ required: ['connections'] });
  });

  it('tools/call round trip: the relayed call runs the tool on the tab and returns its JSON', async () => {
    t = createTestTarget();
    const target = t;
    const relay = vi.fn(async (_session: string, _auth: string, tool: string, input: Record<string, unknown>) => {
      const out = await executeAiTool(target, tool, input);
      return { ok: out.ok, summary: out.summary, result: out.result };
    });
    const call = async (name: string, args: Record<string, unknown>): Promise<{ data: Record<string, unknown>; isError?: boolean }> => {
      const res = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }, relay);
      const result = res.result as { content: Array<{ text: string }>; isError?: boolean };
      const text = result.content[0].text;
      return { data: (text.startsWith('{') ? JSON.parse(text) : { error: text }) as Record<string, unknown>, isError: result.isError };
    };
    const applied = await call('apply_railway_script', { data: LLM_STATION });
    expect(applied.isError).toBeUndefined();
    expect(applied.data.ids).toMatchObject({ signal: ['A', 'B1', 'B2', 'C'] });
    const libs = await call('list_libraries', {});
    expect((libs.data.libraries as Array<{ id: string }>).map((l) => l.id)).toContain('rail-pl');
    const added = await call('add_shapes', { shapes: [{ key: 'ixl', shape: 'Rectangle', label: 'IXL', x: 0, y: 400 }, { key: 'rbc', shape: 'Rectangle', label: 'RBC', place: { rightOf: 'ixl' } }] });
    const [ixl, rbc] = (added.data.added as Array<{ id: string }>).map((a) => a.id);
    const conn = await call('connect_cells', { connections: [{ from: ixl, to: rbc, preset: 'bidirectional' }] });
    expect(conn.data.edges).toHaveLength(1);
    const uml = await call('create_uml_diagram', { plantuml: 'Train -> RBC: MA request\nRBC --> Train: MA' });
    expect(uml.data.kind).toBe('sequence');
    const invalid = await call('connect_cells', { connections: [{ from: ixl }] });
    expect(invalid.isError).toBe(true);
    expect(relay).toHaveBeenCalledTimes(5);
    const pages = await call('pages', { action: 'list' });
    expect(pages.isError).toBe(true);
  });
});

describe('new tools in the local server headless .drawio mode', () => {
  it('builds a station, places trackside items and a UML diagram; the file keeps them', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rd-mcp-tools-'));
    const path = join(dir, 'station.drawio');
    const publicDir = resolve(__dirname, '../../../public');
    const s = openDrawioFile(path, publicDir);
    expect((await s.execute('apply_railway_script', { data: LLM_STATION })).ok).toBe(true);
    const patched = await s.execute('apply_railway_script', { patch: { upsert: { signals: [{ id: 'C', at: 11.45 }] } } });
    expect(patched.ok).toBe(true);
    const placed = await s.execute('place_on_track', { items: [{ id: 'P1', type: 'platform', track: 'T2', from: 10.6, to: 11.0 }] });
    expect(placed.ok).toBe(true);
    const search = await s.execute('search_shapes', { query: 'tarcza manewrowa', library: 'rail-pl', limit: 1 });
    expect((((search.result as Record<string, unknown>)).results as Array<{ library: string }>)[0].library).toBe('rail-pl');
    expect((await s.execute('create_uml_diagram', { plantuml: 'IXL -> RBC: route set' })).ok).toBe(true);
    s.destroy();
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('rdAnchorId="P1"');
    expect(text).toContain('rdPlantUml');
    const again = openDrawioFile(path, publicDir);
    const script = await again.execute('get_railway_script', { format: 'json' });
    expect((((script.result as Record<string, unknown>)).data as { signals: Array<{ id: string; at: number }> }).signals.find((x) => x.id === 'C')!.at).toBe(11.45);
    const drawing = await again.execute('get_drawing', { includeScript: false });
    expect(((drawing.result as Record<string, unknown>)).trackside).toEqual([expect.objectContaining({ id: 'P1', type: 'platform' })]);
    const umls = await again.execute('get_uml_source', {});
    expect(((umls.result as Record<string, unknown>)).diagrams).toHaveLength(1);
    again.destroy();
  });
});
