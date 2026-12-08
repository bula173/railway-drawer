/**
 * @file mcp-server.ts
 * @brief The Railway Drawer MCP server (official SDK `@modelcontextprotocol/server`): the same
 *        tools as the in-app chat (tool-defs.ts), each input validated against its JSON Schema,
 *        executed by `execute` (remote: relayed to the paired browser tab by the Worker's Durable
 *        Object; local: by the Node server's bridge or its headless .drawio mode), plus the guided
 *        workflows as MCP prompts and the reference texts as MCP resources (skills/). Used by
 *        worker/index.ts and tools/mcp-local; never part of the browser bundle.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult, StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type { RelayCallResult } from '../bridge/relay';
import { checkInput } from '../schema-check';
import type { ToolSchema } from '../schema-check';
import { SKILLS, renderSkill } from '../skills';
import { RESOURCES } from '../skills/resources';
import { AI_TOOLS } from '../tool-defs';

export const MCP_SERVER_NAME = 'railway-drawer';

/** Tools that can remove the user's work (they offer dryRun or undo). */
const DESTRUCTIVE: ReadonlySet<string> = new Set(['delete_cells', 'apply_railway_script', 'pages', 'arrange_cells', 'update_uml_diagram']);
/** Tools whose repeated call with the same input changes nothing more. */
const IDEMPOTENT: ReadonlySet<string> = new Set(['apply_railway_script', 'place_on_track', 'update_uml_diagram']);

export type McpExecutor = (tool: string, input: Record<string, unknown>) => Promise<RelayCallResult>;

/** A JSON Schema as a Standard Schema (validation by schema-check.ts, JSON Schema advertised as is). */
export function jsonSchemaInput(schema: ToolSchema): StandardSchemaWithJSON<Record<string, unknown>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'railway-drawer',
      validate(value: unknown) {
        const problems = checkInput(value ?? {}, schema);
        if (problems.length === 0) return { value: (value ?? {}) as Record<string, unknown> };
        return { issues: problems.map((p) => ({ message: `${p.path || 'input'} ${p.message}`, path: p.path ? p.path.split(/[.[\]]+/).filter(Boolean) : [] })) };
      },
      jsonSchema: {
        input: () => schema,
        output: () => schema,
      },
    },
  } as StandardSchemaWithJSON<Record<string, unknown>>;
}

/** MCP result of a relayed call (text JSON, plus the PNG for png exports). */
export function toCallToolResult(r: RelayCallResult): CallToolResult {
  const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(r.result ?? null) }];
  if (r.image) content.push({ type: 'image', data: r.image.data, mimeType: r.image.mediaType });
  return { content, ...(r.ok ? {} : { isError: true }) };
}

export function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** Short server instructions (the details live in the prompts, the resources and the tool descriptions). */
export const MCP_INSTRUCTIONS = `Railway Drawer: a draw.io-compatible editor for railway and ERTMS/ETCS schematics, scenarios and UML. The tools act on the user's active diagram tab.
- Order of preference: templates (list_templates, insert_template) → Railway Script (apply_railway_script: semantic layout in km; the app does the geometry with the standard symbols) → library shapes (search_shapes, add_shapes) only for what the script cannot express. Never compute pixel positions for railway objects.
- Positions are km chainages; nominal direction = increasing km = left to right.
- Guided workflows: list the prompts (draw-station, draw-line-section, etcs-l2-section, build-scenario, etcs-train-movement-scenario, subset026-procedure-scenario, scenario-from-description, interlocking-review, uml-message-flow, pkp-numbering) or call get_skill {name}. Reference texts are resources (railway-drawer://docs/railway-script, symbols, glossary, etcs-glossary, lessons) or get_skill {resource}.
- Verify every drawing: check_drawing (data) + check_layout (overlaps, labels, off-page) + export_drawing {format: "png"} and look at the image.
- Limits per pairing: 300 tool calls/min over the local bridge, 60/min over the remote endpoint; a "rate-limited" error means wait a minute and retry.`;

/** Prompt arguments as a Standard Schema (string properties, as MCP prompt arguments are strings). */
function promptArgs(args: { name: string; description: string; required?: boolean }[]): StandardSchemaWithJSON<Record<string, unknown>> {
  return jsonSchemaInput({
    type: 'object',
    properties: Object.fromEntries(args.map((a) => [a.name, { type: 'string', maxLength: 500, description: a.description }])),
    required: args.filter((a) => a.required).map((a) => a.name),
  });
}

export function createRailwayMcpServer(execute: McpExecutor, version = '1'): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version }, { instructions: MCP_INSTRUCTIONS });
  for (const skill of SKILLS) {
    server.registerPrompt(skill.name, { title: skill.title, description: skill.description, argsSchema: promptArgs(skill.args) }, (args) => ({
      description: skill.description,
      messages: [{ role: 'user', content: { type: 'text', text: renderSkill(skill, args as Record<string, string | undefined>) } }],
    }));
  }
  for (const doc of RESOURCES) {
    server.registerResource(doc.id, doc.uri, { title: doc.title, description: doc.description, mimeType: 'text/markdown' }, (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: doc.text() }],
    }));
  }
  for (const def of AI_TOOLS) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: jsonSchemaInput(def.input_schema),
        annotations: {
          title: def.title,
          readOnlyHint: !def.mutating,
          destructiveHint: DESTRUCTIVE.has(def.name),
          idempotentHint: IDEMPOTENT.has(def.name),
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        try {
          return toCallToolResult(await execute(def.name, args));
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : String(error));
        }
      }
    );
  }
  return server;
}
