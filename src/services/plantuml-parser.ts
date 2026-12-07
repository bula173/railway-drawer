import { logger } from '../drawio/logger';

/**
 * @file plantuml-parser.ts
 * @brief PlantUML text syntax parser for converting to maxGraph shapes
 * @details Browser-compatible regex-based parser for PlantUML syntax
 */

export interface DiagramElement {
  type: 'actor' | 'participant' | 'class' | 'state' | 'activity' | 'component' | 'note' | 'message';
  id: string;
  label: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  stereotype?: string;
  attributes?: string[];
  methods?: string[];
  targetId?: string; // For connections
  relationshipType?: string; // For connections
}

export interface DiagramData {
  type: 'sequence' | 'class' | 'state' | 'activity' | 'component';
  title?: string;
  elements: DiagramElement[];
  connections: Array<{
    from: string;
    to: string;
    label?: string;
    type?: string;
  }>;
}

/**
 * PlantUML text parser of the left-panel PlantUML editor (ui/plantuml-editor.ts): the diagram type
 * (sequence when nothing else is named), its elements and connections, parsed with regular
 * expressions; the canvas renderers (services/*-diagram-renderer.ts) draw them as editable cells.
 * The scenario step UML has its own, fuller sequence parser and SVG renderer
 * (services/plantuml-sequence-svg.ts): see docs/architecture/plantuml.md.
 */
export class PlantUmlParser {
  /**
   * Parse PlantUML text and return diagram data (`forcedType`: skip the type detection)
   */
  static parse(text: string, forcedType?: DiagramData['type']): DiagramData {
    try {
      logger.debug('PlantUmlParser', 'Parsing PlantUML text');
      const lines = text.split('\n').filter((line) => line.trim() && !line.trim().startsWith("'"));

      const diagramType = forcedType ?? this.detectDiagramType(lines);
      logger.debug('PlantUmlParser', 'Detected type:', diagramType);

      const data: DiagramData = {
        type: diagramType,
        elements: [],
        connections: [],
      };

      this.parseWithRegex(lines, data);

      return data;
    } catch (error) {
      console.error('[PlantUmlParser] Parse error:', error);
      throw error;
    }
  }


  /**
   * Parses the lines of the detected diagram type
   */
  private static parseWithRegex(lines: string[], data: DiagramData): void {
    switch (data.type) {
      case 'sequence':
        this.parseSequenceDiagram(lines, data);
        break;
      case 'class':
        this.parseClassDiagram(lines, data);
        break;
      case 'state':
        this.parseStateDiagram(lines, data);
        break;
      case 'activity':
        this.parseActivityDiagram(lines, data);
        break;
      case 'component':
        this.parseComponentDiagram(lines, data);
        break;
    }
  }

  /**
   * Detect diagram type from PlantUML syntax
   */
  private static detectDiagramType(lines: string[]): DiagramData['type'] {
    for (const line of lines) {
      const lower = line.toLowerCase();
      if (lower.includes('sequence')) return 'sequence';
      if (lower.includes('class')) return 'class';
      if (lower.includes('state')) return 'state';
      if (lower.includes('activity')) return 'activity';
      if (lower.includes('component')) return 'component';
    }
    return 'sequence';
  }

