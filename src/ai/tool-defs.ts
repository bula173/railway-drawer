/**
 * @file tool-defs.ts
 * @brief The AI tool set of Railway Drawer: names, descriptions and JSON Schemas of the tools that
 *        operate on the active diagram tab. Pure data (no DOM, no app imports): the in-app chat sends
 *        these to the Messages API, the Worker's remote MCP endpoint and the local MCP server list
 *        them to MCP clients, and every input is checked against `input_schema` (schema-check.ts)
 *        before a tool runs. Executors: tools.ts.
 */
import { RESOURCE_IDS, SKILL_NAMES } from './skills/names';
import type { ToolSchema } from './schema-check';

export interface AiToolDef {
  name: AiToolName;
  /** Short title for logs and MCP clients. */
  title: string;
  description: string;
  input_schema: ToolSchema;
  /** The tool changes the drawing (one undo step per call; previewed in "confirm" mode). */
  mutating: boolean;
}

export type AiToolName =
  | 'get_drawing'
  | 'apply_railway_script'
  | 'get_railway_script'
  | 'validate_railway_script'
  | 'describe_railway_script'
  | 'add_shapes'
  | 'search_shapes'
  | 'list_libraries'
  | 'list_library_shapes'
  | 'connect_cells'
  | 'update_cells'
  | 'arrange_cells'
  | 'place_on_track'
  | 'create_uml_diagram'
  | 'get_uml_source'
  | 'update_uml_diagram'
  | 'pages'
  | 'tabs'
  | 'delete_cells'
  | 'set_states'
  | 'routes'
  | 'list_templates'
  | 'describe_template'
  | 'insert_template'
  | 'check_drawing'
  | 'check_layout'
  | 'get_skill'
  | 'renumber_objects'
  | 'get_interlocking_table'
  | 'get_route_conflicts'
  | 'get_balise_data'
  | 'set_balise_packets'
  | 'recompute_balise_data'
  | 'export_drawing'
  | 'undo'
  | 'list_scenarios'
  | 'create_scenario'
  | 'update_scenario'
  | 'add_scenario_step'
  | 'update_scenario_step'
  | 'delete_scenario_step'
  | 'reorder_scenario_steps'
  | 'build_scenario'
  | 'view_scenario'
  | 'export_scenario'
  | 'simulate_train_run'
  | 'get_speed_profile'
  | 'suggest_next_objects'
  | 'apply_suggestion'
  | 'show_etcs_state'
  | 'set_title_block'
  | 'export_sheets'
  | 'generate_test_spec'
  | 'export_design_report'
  | 'list_comments'
  | 'add_comment'
  | 'set_review_status';

/** Railway object kinds of the catalogue (src/railway/catalogue.ts; a test keeps them equal). */
export const AI_KIND_IDS = ['signal', 'balise', 'baliseGroup', 'track', 'trackSection', 'points', 'levelCrossing', 'bufferStop', 'rbc', 'leu', 'axleCounter', 'insulatedJoint', 'train', 'route', 'border'] as const;

/** check_layout rules (layout-lint.ts LAYOUT_RULES; a test keeps them equal). */
export const LAYOUT_RULE_IDS = ['symbol-overlap', 'label-overlap', 'label-on-track', 'off-page', 'not-on-track', 'non-standard-size', 'edge-through-symbol', 'too-close', 'label-crossed', 'ma-label'] as const;

/** Largest Railway Script a tool accepts (characters). */
export const MAX_SCRIPT_CHARS = 200_000;
/** Most shapes / edges per add_shapes call. */
export const MAX_SHAPES = 60;
export const MAX_EDGES = 120;

const obj = (properties: Record<string, ToolSchema>, required: string[] = []): ToolSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const str = (description: string, maxLength = 200): ToolSchema => ({ type: 'string', description, maxLength });
/** Most steps per build_scenario call. */
export const MAX_SCENARIO_STEPS = 30;

/** Runtime states of a scenario step (same values as set_states). */
const TRAIN_DIRECTION: ToolSchema = {
  type: 'string',
  enum: ['nominal', 'reverse'],
  description: 'Trains: turn the train round where it stands (change of cab, reversing): the symbol is mirrored with its nose at the new front, the front becomes the old rear end (by the train length), its arrow flips, occupancy is kept. With at: turned first, then moved.',
};
const TRAIN_COUPLED_TO: ToolSchema = { type: 'string', maxLength: 80, description: 'Trains: id of the train it is coupled to (joining; one consist, not an overlap); "" uncouples (splitting).' };
const STEP_STATES: ToolSchema = {
  type: 'array',
  maxItems: 300,
  description: 'Object states of the step: [{id, state|aspect|position}] ("" = back to the default free/stop/normal); a train moves with {id: "TR1", at: 21.6, follow: true} (km of its front; track: "T2" onto a branch), turns round with {id: "TR1", direction: "reverse"}, couples with {id: "TR2", coupledTo: "TR1"}.',
  items: obj(
    {
      id: str('Railway object id, e.g. TC3, S2, W1.', 80),
      kind: { type: 'string', enum: [...AI_KIND_IDS], description: 'Kind when the id is ambiguous.' },
      state: str('State value or "".', 40),
      aspect: str('Signal aspect or "".', 40),
      position: str('Points position or "".', 40),
      at: { type: ['number', 'string'], maxLength: 20, description: 'Trains: new front km (moves the train; the Railway Script follows).' },
      track: str('Trains with at: the track the front is on after the move (onto a branch / siding over the points joining the tracks).', 80),
      follow: { type: 'boolean', description: 'Trains with at: drive the infrastructure (sections under the train occupied, left ones freed, passed signals to stop, routes in use / released, points run over to reverse). Recommended.' },
      direction: TRAIN_DIRECTION,
      coupledTo: TRAIN_COUPLED_TO,
    },
    ['id']
  ),
};
const STEP_ROUTES: ToolSchema = {
  type: 'array',
  maxItems: 30,
  description: 'Route actions run before `states`: set (sections reserved, points positioned, entry signal proceed; occupied sections stay occupied), occupy, release.',
  items: obj({ id: str('Route id, e.g. R1.', 80), action: { type: 'string', enum: ['set', 'occupy', 'release'] } }, ['id', 'action']),
};
const SCENARIO_REF = str('Scenario id or exact name.', 120);
const STEP_REF: ToolSchema = { type: ['integer', 'string'], description: 'Step number (1 = first), step id or step name.', minimum: 1, maxLength: 120 };
const STEP_UML = str('PlantUML source shown beside the drawing (usually a sequence diagram: @startuml … @enduml). Optional.', 20_000);
const STEP_TEXT = str('Markdown text of the step (explanation for the reader). Optional.', 20_000);
const num = (description: string): ToolSchema => ({ type: 'number', description, minimum: -1_000_000, maximum: 1_000_000 });
/** Connector presets of connect_cells (cell-tools.ts CONNECTOR_PRESETS; a test keeps them equal). */
export const CONNECTOR_PRESET_IDS = ['connector', 'orthogonal', 'rounded', 'straight', 'curved', 'dashed', 'line', 'bidirectional', 'track', 'radio', 'uml-message', 'uml-return', 'uml-async', 'uml-association', 'uml-dependency', 'uml-inheritance', 'uml-realization', 'uml-composition', 'uml-aggregation'] as const;
/** place_on_track item types (track-tools.ts TRACKSIDE_TYPES; a test keeps them equal). */
export const TRACKSIDE_TYPE_IDS = ['platform', 'kmPost', 'speedBoard', 'gradientBoard', 'bridge', 'tunnel', 'label', 'other'] as const;
const SCRIPT_PATCH: ToolSchema = obj(
  {
    upsert: { type: 'object', description: 'Lists of items merged by id: {"signals": [{"id": "S1", "at": 0.25}], "points": [...]}; a key set to null is removed.' },
    delete: { type: 'array', maxItems: 500, items: str('Object id ("S3") or "list:id" ("signals:S3").', 120) },
    name: str('New diagram name.', 200),
    page: { type: 'object', description: 'New page options {scale, laneSpacing, origin}.' },
  },
  []
);
const CONNECTION: ToolSchema = obj(
  {
    from: str('Cell id, railway object id, or a shape key of the same add_shapes call.', 80),
    to: str('Cell id, railway object id, or a shape key of the same add_shapes call.', 80),
    label: str('Connector text (optional).', 500),
    preset: { type: 'string', enum: [...CONNECTOR_PRESET_IDS], description: 'Style preset (default connector).' },
    style: str('Extra draw.io edge style keys (optional), e.g. "strokeColor=#d79b00;".', 400),
    fromPort: str('left|right|top|bottom|center or "x,y" fractions.', 40),
    toPort: str('left|right|top|bottom|center or "x,y" fractions.', 40),
    waypoints: { type: 'array', maxItems: 20, items: obj({ x: num('x'), y: num('y') }, ['x', 'y']), description: 'Bend points (drawing units).' },
  },
  ['from', 'to']
);
const TITLE_FIELD = (what: string): ToolSchema => str(what, 300);

