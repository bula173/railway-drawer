/**
 * @file skills-scenario.ts
 * @brief Scenario skills: build-scenario (operational scenario of a station / line) and
 *        uml-message-flow (UML sequence / state diagrams on their own page).
 *        Markdown in template strings (no backticks inside); examples are run by skills.test.ts.
 */
import { STATION_SCRIPT } from './skills-layout';
import type { Skill } from './types';

const SCENARIO_BODY = `
## Data checklist
- The layout with routes (draw it first: draw-station / draw-line-section, or a template).
- The route(s) the train takes, the train (id, direction, length), the steps (4 to 6 moments).
- Per step: sections occupied / free / reserved, signal aspects, points positions, the UML messages
  (Interlocking / RBC / Train) and the Markdown text with "**Expected:** ...".

## Steps (tool sequence)
1. get_drawing (or describe_template): the ids to use. Create missing routes first.
2. build_scenario {name, description, steps: [...]} in ONE call (preferred; resets states before
   step 1). Each step: name, routes [{id, action: set | occupy | release}], states [{id, state |
   aspect | position | at}], uml, text. Steps are incremental: list only what changes.
   Alternative: create_scenario then add_scenario_step per step (needed when other tools such as
   show_etcs_state must run between steps).
3. list_scenarios {includeContent: true}: names, UML and text present.
4. export_scenario {scenario, format: "html" | "pdf" | "slides", showChanges: true}.
5. Verify; view_scenario {scenario} opens it for the user.

## Typical steps (train route through a station)
1 initial (all free, signals stop); 2 route set (routes set R1: sections reserved, points
positioned, entry signal proceed); 3 train enters the first section (occupied, entry signal back to
stop); 4 train in the station track, sections behind free again; 5 train at the exit signal, route
released.

## Conventions
- Step names short ("2 Route R1 set"); text first says what happened, then "**Expected:** ...".
- Unknown ids change nothing and the error lists the valid ids.
- simulate_train_run {routes, speedKmh, lengthM, createScenario: true} for timed occupancy.
- For ETCS on-board views (MA, confidence, DMI) use the skill etcs-train-movement-scenario.
`;

const UML_BODY = `
## Data checklist
- Participants (e.g. Interlocking, RBC1, "TR1 OBU", driver / DMI, neighbour RBC), the messages in
  order with their numbers (SUBSET-026: M132 MA request, M3 MA, M136 position report ...), kind
  (sequence for message flows, state for object / mode states), the page name.

## Steps (tool sequence)
1. create_uml_diagram {plantuml, kind: "sequence" | "state" | "activity" | "class" | "component",
   page: "<page name>"}: editable shapes on that page (created when missing).
2. check_layout: no label overlaps (opposite transitions of a state diagram bend apart).
3. export_drawing png and look at it.
4. Changes: get_uml_source {id} then update_uml_diagram {id, plantuml}.
5. pages {action: "list"} to see the pages; scenario steps take PlantUML directly in uml.

## Conventions
- Sequence: participant aliases (participant "TR1 OBU" as T); solid arrows for requests (->),
  dashed for answers (-->); message text "M3 movement authority (EoA MB3)".
- State: [*] --> Free; one line per transition with the trigger after a colon.
- Keep one diagram per page; name pages by content ("IXL-RBC", "Section states").
`;

export const SCENARIO_SKILLS: Skill[] = [
  {
    name: 'build-scenario',
    title: 'Build an operational scenario',
    description: 'Build an operational scenario (ordered steps with occupancy, aspects, points, UML sequence and Markdown "Expected:" text) on the drawn layout and export it.',
    args: [
      { name: 'route', description: 'Route(s) of the train, e.g. R1 then R3.' },
      { name: 'train', description: 'Train id / direction / length.' },
      { name: 'steps', description: 'Number of steps or the moments to show.' },
    ],
    body: SCENARIO_BODY,
    exampleNote: 'On the station of draw-station.',
    example: [
      { tool: 'apply_railway_script', input: { data: STATION_SCRIPT } },
      {
        tool: 'build_scenario',
        input: {
          name: 'Entry to track 1',
          description: 'Train enters the station on route R1 (S1 to S3)',
          steps: [
            { name: '1 Initial', text: 'All sections free, signals at stop.\n\n**Expected:** nothing reserved.' },
            {
              name: '2 Route R1 set',
              routes: [{ id: 'R1', action: 'set' }],
              uml: '@startuml\nparticipant Dispatcher as D\nparticipant Interlocking as I\nD -> I: set route R1\nI --> D: R1 locked, S1 proceed\n@enduml',
              text: '**Expected:** TC2 reserved, W1 normal, S1 proceed.',
            },
            { name: '3 Train enters TC2', states: [{ id: 'TC1', state: 'occupied' }, { id: 'TC2', state: 'occupied' }, { id: 'S1', aspect: 'stop' }], text: '**Expected:** S1 back to stop, TC2 occupied.' },
            { name: '4 Train at S3', states: [{ id: 'TC1', state: '' }], routes: [{ id: 'R1', action: 'release' }], text: '**Expected:** TC1 free, route R1 released.' },
          ],
        },
      },
      { tool: 'list_scenarios', input: { includeContent: true } },
      { tool: 'check_drawing', input: {} },
      { tool: 'check_layout', input: {} },
      { tool: 'export_drawing', input: { format: 'png' } },
      { tool: 'export_scenario', input: { scenario: 'Entry to track 1', format: 'html', showChanges: true } },
    ],
  },
  {
    name: 'uml-message-flow',
    title: 'UML message flow / state diagram',
    description: 'Draw a UML sequence diagram (e.g. Interlocking - RBC - Train messages) or a state diagram on its own page as editable shapes.',
    args: [
      { name: 'participants', description: 'Participants, e.g. Interlocking, RBC1, TR1 OBU.' },
      { name: 'kind', description: 'sequence or state (or activity / class / component).' },
      { name: 'flow', description: 'The messages / states to show.' },
    ],
    body: UML_BODY,
    example: [
      {
        tool: 'create_uml_diagram',
        input: {
          plantuml:
            '@startuml\nparticipant "Interlocking" as I\nparticipant "RBC1" as R\nparticipant "TR1 OBU" as T\nT -> R: M132 MA request\nR -> I: route request R1\nI --> R: route R1 locked and set\nR -> T: M3 movement authority (EoA MB3)\nT -> R: M136 position report\nI -> R: TS1 occupied\nR -> I: release request\n@enduml',
          kind: 'sequence',
          page: 'IXL-RBC',
        },
      },
      { tool: 'check_layout', input: {} },
      {
        tool: 'create_uml_diagram',
        input: { plantuml: '@startuml\n[*] --> Free\nFree --> Reserved : route set\nReserved --> Occupied : train enters\nOccupied --> Free : train clears / release\nReserved --> Free : route cancelled\n@enduml', kind: 'state', page: 'Section states' },
      },
      { tool: 'check_layout', input: {} },
      { tool: 'export_drawing', input: { format: 'png' } },
    ],
  },
];