  /**
   * Parse sequence diagram (participants and messages)
   */
  private static parseSequenceDiagram(lines: string[], data: DiagramData): void {
    const participantRegex = /^(actor|participant|queue|database|entity)\s+(\w+)(?:\s+as\s+(\w+))?(?:\s*:\s*(.+))?$/i;
    const messageRegex = /^(\w+)\s*(->|-->|<--|<-)\s*(\w+)\s*:\s*(.+)$/;
    const noteRegex = /^note\s+(left|right|over)\s+(\w+)\s*:\s*(.+)$/i;

    logger.debug('parseSequenceDiagram', 'Starting parse, lines:', lines.length);

    const seenParticipants = new Set<string>();

    for (const line of lines) {
      logger.debug('parseSequenceDiagram', 'Processing line:', line);
      // Parse participants
      const participantMatch = line.match(participantRegex);
      if (participantMatch) {
        const [, type, id, alias, label] = participantMatch;
        const participantId = alias || id;
        seenParticipants.add(participantId);
        data.elements.push({
          type: 'participant',
          id: participantId,
          label: label || id,
          stereotype: type.toLowerCase(),
        });
        continue;
      }

      // Parse messages
      const messageMatch = line.match(messageRegex);
      if (messageMatch) {
        const [, from, arrow, to, label] = messageMatch;

        // Auto-create participants if not explicitly declared
        if (!seenParticipants.has(from)) {
          seenParticipants.add(from);
          data.elements.push({
            type: 'participant',
            id: from,
            label: from,
            stereotype: 'participant',
          });
        }
        if (!seenParticipants.has(to)) {
          seenParticipants.add(to);
          data.elements.push({
            type: 'participant',
            id: to,
            label: to,
            stereotype: 'participant',
          });
        }

        // Determine message type from arrow
        const isAsync = arrow.includes('--');

        data.connections.push({
          from,
          to,
          label,
          type: isAsync ? 'async' : 'sync',
        });
        continue;
      }

      // Parse notes
      const noteMatch = line.match(noteRegex);
      if (noteMatch) {
        const [, position, , noteLabel] = noteMatch;
        data.elements.push({
          type: 'note',
          id: `note_${data.elements.length}`,
          label: noteLabel,
          stereotype: position,
        });
      }
    }
  }