export const AI_TOOLS: readonly AiToolDef[] = [
  {
    name: 'get_drawing',
    title: 'Read the drawing',
    description:
      'Reads the active tab: the railway layout as SEMANTIC data (its Railway Script: the stored one, or one generated from the drawing; YAML text, or a JSON object with scriptFormat "json"), railway object ids by kind, shapes placed along tracks (place_on_track), other cells with ids, labels, shapes and bounds, and the pages. Call this first; then change the layout with apply_railway_script (patch for small edits) and other cells with update_cells. Example: {"scriptFormat": "json", "maxCells": 40}',
    input_schema: obj({
      includeScript: { type: 'boolean', description: 'Include the Railway Script (default true).' },
      scriptFormat: { type: 'string', enum: ['yaml', 'json'], description: 'yaml = text (default), json = the script as a JSON object (`railwayScript.data`).' },
      maxCells: { type: 'integer', minimum: 0, maximum: 300, description: 'Most non-railway cells to list (default 80).' },
    }),
    mutating: false,
  },
  {
    name: 'apply_railway_script',
    title: 'Apply Railway Script',
    description:
      'THE way to draw or change a railway layout (tracks, points, signals, track sections, axle counters, joints, balise groups, level crossings, buffer stops, LEUs, RBCs, trains, routes, line speed / gradient): send semantic data, the app does the geometry with the ERTMS library symbols, in ONE undo step. Give exactly one of: script (complete YAML/JSON text), data (complete script as a JSON object; railwayScript: 1 is added), patch (changes to the current script: {"upsert": {"signals": [{"id": "S2", "at": 1.15}]}, "delete": ["S4"]}). km = kilometres (1.25 or "1+250"). Missing optional data gets defaults and comes back as warnings; with errors nothing changes and they come back with line:col. dryRun=true only validates. Result: object counts, ids by kind, warnings, check_drawing summary. Grammar and examples: describe_railway_script. Example: {"data": {"name": "Line", "tracks": [{"id": "T1", "startKm": 0, "endKm": 2}], "signals": [{"id": "S1", "track": "T1", "at": 0.2, "type": "main"}]}}',
    input_schema: obj({
      script: { type: 'string', minLength: 1, maxLength: MAX_SCRIPT_CHARS, description: 'The complete Railway Script text (YAML preferred).' },
      data: { type: 'object', description: 'The complete Railway Script as a JSON object: {name, tracks: [...], points: [...], signals: [...], sections: [...], baliseGroups: [...], routes: [...], ...}.' },
      patch: SCRIPT_PATCH,
      dryRun: { type: 'boolean', description: 'Validate only (what would be added / removed), draw nothing.' },
    }),
    mutating: true,
  },
  {
    name: 'get_railway_script',
    title: 'Get Railway Script',
    description:
      'The Railway Script of the active tab (stored, or generated from the drawing when the tab has none) as YAML text or as a JSON object (format "json"), with the object ids by kind, its errors and whether it is in sync with the drawing. Example: {"format": "json"}',
    input_schema: obj({ format: { type: 'string', enum: ['yaml', 'json'] } }),
    mutating: false,
  },
  {
    name: 'validate_railway_script',
    title: 'Validate Railway Script',
    description:
      'Checks a Railway Script without drawing anything: give exactly one of script (text), data (JSON object) or patch (applied to the current script, as in apply_railway_script). Returns valid, errors and warnings with line:col, the object ids, and which objects an apply would add / remove; returnScript=true also returns the resulting text. Example: {"patch": {"delete": ["S3"]}}',
    input_schema: obj({
      script: { type: 'string', minLength: 1, maxLength: MAX_SCRIPT_CHARS },
      data: { type: 'object' },
      patch: SCRIPT_PATCH,
      returnScript: { type: 'boolean' },
    }),
    mutating: false,
  },
  {
    name: 'describe_railway_script',
    title: 'Railway Script reference',
    description:
      'The Railway Script grammar for building layouts from semantic data: keys per list (catalogue fields with types and enums), units (km in kilometres, lengths in metres), defaults, the patch syntax and two worked examples (station with two points; ETCS Level 2 block with axle counters, sections, marker boards and balise groups). topic: all (default) | grammar | patch | examples.',
    input_schema: obj({ topic: { type: 'string', enum: ['all', 'grammar', 'patch', 'examples'] } }),
    mutating: false,
  },
  {
    name: 'list_libraries',
    title: 'List shape libraries',
    description:
      'The palette libraries of the Shapes tab with shape counts: railway (ertms = ERTMS/ETCS symbols, etcs-extra = ERTMS/ETCS extra boards/balises/RBC, rail-pl = Polish signalling PKP PLK semafory/tarcze/wskaźniki, track-layout = tracks, points 1:9/1:12, crossovers, platforms, km posts, speed/gradient boards), general draw.io palettes (general, misc, advanced, basic, arrows2, flowchart) and user libraries (user:<id>). includeDrawio=true adds the 500+ draw.io "More shapes" libraries (drawio:uml, drawio:bpmn, drawio:network…; query filters them). Next: list_library_shapes or search_shapes, then add_shapes with the shape id. Example: {"includeDrawio": true, "query": "uml"}',
    input_schema: obj({
      includeDrawio: { type: 'boolean', description: 'Also list the draw.io "More shapes" libraries (default false).' },
      query: str('Filter for the draw.io libraries, e.g. "uml", "network".', 80),
    }),
    mutating: false,
  },
  {
    name: 'list_library_shapes',
    title: 'List library shapes',
    description:
      'Shapes of ONE library (id from list_libraries), optionally filtered by words: id (use as add_shapes `shape`), title, width/height (palette size), standardSize (railway symbol size standard used on insert), kind (railway object kind: signal, balise, points…), ports ([x,y] connection points, fractions). Paged (offset/limit). Example: {"library": "rail-pl", "query": "semafor wjazdowy"}',
    input_schema: obj(
      {
        library: str('Library id, e.g. "ertms", "rail-pl", "track-layout", "general", "drawio:uml".', 120),
        query: str('Words to filter by (optional).', 120),
        offset: { type: 'integer', minimum: 0, maximum: 100_000 },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 60.' },
      },
      ['library']
    ),
    mutating: false,
  },
  {
    name: 'search_shapes',
    title: 'Search shapes',
    description:
      'Searches the palette libraries by words (title, tags; Polish words work for rail-pl, e.g. "tarcza manewrowa"). Each result: id (use as add_shapes `shape`), title, library, width/height, standardSize, kind (railway object kind), ports. library restricts the search; includeDrawio=true also searches the draw.io "More shapes" libraries. Example: {"query": "platform", "library": "track-layout"}',
    input_schema: obj(
      {
        query: str('Search words, e.g. "km post", "semafor", "cylinder", "actor".', 120),
        library: str('Library id to search in (optional), e.g. "track-layout" or "drawio:uml".', 120),
        includeDrawio: { type: 'boolean', description: 'Also search the draw.io "More shapes" libraries.' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      ['query']
    ),
    mutating: false,
  },
  {
    name: 'add_shapes',
    title: 'Add library shapes',
    description:
      'Adds ready-made library shapes (and optional connectors) in ONE undo step. NOT for railway layout (tracks, points, signals, sections, balise groups, routes: use apply_railway_script); for boards, platforms, km posts, legends, block diagrams, notes, UML boxes. `shape` (required): a shape id from search_shapes / list_library_shapes (preferred), an exact title ("Rectangle", "Platform"), search words, or a draw.io style ("shape=hexagon;"). Position: x/y (top-left, drawing units; the railway layout starts near x=40, y=80, lanes 80 apart, 0.5 units per metre) OR place {rightOf|leftOf|above|below: key or cell id or railway object id, gap (default 40)} OR place {park: true} (control boxes such as the Interlocking or an LEU: the row above the layout, right of the RBCs or centred over the line without one; a box asked above a signal near the page top goes there too, never under the track); neither = right of the previous shape of this call, or below the drawing. Railway symbols get the symbol size standard, their railway kind and a free object id (objectId sets one). Returns ids. Example: {"shapes": [{"key": "a", "shape": "Rectangle", "label": "Interlocking", "x": 40, "y": 400}, {"key": "b", "shape": "Rectangle", "label": "RBC", "place": {"rightOf": "a"}}], "edges": [{"from": "a", "to": "b", "preset": "bidirectional"}]}',
    input_schema: obj(
      {
        shapes: {
          type: 'array',
          maxItems: MAX_SHAPES,
          items: obj(
            {
              shape: str('Shape id, title, search words or draw.io style.', 400),
              key: str('Local name for place / edges of this call (optional).', 60),
              library: str('Library id to resolve titles / words in (optional).', 120),
              label: str('Text of the shape (optional).', 2000),
              x: num('Left (drawing units).'),
              y: num('Top (drawing units).'),
              place: obj({
                rightOf: str('Key, cell id or railway object id.', 80),
                leftOf: str('Key, cell id or railway object id.', 80),
                above: str('Key, cell id or railway object id.', 80),
                below: str('Key, cell id or railway object id.', 80),
                gap: { type: 'number', minimum: -1000, maximum: 5000, description: 'Distance (drawing units, default 40; park: from the last RBC, default 120).' },
                park: { type: 'boolean', description: 'true: the parking row above the layout (where the RBCs are), right of the last RBC, else centred over the tracks — for an Interlocking / LEU box, on L0 / L1 lines without an RBC too; never under the track or in the ETCS strip.' },
              }),
              width: { type: 'number', minimum: 1, maximum: 5000 },
              height: { type: 'number', minimum: 1, maximum: 5000 },
              style: str('Extra draw.io style keys, e.g. "fillColor=#fff2cc;strokeColor=#d6b656;" (optional).', 400),
              objectId: str('Railway object id for a railway symbol, e.g. "S7" (default: next free id).', 80),
            },
            ['shape']
          ),
        },
        edges: { type: 'array', maxItems: MAX_EDGES, items: CONNECTION, description: 'Connectors (same fields as connect_cells).' },
      },
      []
    ),
    mutating: true,
  },
  {
    name: 'connect_cells',
    title: 'Connect cells',
    description:
      'Draws connectors between existing cells (cell ids, railway object ids, or add_shapes keys are not kept between calls: use the returned ids) in ONE undo step. preset: ' +
      'connector (default, orthogonal with arrow), rounded, straight, curved, dashed, line (no arrow), bidirectional, track (a drawn track line; railway topology belongs in apply_railway_script), radio (dashed radio link from an RBC to a train: down from the RBC, across above the layout, down onto the train; follows the train when it moves), uml-message, uml-return, uml-async, uml-association, uml-dependency, uml-inheritance, uml-realization, uml-composition, uml-aggregation. fromPort/toPort: left|right|top|bottom|center or "x,y" fractions. Returns edge ids. Example: {"connections": [{"from": "4", "to": "7", "preset": "dashed", "label": "GSM-R", "fromPort": "right", "toPort": "left"}]}',
    input_schema: obj({ connections: { type: 'array', minItems: 1, maxItems: MAX_EDGES, items: CONNECTION } }, ['connections']),
    mutating: true,
  },
  {
    name: 'update_cells',
    title: 'Update cells',
    description:
      'Changes existing cells in ONE undo step: label, x/y (top-left) or dx/dy (move by), width/height, style (draw.io keys merged; "key=;" removes a key), data (attributes on the cell, e.g. {"rdSpeedLimit": "120"}; "" removes). id = cell id or railway object id. For railway objects drawn by the Railway Script change the script instead (apply_railway_script patch), or the next apply puts them back. Example: {"cells": [{"id": "12", "label": "RBC Warszawa", "style": "fillColor=#dae8fc;"}, {"id": "15", "dx": 40}]}',
    input_schema: obj(
      {
        cells: {
          type: 'array',
          minItems: 1,
          maxItems: 300,
          items: obj(
            {
              id: str('Cell id or railway object id.', 80),
              label: str('New text.', 2000),
              x: num('New left.'),
              y: num('New top.'),
              dx: num('Move right by.'),
              dy: num('Move down by.'),
              width: { type: 'number', minimum: 1, maximum: 5000 },
              height: { type: 'number', minimum: 1, maximum: 5000 },
              style: str('draw.io style keys to set, e.g. "strokeColor=#ff0000;dashed=1;".', 600),
              data: { type: 'object', description: 'Attributes to set on the cell value (strings; "" removes).' },
            },
            ['id']
          ),
        },
      },
      ['cells']
    ),
    mutating: true,
  },
  {
    name: 'arrange_cells',
    title: 'Arrange cells',
    description:
      'Arranges cells in ONE undo step. action: group (label?, border?) | ungroup | align (align: left|center|right|top|middle|bottom) | distribute (direction: horizontal|vertical, 3+ shapes, equal centre spacing) | row | column | grid (columns?) laid out in the given order from x/y (default: the first cell) with gap (default 40) | front | back (z-order). Returns the ids. Example: {"action": "row", "ids": ["4", "5", "6"], "gap": 60}',
    input_schema: obj(
      {
        action: { type: 'string', enum: ['group', 'ungroup', 'align', 'distribute', 'row', 'column', 'grid', 'front', 'back'] },
        ids: { type: 'array', minItems: 1, maxItems: 500, items: str('Cell id or railway object id.', 80) },
        align: { type: 'string', enum: ['left', 'center', 'right', 'top', 'middle', 'bottom'] },
        direction: { type: 'string', enum: ['horizontal', 'vertical'] },
        gap: { type: 'number', minimum: 0, maximum: 5000 },
        columns: { type: 'integer', minimum: 1, maximum: 100 },
        x: num('Start left (row/column/grid).'),
        y: num('Start top (row/column/grid).'),
        label: str('Group label.', 200),
        border: { type: 'number', minimum: 0, maximum: 500 },
      },
      ['action', 'ids']
    ),
    mutating: true,
  },
  {
    name: 'place_on_track',
    title: 'Place along a track',
    description:
      'Places trackside items that are not Railway Script objects at a km of a drawn track, from the Track layout library, in ONE undo step: platform (from/to km span, below the track by default), kmPost (at; label = chainage), speedBoard, gradientBoard, bridge, tunnel, label, other (any shape). id (required) identifies the item: placing the same id again replaces it; remove deletes by id. km = kilometres. get_drawing lists them as `trackside`. Example: {"items": [{"id": "P1", "type": "platform", "track": "T2", "from": 0.65, "to": 0.95, "label": "Peron 1"}, {"id": "KM1", "type": "kmPost", "track": "T1", "at": 1.0}]}',
    input_schema: obj({
      items: {
        type: 'array',
        maxItems: 200,
        items: obj(
          {
            id: str('Item id, e.g. "P1", "KM12".', 80),
            track: str('Track id of the Railway Script, e.g. "T1".', 80),
            type: { type: 'string', enum: [...TRACKSIDE_TYPE_IDS], description: 'Default other.' },
            at: { type: ['number', 'string'], description: 'km (point items), e.g. 1.25 or "1+250".', maxLength: 20 },
            from: { type: ['number', 'string'], description: 'Start km (spans: platforms, bridges, tunnels).', maxLength: 20 },
            to: { type: ['number', 'string'], description: 'End km.', maxLength: 20 },
            side: { type: 'string', enum: ['above', 'below'] },
            offset: { type: 'number', minimum: 0, maximum: 500, description: 'Distance from the track (drawing units; default: 10, or more to clear the signals and IDs standing beside the track there).' },
            label: str('Text (default: platform id, km post chainage).', 200),
            shape: str('Library shape id / title instead of the type default (search_shapes).', 200),
          },
          ['id', 'track']
        ),
      },
      remove: { type: 'array', maxItems: 200, items: str('Item id.', 80) },
    }),
    mutating: true,
  },
  {
    name: 'create_uml_diagram',
    title: 'Create UML diagram',
    description:
      'Draws a UML diagram from PlantUML text as EDITABLE shapes in a group (like the PlantUML panel; the source stays with the group, so the user can select it and edit the text in the PlantUML panel), in ONE undo step. kind: sequence | class | state | activity | component (default: detected from the text). page: name of a page to draw on (created and shown when missing; omit = the shown page). Position: x/y (top-left), default below the drawing. Returns the group id for get_uml_source / update_uml_diagram. Example: {"plantuml": "@startuml\\nparticipant Train\\nparticipant RBC\\nTrain -> RBC: MA request\\nRBC --> Train: MA\\n@enduml", "kind": "sequence", "page": "Sequence"}',
    input_schema: obj(
      {
        plantuml: str('PlantUML source (@startuml … @enduml optional).', 50_000),
        kind: { type: 'string', enum: ['sequence', 'class', 'state', 'activity', 'component'] },
        page: str('Page name to draw on (created when missing).', 120),
        name: str('Group label (default "<KIND> Diagram").', 120),
        x: num('Left.'),
        y: num('Top.'),
      },
      ['plantuml']
    ),
    mutating: true,
  },
  {
    name: 'get_uml_source',
    title: 'Get UML source',
    description: 'Without id: the UML diagrams (PlantUML groups) of the shown page with id, kind, name, line count. With id: the PlantUML source of that diagram. Example: {"id": "12"}',
    input_schema: obj({ id: str('Group id from create_uml_diagram or the list.', 80) }),
    mutating: false,
  },
  {
    name: 'update_uml_diagram',
    title: 'Update UML diagram',
    description: 'Replaces the PlantUML source of a UML diagram (group id) and redraws it in place, in ONE undo step (undo restores the shapes and the source). Example: {"id": "12", "plantuml": "@startuml\\nA -> B: hello\\n@enduml"}',
    input_schema: obj({ id: str('Group id.', 80), plantuml: str('New PlantUML source.', 50_000), kind: { type: 'string', enum: ['sequence', 'class', 'state', 'activity', 'component'] } }, ['id', 'plantuml']),
    mutating: true,
  },
  {
    name: 'pages',
    title: 'Pages',
    description:
      'Drawing pages of the active tab (View > Pages…). action: list | add (name, shown unless select=false) | rename (page, name) | select (page: show it; later tools act on it) | delete (page; dryRun=true first: cannot be undone). page = 1-based number or name; page 1 holds the Railway Script and scenarios and cannot be deleted. Page operations are not undo steps (showing a page clears the undo history, as in the app). Example: {"action": "add", "name": "Interlocking block diagram"}',
    input_schema: obj(
      {
        action: { type: 'string', enum: ['list', 'add', 'rename', 'select', 'delete'] },
        page: { type: ['integer', 'string'], minimum: 1, maxLength: 120, description: 'Page number (1 = first) or name.' },
        name: str('Page name (add / rename).', 120),
        select: { type: 'boolean', description: 'add: show the new page (default true).' },
        dryRun: { type: 'boolean', description: 'delete: report only.' },
      },
      ['action']
    ),
    mutating: true,
  },
  {
    name: 'tabs',
    title: 'Tabs',
    description:
      'Diagram tabs of the app (each tab is a project of its own; the ACTIVE tab is the target of every other tool). action: list | new (blank tab named `name`, made active: use one tab per procedure / scenario instead of reusing a template tab) | rename (tab, name; default the active tab: tab label and project / file name) | select (tab: make it active). tab = 1-based number, id or name. apply_railway_script on a fresh tab (nothing drawn, no script) names the tab after the script `name`, unless the tab was named here (new with name / rename): that name stays. Not undo steps. Example: {"action": "new", "name": "06 Shunting initiated by driver"}',
    input_schema: obj(
      {
        action: { type: 'string', enum: ['list', 'new', 'rename', 'select'] },
        tab: { type: ['integer', 'string'], minimum: 1, maxLength: 200, description: 'Tab number (1 = first), id or name.' },
        name: str('Tab name (new / rename).', 200),
      },
      ['action']
    ),
    mutating: true,
  },
  {
    name: 'delete_cells',
    title: 'Delete cells',
    description: 'Deletes cells by cell id or railway object id (e.g. "S1"), or everything with all=true, in ONE undo step. Railway objects owned by the Railway Script come back on the next apply unless removed from the script too.',
    input_schema: obj({
      ids: { type: 'array', maxItems: 500, items: str('Cell id or railway object id.', 80) },
      all: { type: 'boolean', description: 'Delete every cell of the tab (and clear its Railway Script).' },
    }),
    mutating: true,
  },
  {
    name: 'set_states',
    title: 'Set object states',
    description:
      'Sets runtime states (not infrastructure) in ONE undo step. state: sections/tracks/points/routes free|occupied|reserved|overlap|locked|disturbed, level crossings open|closed|disturbed, balises/LEUs/axle counters/joints free|disturbed. aspect: signals stop|proceed|caution|shunt|dark. position: points normal|reverse|moving|outOfControl. at: the new front km of a train — THE way to move a train between scenario steps (keeps every other state, unlike re-applying the Railway Script); track: the track of the new front (runs over the points joining the tracks, e.g. into a siding); follow=true: the train drives the infrastructure like a real one (sections under it occupied, sections it left freed, signals it passed back to stop, a set route whose entry it passed in use and released once its sections are free, the points it runs over to reverse; explicit states in the same call win), reported as result.follow; direction: "reverse" | "nominal" turns a train round where it stands (change of cab, reversing: the front becomes the old rear end, the label arrow and the symbol flip, occupancy kept; with at it turns first, then moves); coupledTo: the train it is coupled to (joining; "" splits; one label "TR1+TR2" on the lead); moving any vehicle of a coupled consist moves the whole consist (result.movedWithConsist). A value of "" resets that dimension; reset=true resets the listed objects; resetAll=true resets every object. Example: {"items": [{"id": "TR1", "at": 21.7, "track": "T2", "follow": true}]}',
    input_schema: obj({
      items: {
        type: 'array',
        maxItems: 300,
        items: obj(
          {
            id: str('Railway object id, e.g. TC2, S1, W1, R1.', 80),
            kind: { type: 'string', enum: [...AI_KIND_IDS], description: 'Kind when the id is ambiguous.' },
            state: str('State value or "".', 40),
            aspect: str('Signal aspect or "".', 40),
            position: str('Points position or "".', 40),
            at: { type: ['number', 'string'], maxLength: 20, description: 'Trains: new front km (moves the train).' },
            track: str('Trains with at: track of the new front (onto a branch / siding over the joining points).', 80),
            follow: { type: 'boolean', description: 'Trains with at: drive the infrastructure along the way (recommended).' },
            direction: TRAIN_DIRECTION,
            coupledTo: TRAIN_COUPLED_TO,
            reset: { type: 'boolean' },
          },
          ['id']
        ),
      },
      resetAll: { type: 'boolean' },
    }),
    mutating: true,
  },
  {
    name: 'routes',
    title: 'Routes',
    description:
      'Route operations on the drawn topology. list: routes with entry/exit, points, sections, conflicts. find: possible paths from signal `from` to signal `to` (in the signal direction). add: creates route `id` (default R<n>) along path index `path` (default 0) of find. set|occupy|release: sets the route (sections reserved, points positioned, entry signal proceed; a section a train occupies stays occupied, listed in keptOccupied), occupies or releases it (runtime states; release frees the route and its sections except those a train stands on: keptOccupied, e.g. End of Mission with the train parked). Routes can also be written in the Railway Script `routes` list.',
    input_schema: obj(
      {
        action: { type: 'string', enum: ['list', 'find', 'add', 'set', 'occupy', 'release'] },
        from: str('Entry signal id (find/add).', 80),
        to: str('Exit signal id (find/add).', 80),
        id: str('Route id (add/set/occupy/release).', 80),
        path: { type: 'integer', minimum: 0, maximum: 7 },
      },
      ['action']
    ),
    mutating: true,
  },
  {
    name: 'list_templates',
    title: 'Search templates',
    description:
      'Searches the diagram templates (built-in ERTMS/ETCS scenario layouts such as level transitions, station entry/exit routes, end of authority, temporary speed restrictions, section timers…, and the user\'s own templates) and ranks them for `query` (English or Polish words, e.g. "level transition L2", "wjazd na stację", "ograniczenie prędkości"). Each result: id, display name, original name, summary (topic, ETCS level, object counts with signal ids), size. Use this FIRST when asked to prepare or draw a layout or scenario.',
    input_schema: obj({ query: str('Search words (EN/PL); empty = all templates.', 200), limit: { type: 'integer', minimum: 1, maximum: 60, description: 'Most results (default 20).' } }),
    mutating: false,
  },
  {
    name: 'describe_template',
    title: 'Describe template',
    description:
      'Describes one template before or after inserting it: its railway objects as a Railway Script generated from the template drawing (ids, kinds, tracks, km), the object ids by kind and its other labels, so you can plan what to move, rename, add, remove or set.',
    input_schema: obj({ id: str('Template id (from list_templates) or exact name.', 120) }, ['id']),
    mutating: false,
  },
  {
    name: 'insert_template',
    title: 'Insert template',
    description:
      'Inserts a template. mode newTab (default where tabs exist): opens it as a NEW diagram tab, which becomes the active tab for all later tool calls; object ids stay as in the template. mode intoTab: inserts it into the active tab in ONE undo step, centred on `at` (default: the view centre); ids already used in the drawing are renumbered and returned in `renamed` (template id -> new id). Returns the object ids by kind.',
    input_schema: obj(
      {
        id: str('Template id (from list_templates) or exact name.', 120),
        mode: { type: 'string', enum: ['newTab', 'intoTab'] },
        at: obj({ x: num('Centre x.'), y: num('Centre y.') }, ['x', 'y']),
      },
      ['id']
    ),
    mutating: true,
  },
  {
    name: 'check_drawing',
    title: 'Run checks',
    description: 'Runs the railway data checks (duplicate/missing ids and references, balises without group, signals off track, km order, route endpoints/paths/points) and returns the issues.',
    input_schema: obj({}),
    mutating: false,
  },
  {
    name: 'check_layout',
    title: 'Check layout (visual)',
    description:
      'Visual quality check of the SHOWN page (what check_drawing cannot see): symbol-overlap (shapes on top of each other), label-overlap (a label covering another label or a symbol; a label inside or touching a railway symbol counts: a marker board on an axle counter ID, a balise group frame on a section ID), label-on-track (a label across a track line), off-page (negative coordinates), not-on-track (a signal / balise / axle counter far from its track), non-standard-size (railway symbol not in its standard box), edge-through-symbol (a connector crossing a shape that is not its end), too-close (two symbols of a kind on a track that read as one), label-crossed (a connector or drawn line, not a track, running through a label; a radio link coming down onto a train through a section / axle counter ID counts), ma-label (the show_etcs_state "MA →" text written beyond the SvL marker). Label boxes are estimated from the text and the label position. Run it with check_drawing after every larger change and fix what it reports (move / respace objects: km in the Railway Script, x/y or place for shapes; arrange_cells), then export_drawing png to look. Read-only. Example: {"skip": ["non-standard-size"]}',
    input_schema: obj({
      skip: { type: 'array', maxItems: LAYOUT_RULE_IDS.length, items: { type: 'string', enum: [...LAYOUT_RULE_IDS] }, description: 'Rules not to check.' },
      minSpacing: { type: 'number', minimum: 0, maximum: 200, description: 'too-close: minimum distance in drawing units (default 6).' },
      maxIssues: { type: 'integer', minimum: 1, maximum: 300, description: 'Most issues returned (default 80).' },
    }),
    mutating: false,
  },
  {
    name: 'get_skill',
    title: 'Get skill (guided workflow)',
    description:
      'Returns a guided workflow as Markdown: data checklist, steps with the exact tool sequence, conventions, a worked example (tool calls as JSON) and the verification (check_drawing + check_layout + export_drawing png). Skills: draw-station, draw-line-section, etcs-l2-section, build-scenario, etcs-train-movement-scenario, subset026-procedure-scenario, interlocking-review, uml-message-flow, pkp-numbering. resource returns a reference text instead (railway-script grammar, symbols, glossary, etcs-glossary = ETCS modes / levels / messages, lessons). Call it before a larger drawing or scenario task. Read-only. Example: {"name": "draw-station", "args": {"tracks": "2", "km": "10.0-12.0"}}',
    input_schema: obj({
      name: { type: 'string', enum: [...SKILL_NAMES], description: 'Skill name (omit with resource or to list the skills).' },
      args: { type: 'object', maxProperties: 8, additionalProperties: { type: 'string', maxLength: 300 }, description: 'Skill arguments (strings), e.g. {"procedure": "Start of Mission"}.' },
      resource: { type: 'string', enum: [...RESOURCE_IDS], description: 'Reference text instead of a skill.' },
    }),
    mutating: false,
  },
  {
    name: 'renumber_objects',
    title: 'Renumber objects',
    description:
      'Automatic numbering (Railway > Renumber Objects…): gives the objects of the chosen kinds new IDs in order along the line (km ascending = nominal direction, tie-break track lane top to bottom; or by x) by a convention per kind: template with {n} (number), {side} (direction token of signals / balise groups), {track}, routes also {entry}/{exit} (new signal IDs); start, step, digits (zero padded), prefix, suffix; parity oddNominal = PKP style (nominal direction odd numbers, reverse even), evenNominal the opposite; station = prefix of every new ID. Every reference follows (routes entry/exit/sections/points text, balise group refs, signal routes, axle counter sections). ONE undo step; the conventions are stored in the diagram. Locked objects keep their ID (keepLocked, default true); numbers taken by kept objects are skipped (skipTaken, default true). With conflicts (duplicate or invalid new IDs) nothing changes and the conflicting rows are returned. dryRun returns the plan only. Kinds not given use the diagram\'s stored conventions (defaults: signals S{n}, points W{n}, sections TC{n}, balise groups BG{n} on; axle counters AC{n}, joints J{n}, routes R{n} off).',
    input_schema: obj({
      kinds: obj(
        Object.fromEntries(
          ['signal', 'points', 'trackSection', 'baliseGroup', 'axleCounter', 'insulatedJoint', 'route'].map((k) => [
            k,
            obj({
              enabled: { type: 'boolean', description: 'Renumber this kind.' },
              template: str('e.g. S{n}, {side}{n}, W{n}, Zw{n}, TC{n}, {n}T, BG{n}, R{n}, {entry}-{exit}.', 40),
              start: { type: 'integer', minimum: 0, maximum: 999999 },
              step: { type: 'integer', minimum: 1, maximum: 1000 },
              digits: { type: 'integer', minimum: 0, maximum: 6, description: 'Minimum digits of {n} (zero padded).' },
              prefix: str('Text before the template.', 20),
              suffix: str('Text after the template.', 20),
              parity: { type: 'string', enum: ['none', 'oddNominal', 'evenNominal'], description: 'Direction parity (signals, balise groups).' },
              sideNominal: str('{side} of nominal objects (default N).', 10),
              sideReverse: str('{side} of reverse objects (default R).', 10),
            }),
          ])
        )
      ),
      order: { type: 'string', enum: ['km', 'x'] },
      station: str('Station prefix of every new ID, e.g. KR.', 20),
      scope: { type: 'string', enum: ['page', 'selection'], description: 'page (default) or the current selection.' },
      keepLocked: { type: 'boolean' },
      skipTaken: { type: 'boolean' },
      dryRun: { type: 'boolean', description: 'Only return the plan (nothing changes).' },
    }),
    mutating: true,
  },
  {
    name: 'get_interlocking_table',
    title: 'Interlocking table',
    description:
      'The interlocking table ("tablica zależności") of the drawn routes: per route entry/exit signal, points with position and facing/trailing role, track sections, overlap (+ its points and length in m), flank protection (points in a position or signals at stop), conflicting routes with codes (S shared section, O overlap, P points, F flank, D opposing direction) and the entry signal aspect. lang pl gives the PKP-style Polish text.',
    input_schema: obj({ lang: { type: 'string', enum: ['en', 'pl'] } }),
    mutating: false,
  },
  {
    name: 'get_route_conflicts',
    title: 'Route conflicts',
    description: 'Pairs of conflicting routes with the reason codes (S shared section, O overlap, P opposite points positions, F flank protection, D opposing directions) and details, plus the conflict matrix (route ids × route ids).',
    input_schema: obj({}),
    mutating: false,
  },
  {
    name: 'get_balise_data',
    title: 'Balise ETCS data',
    description:
      'ETCS data of the balise groups (docs: etcs-data.md). Without group: every group with NID_C / NID_BG / balises / orientation / km and its packet numbers. With group: its telegram header, packets ({nid, vars, auto, pig}; values physical: metres, km/h, s, ‰, special keywords like "inf"/"end"), telegram bits per balise and validation problems.',
    input_schema: obj({ group: str('Balise group id, e.g. BG1 (omit for all groups).', 80) }),
    mutating: false,
  },
  {
    name: 'set_balise_packets',
    title: 'Set balise packets',
    description:
      'Stores ETCS packets (and optionally header values) on a balise group, validated against the packet schema (SUBSET-026 v3.6.0: packets 5, 12, 21, 27, 41, 42 session management, 44, 46, 65, 66, 72, 79, 80 mode profile OS/SH/LS, 131 RBC transition order, 132, 136, 137, 138 reversing area, 139 reversing supervision; 255 is added automatically). Packet = {nid, vars, pig?}: vars hold Q_DIR (0 reverse, 1 nominal, 2 both), Q_SCALE (0 10 cm, 1 1 m, 2 10 m) and the variables by name with physical values; multi-iteration packets: the FIRST iteration flat in vars, the further ones as arrays under their key (5: links, 12: sections, 21/27: steps, 27 diff, 41/46: levels, 79: positions, 80: profiles), e.g. 80 = {Q_DIR:1, Q_SCALE:1, D_MAMODE, M_MAMODE, V_MAMODE, L_MAMODE, L_ACKMAMODE, Q_MAMODE, profiles: [{...second profile}]}; all iterations in the array (none flat) are accepted too: the first moves into vars (result.notes); NID_RADIO = up to 16 hex digits (padded with F). Missing variables that have a schema default take it. NID_C / NID_BG / N_TOTAL / N_PIG come from the drawing. mode replace (default) or append. Refused with the errors when invalid; one undo step. Use recompute_balise_data to fill distances from the drawing.',
    input_schema: obj(
      {
        group: str('Balise group id, e.g. BG1.', 80),
        mode: { type: 'string', enum: ['replace', 'append'] },
        header: obj({
          Q_UPDOWN: { type: 'integer', enum: [0, 1] },
          M_VERSION: { type: 'integer', enum: [16, 17, 32, 33] },
          Q_MEDIA: { type: 'integer', enum: [0, 1] },
          M_DUP: { type: 'integer', enum: [0, 1, 2] },
          M_MCOUNT: { type: ['integer', 'string'], description: '0-253, "all" (255) or "never" (254).' },
          Q_LINK: { type: 'integer', enum: [0, 1] },
        }),
        baliseHeaders: {
          type: 'array',
          maxItems: 8,
          description: 'Per-balise header values that differ: [{pig, M_DUP?, M_MCOUNT?}].',
          items: obj({ pig: { type: 'integer', minimum: 0, maximum: 7 }, M_DUP: { type: 'integer', enum: [0, 1, 2] }, M_MCOUNT: { type: ['integer', 'string'] } }, ['pig']),
        },
        packets: {
          type: 'array',
          maxItems: 40,
          items: obj(
            {
              nid: { type: 'integer', enum: [5, 12, 21, 27, 41, 42, 44, 46, 65, 66, 72, 79, 80, 131, 132, 136, 137, 138, 139] },
              vars: { type: 'object', description: 'Variables by name (physical values); the first iteration flat, further iterations as arrays of objects under their key.' },
              pig: { type: 'array', maxItems: 8, items: { type: 'integer', minimum: 0, maximum: 7 }, description: 'N_PIG of the balises carrying the packet (default all).' },
              auto: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 80 } },
            },
            ['nid', 'vars']
          ),
        },
      },
      ['group', 'packets']
    ),
    mutating: true,
  },
  {
    name: 'recompute_balise_data',
    title: 'Recompute balise data',
    description:
      'Computes packet values from the drawing (packet 5 D_LINK / NID_BG / Q_LINKORIENTATION to the groups ahead, 12 L_ENDSECTION to the end of authority and V_MAIN = lowest line speed (rdSpeedLimit) of the MA, never 0, 21 gradient from rdGradient, 27 static speed profile from rdSpeedLimit) for one group or all groups with ETCS data. create=[5, 21, 27] first adds those packets where a group has none (the fastest way to give fresh balise groups their data). Values set by hand are kept and reported as mismatches. apply=true stores the result (one undo step); otherwise the computed packets are returned only. Example: {"create": [5, 21, 27], "apply": true}',
    input_schema: obj({
      group: str('Balise group id (omit for all groups with ETCS data, or all groups with create).', 80),
      apply: { type: 'boolean' },
      create: { type: 'array', maxItems: 6, items: { type: 'integer', enum: [5, 12, 21, 27] }, description: 'Packets to create where a group lacks them, every value computed from the drawing (e.g. [5, 21, 27]).' },
    }),
    mutating: true,
  },
  {
    name: 'export_drawing',
    title: 'Export',
    description:
      'Exports the active tab. png: returns an image of the drawing (use it to LOOK at the result: overlapping labels, symbols, odd geometry; check_layout finds most of them as data). svg | drawio | railml | railway-script-yaml | railway-script-json: returns the text — the WHOLE file up to 600 000 characters; a longer one comes in parts: result.truncated=true with nextOffset, call again with offset=nextOffset (same format) until truncated is gone and join the texts in order (contentHash is the same in every part) to save a valid file. png/svg leave out the route overlay (thick arrows on the Routes layer) unless showRoutes=true. download=true also saves the file in the user\'s browser. Example: {"format": "png"}',
    input_schema: obj(
      {
        format: { type: 'string', enum: ['png', 'svg', 'drawio', 'railml', 'railway-script-yaml', 'railway-script-json'] },
        download: { type: 'boolean' },
        showRoutes: { type: 'boolean', description: 'png/svg: draw the route arrows too (default false).' },
        offset: { type: 'integer', minimum: 0, maximum: 100_000_000, description: 'Text formats: start of the part to return (result.nextOffset of the previous part; default 0).' },
        maxChars: { type: 'integer', minimum: 10_000, maximum: 600_000, description: 'Text formats: most characters of one part (default and maximum 600 000).' },
      },
      ['format']
    ),
    mutating: false,
  },
  {
    name: 'undo',
    title: 'Undo',
    description: 'Undoes the last `steps` edits of the active tab (default 1; each tool call that changed the drawing is one step).',
    input_schema: obj({ steps: { type: 'integer', minimum: 1, maximum: 20 } }),
    mutating: true,
  },
  {
    name: 'list_scenarios',
    title: 'List scenarios',
    description: 'Lists the scenarios of the active tab (right panel › Scenarios): ids, names, descriptions and steps (number, id, name, whether it has UML / text). includeContent=true also returns each step\'s PlantUML and Markdown text.',
    input_schema: obj({ scenario: SCENARIO_REF, includeContent: { type: 'boolean', description: 'Return the steps\' uml and text too.' } }),
    mutating: false,
  },
  {
    name: 'create_scenario',
    title: 'Create scenario',
    description: 'Creates an empty scenario in the active tab (then add steps with add_scenario_step). To create a scenario with all its steps at once use build_scenario.',
    input_schema: obj({ name: str('Scenario name.', 80), description: str('Short description (optional).', 200) }, ['name']),
    mutating: true,
  },
  {
    name: 'update_scenario',
    title: 'Update scenario',
    description: 'Renames a scenario, changes its description, or deletes it (delete=true) in ONE undo step.',
    input_schema: obj({ scenario: SCENARIO_REF, name: str('New name.', 80), description: str('New description.', 200), delete: { type: 'boolean' } }, ['scenario']),
    mutating: true,
  },
  {
    name: 'add_scenario_step',
    title: 'Add scenario step',
    description:
      'Adds a step to a scenario in ONE undo step: first resets all states if resetStates=true, runs the route actions and sets the object states on the drawing, then captures the whole drawing as the step snapshot (exactly like the panel\'s "+ Add step"). States are INCREMENTAL: the drawing keeps the states of earlier steps; list only what changes. Unknown ids change nothing and the error lists the valid ids. captureDrawing=false makes a text/UML-only step that reuses the previous step\'s drawing.',
    input_schema: obj(
      {
        scenario: SCENARIO_REF,
        name: str('Step name, e.g. "Train enters TC3".', 80),
        description: str('Short description (optional).', 200),
        uml: STEP_UML,
        text: STEP_TEXT,
        states: STEP_STATES,
        routes: STEP_ROUTES,
        resetStates: { type: 'boolean', description: 'Reset every object to free/stop/normal before this step\'s routes and states (makes the step absolute).' },
        captureDrawing: { type: 'boolean', description: 'Capture the drawing (default true).' },
        position: { type: 'integer', minimum: 1, maximum: 1000, description: 'Insert at this step number (default: at the end).' },
      },
      ['scenario', 'name']
    ),
    mutating: true,
  },
  {
    name: 'update_scenario_step',
    title: 'Update scenario step',
    description:
      'Changes a step in ONE undo step: name, description, uml, text; with states/routes/resetStates they are applied to the CURRENT drawing and the step\'s snapshot is replaced by it (recapture=true recaptures without changes). Note the current drawing may show another step\'s states.',
    input_schema: obj(
      {
        scenario: SCENARIO_REF,
        step: STEP_REF,
        name: str('New name.', 80),
        description: str('New description.', 200),
        uml: STEP_UML,
        text: STEP_TEXT,
        states: STEP_STATES,
        routes: STEP_ROUTES,
        resetStates: { type: 'boolean' },
        recapture: { type: 'boolean', description: 'Replace the step drawing with the current drawing.' },
      },
      ['scenario', 'step']
    ),
    mutating: true,
  },
  {
    name: 'delete_scenario_step',
    title: 'Delete scenario step',
    description: 'Deletes one step of a scenario in ONE undo step.',
    input_schema: obj({ scenario: SCENARIO_REF, step: STEP_REF }, ['scenario', 'step']),
    mutating: true,
  },
  {
    name: 'reorder_scenario_steps',
    title: 'Reorder scenario steps',
    description: 'Moves step `step` to position `to`, or puts all steps in `order` (every step number once, e.g. [2, 1, 3]), in ONE undo step.',
    input_schema: obj(
      {
        scenario: SCENARIO_REF,
        step: STEP_REF,
        to: { type: 'integer', minimum: 1, maximum: 1000 },
        order: { type: 'array', maxItems: 1000, items: { type: 'integer', minimum: 1, maximum: 1000 } },
      },
      ['scenario']
    ),
    mutating: true,
  },
  {
    name: 'build_scenario',
    title: 'Build scenario',
    description:
      'Creates a scenario with all its steps in ONE call and ONE undo step. For each step in order: optional reset, route actions, object states, then the drawing is captured as that step. Semantics: steps are INCREMENTAL (cumulative) — each step starts from the previous step\'s drawing and changes only what it lists ("" = back to default); resetStates (top level, default true) resets every object to free/stop/normal before step 1, so the scenario starts from the drawing as drawn; resetStates on a step resets before that step (an absolute step). restoreDrawing=true puts the object states back afterwards (default: the drawing shows the last step). All ids are checked first: an unknown id changes nothing and the error lists the valid ids.',
    input_schema: obj(
      {
        name: str('Scenario name.', 80),
        description: str('Short description.', 200),
        resetStates: { type: 'boolean', description: 'Reset all states before step 1 (default true).' },
        restoreDrawing: { type: 'boolean', description: 'Put the object states back after capturing (default false).' },
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_SCENARIO_STEPS,
          items: obj(
            {
              name: str('Step name.', 80),
              description: str('Short description (optional).', 200),
              uml: STEP_UML,
              text: STEP_TEXT,
              states: STEP_STATES,
              routes: STEP_ROUTES,
              resetStates: { type: 'boolean', description: 'Reset every object before this step.' },
            },
            ['name']
          ),
        },
      },
      ['name', 'steps']
    ),
    mutating: true,
  },
  {
    name: 'view_scenario',
    title: 'Show scenario',
    description: 'Opens the read-only scenario view for the user at a step (default 1): drawing, UML and text of the step with Prev/Next. Does not change anything.',
    input_schema: obj({ scenario: SCENARIO_REF, step: STEP_REF }, ['scenario']),
    mutating: false,
  },
  {
    name: 'export_scenario',
    title: 'Export scenario',
    description:
      'Exports a scenario as a document and saves it in the user\'s browser: pdf (A4, one page per step), slides (HTML slideshow) or html (one page). showChanges highlights the changes between steps. MCP clients: returnContent=true also returns the document in `content` (html / slides: utf-8 text in data, pdf: base64 in data, with mimeType and bytes; documents over 1.5 M characters come back with `omitted` instead). Example: {"scenario": "SoM L2", "format": "html", "returnContent": true}',
    input_schema: obj(
      {
        scenario: SCENARIO_REF,
        format: { type: 'string', enum: ['pdf', 'slides', 'html'] },
        orientation: { type: 'string', enum: ['portrait', 'landscape'] },
        showChanges: { type: 'boolean' },
        returnContent: { type: 'boolean', description: 'Also return the document (text or base64) in the result (default false: only downloaded in the browser).' },
      },
      ['format']
    ),
    mutating: false,
  },
  {
    name: 'simulate_train_run',
    title: 'Simulate train run',
    description:
      'Simulates a train running over a route or a chain of consecutive routes (each starts at the previous exit signal) of the active tab, in metres from the tracks\' length/km (drawing units where unknown: approximate, with a warning). Returns the event list in time order: routes set at t=0 (sections reserved, points positioned and locked, overlap of the last route, entry signal proceed), departure after setupS, each entry signal back to stop when the head passes it, each section/points occupied when the head enters and freed when the tail clears it (sequential release; routes released with their last section), arrival at the exit signal, overlap released overlapReleaseS after the stop. Each event has t (s), headM, km (when known) and speedKmh. The drawing is not changed. createScenario=true also adds a scenario with one step per moment (drawing snapshot with the states and the train, Markdown text with time/position/speed, PlantUML sequence Interlocking/RBC/Train with MA request/grant for ETCS level 2) in ONE undo step; use view_scenario to show it.',
    input_schema: obj(
      {
        routes: { type: 'array', minItems: 1, maxItems: 20, items: str('Route id, e.g. R1.', 80), description: 'Route ids in travel order (one route or consecutive routes).' },
        train: str('Id of an existing train (e.g. TR1); omitted: a new train is drawn in the scenario steps.', 80),
        speedKmh: { type: 'number', minimum: 1, maximum: 600, description: 'Speed in km/h.' },
        lengthM: { type: 'number', minimum: 0, maximum: 5000, description: 'Train length in metres.' },
        useSpeedLimits: { type: 'boolean', description: 'Slow down to the rdSpeedLimit (km/h) of sections/tracks under the train (default false).' },
        dwellS: { type: 'number', minimum: 0, maximum: 3600, description: 'Dwell at the exit signal after the stop (s, default 0).' },
        overlapReleaseS: { type: 'number', minimum: 0, maximum: 3600, description: 'Overlap release timer after the stop (s, default 30).' },
        setupS: { type: 'number', minimum: 0, maximum: 600, description: 'Time from the route set to the departure (s, default 5).' },
        createScenario: { type: 'boolean', description: 'Also create a scenario from the run (default false).' },
        scenarioName: str('Name of the created scenario (default "Train run <routes>").', 80),
        uml: { type: 'boolean', description: 'Add the PlantUML sequence to each scenario step (default true).' },
      },
      ['routes', 'speedKmh', 'lengthM']
    ),
    mutating: true,
  },
  {
    name: 'get_speed_profile',
    title: 'Get speed profile',
    description:
      'Speed profile of a route, a chain of consecutive routes or the track between two signals (from/to) of the active tab, in metres from the first entry signal: static speed profile steps (rdSpeedLimit on points/sections/tracks, ETCS packet 27 where a balise group on the path has one for the travel direction), gradient steps (rdGradient, packet 21; + = uphill in the travel direction), markers (signals, balise groups, points, EoA, SvL = end of the overlap) with km, and SIMPLIFIED ETCS-like braking curves (not a certified SUBSET-026 3.13 implementation) for a train (preset etcs | passenger | freight, or values; default: the train stored in the diagram, else etcs): key points (indication / permitted / SBI / EBI start at line speed, EB stopping distance, release speed vs overlap) and warnings (indication point before the previous signal, overlap too short for the release speed, cannot stop before the SvL at line speed, missing data). curvePoints > 0 also returns that many sampled curve points. Read-only.',
    input_schema: obj({
      routes: { type: 'array', maxItems: 20, items: str('Route id, e.g. R1.', 80), description: 'Route ids in travel order (one route or consecutive routes).' },
      from: str('Start signal id (when no routes are given).', 80),
      to: str('End signal id (when no routes are given).', 80),
      train: obj({
        preset: { type: 'string', enum: ['etcs', 'passenger', 'freight'], description: 'Train preset (the other fields override it).' },
        vMaxKmh: { type: 'number', minimum: 5, maximum: 500, description: 'Max train speed km/h.' },
        brakeModel: { type: 'string', enum: ['decel', 'lambda'], description: 'Constant A_brake or brake percentage λ.' },
        aBrake: { type: 'number', minimum: 0.1, maximum: 3, description: 'Emergency deceleration m/s² (decel model).' },
        lambda: { type: 'number', minimum: 10, maximum: 250, description: 'Brake percentage % (lambda model).' },
        serviceRatio: { type: 'number', minimum: 0.3, maximum: 1, description: 'Service / emergency deceleration.' },
        tTraction: { type: 'number', minimum: 0, maximum: 30, description: 'T_traction s.' },
        tBe: { type: 'number', minimum: 0, maximum: 60, description: 'T_be s.' },
        tBs: { type: 'number', minimum: 0, maximum: 60, description: 'T_bs s.' },
        tDriver: { type: 'number', minimum: 0, maximum: 30, description: 'T_driver s.' },
        releaseKmh: { type: 'number', minimum: 0, maximum: 60, description: 'Release speed km/h (0 none).' },
        gradientCorrection: { type: 'boolean', description: 'Correct the deceleration by the gradient (default true).' },
      }),
      curvePoints: { type: 'integer', minimum: 0, maximum: 200, description: 'Number of sampled curve points to return (default 0).' },
    }),
    mutating: false,
  },
  {
    name: 'suggest_next_objects',
    title: 'Suggest next objects',
    description:
      'The smart suggestions of the editor (the bar shown when hovering a railway object): what can be created next from a cell (signal: next signal / route from here / overlap / balise group in rear / marker board / TC joint; balise group: train before it, linked BG; train: MA curve with simplified braking curves, position confidence; points: protecting signal, route via, crossover partner; track section: occupy/free, axle counters at its ends) or at a km of a track (balise group, train, signal, TC joint, axle counter, points, km post, speed board, marker board, buffer stop at a free end, platform; side = the travel direction: below/nominal, above/reverse). Objects are placed by topology and km with standard symbol sizes, rd data and IDs from the diagram numbering conventions. Returns [{id, label, description, creates}]; apply one with apply_suggestion. Read-only. Example: {"cellId": "S1"} or {"trackId": "T1", "km": 1.25, "side": "below"}',
    input_schema: obj({
      cellId: str('Cell id or railway object id (e.g. "S1", "BG2", "TR1", "W1").', 80),
      trackId: str('Track id (with km) for suggestions at a point of the track.', 80),
      km: { type: 'number', description: 'km on the track (with trackId).' },
      side: { type: 'string', enum: ['below', 'above'], description: 'With trackId + km: below = nominal direction (default), above = reverse.' },
    }),
    mutating: false,
  },
  {
    name: 'apply_suggestion',
    title: 'Apply suggestion',
    description:
      'Applies a suggestion id returned by suggest_next_objects on the current drawing (computed again: the same smart placement as the editor bar), as ONE undoable edit; returns the created / changed objects. Suggestions that open a dialog in the app are not applied (use get_speed_profile, simulate_train_run, set_balise_packets).',
    input_schema: obj({ suggestionId: str('A suggestion id from suggest_next_objects, e.g. "next-signal:cell=12".', 200) }, ['suggestionId']),
    mutating: true,
  },
  {
    name: 'show_etcs_state',
    title: 'Show ETCS on-board state',
    description:
      'Draws what the ETCS on-board knows at one moment as an overlay strip UNDER the layout, x-aligned with the km (its own layer, so a scenario step captures it; calling again replaces it, clear=true removes it; ONE undo step): the train front with its position CONFIDENCE interval (min/max safe front = locAccuracyM + odometryPercent × distance since the last relevant balise group LRBG, which resets when the train passes a group; default nearest group in rear), the MOVEMENT AUTHORITY arrow to the EoA with EoA and SvL markers (routes of the MA, or eoa signal), a DMI-like box (mode, level — default the level of the Railway Script borders at the front —, speed / permitted speed, message, radio sessions) and a speed-distance CHART (MRSP, permitted, SBI, EBI, EBD of the simplified braking model, km axis; chart=false omits it) drawn FROM THE TRAIN FRONT to the SvL (result.chart.fromKm; the part of the MA already run is not drawn; no chart when the front is at or beyond the SvL). SvL = EoA + overlapM. The overlay is DYNAMIC: its input is kept on the layer, and when the train (or one of `trains`) moves — set_states, a drag in the editor — the overlay is drawn again at the new front in the same undo step (the given frontKm / lastBalise of the moved train are dropped; routes / eoa, mode, speed stay); a new call with other routes / eoa lengthens, shortens or replaces the MA. Its cells keep their ids from call to call (rd-etcs-overlay-<role>: front, ma-arrow, eoa, svl, dmi, curve-permitted, …), so the scenario view glides the front, MA and curves from step to step. Also: level / RBC / NTC borders of the track, levelTransition (acknowledgement window L_ACKLEVELTR in rear of a level border), modeProfile (OS / SH / LS with acknowledgement window, RV reversing area with D_REVERSE), srDistanceM, markers (trip / override / stop), other trains (trains: SL / NL / PS / joining), radio session per RBC (radio). Mode ceilings: the chart (MRSP and curves) and V perm respect the own mode (SR / SH / OS / LS / RV) and the speed of the profile; result.overspeed + a warning when speedKmh > permitted. The LRBG of a train on a branch / siding is found on the track it came from (over the points). Overlay texts that would collide are moved to free staggered rows automatically (result.labelsMoved): check_layout reports 0 for the strip. Move the train first with set_states {id, at, follow: true} (or the step states), then call this, then add_scenario_step. Example: {"train": "TR1", "routes": ["R1"], "mode": "FS", "level": "2", "speedKmh": 100, "message": "MA received (M3)"}',
    input_schema: obj(
      {
        train: str('Train id (Railway Script trains), e.g. TR1.', 80),
        routes: { type: 'array', maxItems: 20, items: str('Route id.', 80), description: 'Routes of the movement authority in travel order (EoA = exit of the last). Omit for no MA (SB, SR, SH...).' },
        eoa: str('EoA signal / marker board id when no routes are given, or "next" = the next signal / marker board ahead of the front facing the train (no route needed).', 80),
        from: str('Start signal of the MA path when eoa is given (default: the signal in rear of the front).', 80),
        overlapM: { type: 'number', minimum: 0, maximum: 2000, description: 'SvL = EoA + overlapM (default: the rule settings minimum overlap, else 50 m).' },
        modeProfile: obj(
          {
            mode: { type: 'string', enum: ['OS', 'SH', 'LS', 'RV'], description: 'OS / SH / LS: packet 80 mode profile; RV: the reversing area (P138 / P139; start, length, V_REVERSE and D_REVERSE default from the balise group that carries them).' },
            startKm: { type: 'number', minimum: -100000, maximum: 100000, description: 'Start km (default: the from signal, RV: D_STARTREVERSE from its group, else the EoA).' },
            from: str('Signal / marker board where the profile starts.', 80),
            lengthM: { type: 'number', minimum: 0, maximum: 100000, description: 'Length (default 300 m).' },
            ackM: { type: 'number', minimum: 0, maximum: 5000, description: 'Acknowledgement window in rear of the start (L_ACKMAMODE).' },
            speedKmh: { type: 'number', minimum: 0, maximum: 600, description: 'V_MAMODE / V_REVERSE (default: the national value V_NVONSIGHT 30, V_NVSHUNT 30, V_NVLIMSUPERV 100 or nationalValues; RV: packet 139). The chart and V perm are limited to it inside the profile; RV only when the own mode is RV (otherwise information only), LS draws the LS ceiling over the MRSP without target curves.' },
            maxDistanceM: { type: 'number', minimum: 0, maximum: 100000, description: 'RV: D_REVERSE, the most the train may run in reverse, drawn back from the front (default: packet 139).' },
          },
          ['mode']
        ),
        levelTransition: {
          type: ['boolean', 'object'],
          description: 'Level transition ahead with its acknowledgement window (like the mode profile\'s): true = the next level / NTC border ahead of the front; or {border, km, ackM (L_ACKLEVELTR, default from packet 41 on the track, else from the levelAnnouncement border), to}.',
          properties: {
            border: str('Border id (Railway Script borders).', 80),
            km: { type: 'number', minimum: -100000, maximum: 100000 },
            ackM: { type: 'number', minimum: 0, maximum: 10000, description: 'L_ACKLEVELTR (m).' },
            to: str('Level entered, e.g. 2 or NTC.', 20),
          },
          additionalProperties: false,
        },
        srDistanceM: { type: 'number', minimum: 0, maximum: 100000, description: 'SR: the distance the train may run in Staff Responsible (D_NVSTFF or M2 / packet 13), drawn from the front.' },
        markers: {
          type: 'array',
          maxItems: 10,
          description: 'Points to mark on the strip: trip (e.g. passing the EoA / a stop marker), override, stop, info.',
          items: obj({ kind: { type: 'string', enum: ['trip', 'override', 'stop', 'info'] }, km: { type: 'number', minimum: -100000, maximum: 100000 }, at: str('Object id instead of km (signal, balise group...).', 80), label: str('Text.', 80) }),
        },
        trains: {
          type: 'array',
          maxItems: 6,
          description: 'Other trains on the track to show with their mode (sleeping SL, non-leading NL, passive shunting PS, joining partner, train ahead).',
          items: obj({ train: str('Train id.', 80), mode: str('Mode, e.g. SL.', 10), label: str('Text.', 80), frontKm: { type: 'number', minimum: -100000, maximum: 100000 } }, ['train']),
        },
        radio: {
          type: 'array',
          maxItems: 4,
          description: 'Radio session per RBC at this moment: the radio links (preset radio) of the train are restyled (open = drawn, closed / none = grey, establishing = dotted) and the DMI box names the state.',
          items: obj({ rbc: str('RBC id (default: every radio link of the train).', 80), session: { type: 'string', enum: ['open', 'establishing', 'closed', 'none'] } }, ['session']),
        },
        frontKm: { type: 'number', minimum: -100000, maximum: 100000, description: 'Front km to show (default: the train\'s at).' },
        lastBalise: str('LRBG id (default: nearest balise group in rear of the front on its track; after a change of orientation (step direction) the nearest one ahead of the new front until it passes one).', 80),
        locAccuracyM: { type: 'number', minimum: 0, maximum: 100, description: 'Balise location accuracy Q_LOCACC in m (default 5).' },
        odometryPercent: { type: 'number', minimum: 0, maximum: 50, description: 'Odometry error in % of the distance since the LRBG (default 5).' },
        confidence: { type: 'boolean', description: 'Show the confidence interval (default true; false e.g. for an invalid / unknown position).' },
        mode: { type: 'string', enum: ['FS', 'LS', 'OS', 'SR', 'SH', 'UN', 'PS', 'SL', 'SB', 'TR', 'PT', 'SF', 'IS', 'NP', 'NL', 'SN', 'RV', 'AD', 'SM'], description: 'ETCS mode shown on the DMI box.' },
        level: { type: 'string', enum: ['0', '1', '2', '3', 'NTC'], description: 'ETCS level (default: the train\'s etcsLevel).' },
        speedKmh: { type: 'number', minimum: 0, maximum: 600 },
        permittedKmh: { type: 'number', minimum: 0, maximum: 600, description: 'Permitted speed (default: the permitted curve of the MA at the front, limited by the mode ceiling: SR V_NVSTFF 40, SH V_NVSHUNT 30, OS V_NVONSIGHT 30, LS V_NVLIMSUPERV 100, RV V_REVERSE of packet 139; nationalValues override). speedKmh above it is reported as overspeed.' },
        nationalValues: {
          ...obj(
          {
            V_NVSHUNT: { type: 'number', minimum: 0, maximum: 600 },
            V_NVSTFF: { type: 'number', minimum: 0, maximum: 600 },
            V_NVONSIGHT: { type: 'number', minimum: 0, maximum: 600 },
            V_NVLIMSUPERV: { type: 'number', minimum: 0, maximum: 600 },
          },
          ),
          description: 'National values (packet 3) for the mode ceilings in km/h when they differ from the defaults (30 / 40 / 30 / 100).',
        },
        message: str('One line for the DMI box, e.g. "Level transition order L2 received (M33 / P41)".', 200),
        chart: { type: 'boolean', description: 'Speed-distance chart of the MA (default true when there is an MA).' },
        clear: { type: 'boolean', description: 'Remove the overlay.' },
      },
      []
    ),
    mutating: true,
  },
  {
    name: 'set_title_block',
    title: 'Set title block',
    description:
      'Sets the title block (tabliczka rysunkowa) printed on every sheet, the revision table and, with `sheet`, the sheet setup of the SHOWN page (A0-A4, portrait/landscape, fixed scale 1:n or fit, this page\'s sheet title / number). Only the given fields change; "" clears one. Labels print in Polish (lang pl, default) or English. Returns the values now set. Export the sheets with export_sheets.',
    input_schema: obj({
      project: TITLE_FIELD('Project name.'),
      title: TITLE_FIELD('Drawing title.'),
      drawingNumber: TITLE_FIELD('Drawing number.'),
      scale: TITLE_FIELD('Scale text ("" = from the sheet setup: 1:n or "bez skali").'),
      designed: TITLE_FIELD('Designed by / author.'),
      checked: TITLE_FIELD('Checked by.'),
      approved: TITLE_FIELD('Approved by.'),
      date: TITLE_FIELD('Date, e.g. 2026-10-24.'),
      revision: TITLE_FIELD('Revision ("" = the last row of the revision table).'),
      company: TITLE_FIELD('Company name.'),
      status: TITLE_FIELD('Status, e.g. "Do uzgodnień".'),
      lang: { type: 'string', enum: ['pl', 'en'] },
      revisions: {
        type: 'array',
        maxItems: 50,
        description: 'Replaces the revision table (oldest first).',
        items: obj({ rev: str('Revision, e.g. A.', 20), date: str('Date.', 40), description: str('What changed.', 300), author: str('Author.', 80), checked: str('Checked by.', 80) }, ['rev']),
      },
      sheet: obj({
        format: { type: 'string', enum: ['A0', 'A1', 'A2', 'A3', 'A4'] },
        orientation: { type: 'string', enum: ['portrait', 'landscape'] },
        scale: { type: 'number', minimum: 0, maximum: 1000, description: 'n of a fixed scale 1:n; 0 = fit the drawing to the sheet.' },
        sheetTitle: str('This page\'s sheet title ("" = the document title).', 300),
        sheetNumber: str('This page\'s sheet number ("" = its position).', 20),
        showBorder: { type: 'boolean', description: 'Show the sheet border on the canvas (default true).' },
      }),
    }),
    mutating: true,
  },
  {
    name: 'export_sheets',
    title: 'Export sheets (PDF)',
    description: 'Saves the drawing sheets as one PDF in the user\'s browser: one page per drawing page in its paper size, with frame, title block, revision table and legend. pages: 1-based page numbers (default all).',
    input_schema: obj({ pages: { type: 'array', maxItems: 200, items: { type: 'integer', minimum: 1, maximum: 1000 } } }),
    mutating: false,
  },
  {
    name: 'export_design_report',
    title: 'Export design report (PDF)',
    description:
      'Saves the design report of the active tab as one PDF in the user\'s browser: cover with title block and revisions, contents with page numbers, then the chosen sections in the given order: sheets (every drawing page as its print sheet), interlocking (table + conflict matrix), routes, balises (ETCS summary), checks (rule check results), speed (speed profiles per route), scenarios, testSpec (test specification), appendix (object lists with km). sections: order and choice (default: all but speed). lang: pl (default: title block language) or en. Returns the file name, page count and contents.',
    input_schema: obj({
      sections: {
        type: 'array',
        maxItems: 12,
        items: { type: 'string', enum: ['cover', 'toc', 'sheets', 'interlocking', 'routes', 'balises', 'checks', 'speed', 'scenarios', 'testSpec', 'appendix'] },
      },
      lang: { type: 'string', enum: ['pl', 'en'] },
    }),
    mutating: false,
  },
  {
    name: 'generate_test_spec',
    title: 'Generate test specification',
    description:
      'Derives a test specification from scenarios: one test case per scenario (ID = prefix + number, title, objective, preconditions = the object states of step 1, linked requirement IDs) with one Given / When / Then row per step (When = the step and its state changes such as "TC3: free → occupied", Then = the expected states plus the "Expected" section of the step text). scenario: one scenario (default: all with steps). requirements / stepRequirements set the linked requirement IDs first (saved in the scenario, one undo step). format saves a file in the user\'s browser: xlsx (summary + sheet per test case), csv, md or pdf; omitted = only returns the test cases.',
    input_schema: obj({
      scenario: SCENARIO_REF,
      prefix: str('Test ID prefix (default "TC-").', 40),
      includeUml: { type: 'boolean', description: 'Include the steps\' PlantUML (default false).' },
      format: { type: 'string', enum: ['xlsx', 'csv', 'md', 'pdf'] },
      requirements: { type: 'array', maxItems: 50, items: str('Requirement ID, e.g. SRS-12.', 80), description: 'Requirement IDs of the scenario (needs "scenario"; [] clears).' },
      stepRequirements: {
        type: 'array',
        maxItems: 60,
        description: 'Requirement IDs per step (needs "scenario").',
        items: obj({ step: STEP_REF, requirements: { type: 'array', maxItems: 50, items: str('Requirement ID.', 80) } }, ['step', 'requirements']),
      },
    }),
    mutating: true,
  },
  {
    name: 'list_comments',
    title: 'List review comments',
    description:
      'Lists the review comments (threads with author, time and Markdown text) and review statuses (to review / accepted / rejected / needs change, with who set them) of the active tab, per object (railway name such as S2 or Route R1) or page. page: shown or all (default). threads: open, resolved or all (default). Read-only.',
    input_schema: obj({ page: { type: 'string', enum: ['shown', 'all'] }, threads: { type: 'string', enum: ['open', 'resolved', 'all'] } }),
    mutating: false,
  },
  {
    name: 'add_comment',
    title: 'Add review comment',
    description:
      'Adds a review comment (Markdown) on the shown page: a new thread on an object (object = railway id such as S2, or a cell id; kind when the id is ambiguous) or on the page (object omitted), or a reply to a thread (replyTo = thread id from list_comments). resolve: also resolve the thread. One undo step; stored in the .drawio file.',
    input_schema: obj(
      {
        object: str('Railway id (rdId, e.g. S2, TC3) or cell id of an object on the shown page; omitted = the page.', 100),
        kind: { type: 'string', enum: [...AI_KIND_IDS], description: 'Kind when the id is ambiguous.' },
        text: str('Comment text (Markdown).', 10_000),
        replyTo: str('Thread id to reply to.', 100),
        resolve: { type: 'boolean', description: 'Resolve the thread after the comment.' },
      },
      ['text']
    ),
    mutating: true,
  },
  {
    name: 'set_review_status',
    title: 'Set review status',
    description:
      'Sets the review status of objects on the shown page (objects = railway ids or cell ids) or of the page itself (objects omitted): toReview, accepted, rejected or needsChange, with an optional note; the earlier statuses stay in the history. One undo step; stored in the .drawio file.',
    input_schema: obj(
      {
        objects: { type: 'array', maxItems: 200, items: str('Railway id or cell id.', 100) },
        kind: { type: 'string', enum: [...AI_KIND_IDS], description: 'Kind when an id is ambiguous.' },
        status: { type: 'string', enum: ['toReview', 'accepted', 'rejected', 'needsChange'] },
        note: str('Note for the status history.', 2000),
      },
      ['status']
    ),
    mutating: true,
  },
];

export function getToolDef(name: string): AiToolDef | undefined {
  return AI_TOOLS.find((t) => t.name === name);
}