  /**
   * Parse class diagram (classes with attributes/methods)
   */
  private static parseClassDiagram(lines: string[], data: DiagramData): void {
    const classRegex = /^class\s+(\w+)(?:\s*<<\s*(\w+)\s*>>)?(?:\s*{)?$/i;
    const relationRegex = /^(\w+)\s*(--|#|\\*--)\s*(\w+)\s*:\s*(.+)?$/;
    const attributeRegex = /^\s*([+\-#~])\s*(\w+)\s*:\s*(.+)$/;
    const methodRegex = /^\s*([+\-#~])\s*(\w+)\s*\(\s*\)(?:\s*:\s*(.+))?$/;

    let currentClass: DiagramElement | null = null;

    for (const line of lines) {
      // Parse class
      const classMatch = line.match(classRegex);
      if (classMatch) {
        const [, className, stereotype] = classMatch;
        currentClass = {
          type: 'class',
          id: className,
          label: className,
          stereotype: stereotype || undefined,
          attributes: [],
          methods: [],
        };
        data.elements.push(currentClass);
        continue;
      }

      // Parse relationships
      const relationMatch = line.match(relationRegex);
      if (relationMatch) {
        const [, from, relType, to, label] = relationMatch;
        data.connections.push({
          from,
          to,
          label,
          type: relType === '--' ? 'association' : relType === '#' ? 'aggregation' : 'composition',
        });
        continue;
      }

      // Parse attributes and methods
      if (currentClass) {
        const attrMatch = line.match(attributeRegex);
        if (attrMatch) {
          const [, visibility, name, type] = attrMatch;
          currentClass.attributes?.push(`${visibility} ${name}: ${type}`);
          continue;
        }

        const methodMatch = line.match(methodRegex);
        if (methodMatch) {
          const [, visibility, name, returnType] = methodMatch;
          currentClass.methods?.push(`${visibility} ${name}(): ${returnType || 'void'}`);
          continue;
        }
      }
    }
  }

  /**
   * Parse state diagram (states and transitions)
   */
  private static parseStateDiagram(lines: string[], data: DiagramData): void {
    const stateRegex = /^state\s+(\w+)(?:\s*:\s*(.+))?$/i;
    const transitionRegex = /^(\w+)\s*(-+>)\s*(\w+)(?:\s*:\s*(.+))?$/;
    const initialRegex = /^\[?\*\]?\s*(-+>)\s*(\w+)/i;
    const finalRegex = /^(\w+)\s*(-+>)\s*\[?\*\]?/i;

    for (const line of lines) {
      // Parse states
      const stateMatch = line.match(stateRegex);
      if (stateMatch) {
        const [, stateId, stateLabel] = stateMatch;
        data.elements.push({
          type: 'state',
          id: stateId,
          label: stateLabel || stateId,
        });
        continue;
      }

      // Parse transitions
      const transMatch = line.match(transitionRegex);
      if (transMatch) {
        const [, from, , to, label] = transMatch;
        data.connections.push({
          from,
          to,
          label,
          type: 'transition',
        });
        continue;
      }

      // Parse initial state
      const initialMatch = line.match(initialRegex);
      if (initialMatch) {
        const [, , to] = initialMatch;
        data.connections.push({
          from: 'initial',
          to,
          type: 'initial',
        });
        continue;
      }

      // Parse final state
      const finalMatch = line.match(finalRegex);
      if (finalMatch) {
        const [, from] = finalMatch;
        data.connections.push({
          from,
          to: 'final',
          type: 'final',
        });
      }
    }
    // States named only in transitions (as PlantUML does)
    const declared = new Set(data.elements.map((e) => e.id));
    for (const c of data.connections) {
      for (const id of [c.from, c.to]) {
        if (id === 'initial' || id === 'final' || declared.has(id)) continue;
        declared.add(id);
        data.elements.push({ type: 'state', id, label: id });
      }
    }
  }

  /**
   * Parse activity diagram (activities and flows)
   */
  private static parseActivityDiagram(lines: string[], data: DiagramData): void {
    const activityRegex = /^:\s*(.+?)\s*;$/;
    const flowRegex = /^(.+?)\s*(?:-+>)\s*(.+?)(?:\s*:\s*(.+))?$/;

    for (const line of lines) {
      // Parse activities
      const activityMatch = line.match(activityRegex);
      if (activityMatch) {
        const [, activityLabel] = activityMatch;
        data.elements.push({
          type: 'activity',
          id: `activity_${data.elements.length}`,
          label: activityLabel,
        });
        continue;
      }

      // Parse flows
      const flowMatch = line.match(flowRegex);
      if (flowMatch) {
        const [, from, to, label] = flowMatch;
        data.connections.push({
          from: from.trim(),
          to: to.trim(),
          label,
          type: 'flow',
        });
      }
    }
  }

  /**
   * Parse component diagram (components and interfaces)
   */
  private static parseComponentDiagram(lines: string[], data: DiagramData): void {
    const componentRegex = /^component\s+(\w+)(?:\s*<<\s*(\w+)\s*>>)?(?:\s+as\s+(\w+))?(?:\s*:\s*(.+))?$/i;
    const relationRegex = /^(\w+)\s*(-+)\s*(\w+)(?:\s*:\s*(.+))?$/;
    // PlantUML's short forms: `[Name]` components and arrows (-->, ..>, <--) between them
    const bracketRegex = /^\[([^\]]+)\](?:\s+as\s+(\w+))?$/;
    const arrowRegex = /^(\[[^\]]+\]|\w+)\s*(<?[-.]+>?)\s*(\[[^\]]+\]|\w+)(?:\s*:\s*(.+))?$/;
    const idOf = (token: string): string => token.replace(/^\[|\]$/g, '').trim().replace(/\W+/g, '_');
    const labelOf = (token: string): string => token.replace(/^\[|\]$/g, '').trim();
    const known = new Set<string>();
    const ensure = (token: string): string => {
      const id = idOf(token);
      if (!known.has(id) && !data.elements.some((e) => e.id === id)) {
        known.add(id);
        data.elements.push({ type: 'component', id, label: labelOf(token) });
      }
      return id;
    };

    for (const line of lines) {
      // Parse components
      const componentMatch = line.match(componentRegex);
      if (componentMatch) {
        const [, compId, stereotype, alias, label] = componentMatch;
        data.elements.push({
          type: 'component',
          id: alias || compId,
          label: label || compId,
          stereotype: stereotype || undefined,
        });
        continue;
      }

      const bracketMatch = line.match(bracketRegex);
      if (bracketMatch) {
        const id = bracketMatch[2] ?? idOf(bracketMatch[1]);
        if (!data.elements.some((e) => e.id === id)) data.elements.push({ type: 'component', id, label: labelOf(bracketMatch[1]) });
        continue;
      }

      // Parse relationships
      const relationMatch = line.match(relationRegex);
      if (relationMatch) {
        const [, from, , to, label] = relationMatch;
        data.connections.push({
          from,
          to,
          label,
          type: 'dependency',
        });
        continue;
      }
      const arrowMatch = line.match(arrowRegex);
      if (arrowMatch) {
        const [, a, arrow, b, label] = arrowMatch;
        const [from, to] = arrow.startsWith('<') ? [b, a] : [a, b];
        data.connections.push({ from: ensure(from), to: ensure(to), label, type: 'dependency' });
      }
    }
  }
}
