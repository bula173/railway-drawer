/**
 * @file state-diagram-renderer.ts
 * @brief Renderer for PlantUML state diagrams
 */

import { Cell, CellStyle, Graph, Point } from '@maxgraph/core';
import { DiagramData } from './plantuml-parser';
import { logger } from '../drawio/logger';

export class StateDiagramRenderer {
  private graph: Graph;
  private stateWidth = 120;
  private stateHeight = 60;
  private stateSpacingX = 200;
  private stateSpacingY = 200;
  private startX = 50;
  private startY = 50;

  constructor(graph: Graph) {
    this.graph = graph;
  }

  renderIntoGroup(diagramData: DiagramData, groupCell: Cell, options: { fit?: boolean } = {}): void {
    logger.debug('StateDiagram', 'Rendering into group');
    const parent = groupCell;

    const states = diagramData.elements.filter((el) => el.type === 'state');
    logger.debug('StateDiagram', 'Found states:', states.length);

    if (states.length === 0) return;

    this.graph.batchUpdate(() => {
      const stateMap = new Map<string, Cell>();
      let col = 0;
      let row = 0;
      const colsPerRow = Math.ceil(Math.sqrt(states.length));

      states.forEach((state) => {
        const x = this.startX + col * this.stateSpacingX;
        const y = this.startY + row * this.stateSpacingY;

        const stateCell = this.graph.insertVertex(
          parent,
          `state_${state.id}`,
          state.label,
          x,
          y,
          this.stateWidth,
          this.stateHeight,
          'rounded=1;fillColor=#b3e5fc;strokeColor=#0288d1;fontSize=12;' as unknown as CellStyle
        );

        stateMap.set(state.id, stateCell);

        col++;
        if (col >= colsPerRow) {
          col = 0;
          row++;
        }
      });

      // Draw transitions
      // transitions between the same two states (A -> B and B -> A, or repeated) would lie on top of
      // each other with their labels: the 2nd, 3rd... bend away from the straight line
      const pairCount = new Map<Cell, Map<Cell, number>>();
      diagramData.connections.forEach((conn) => {
        let fromCell: Cell | undefined;
        let toCell: Cell | undefined;

        if (conn.from === 'initial') {
          // Create initial state (circle)
          if (!stateMap.has('initial')) {
            const initCell = this.graph.insertVertex(
              parent,
              'state_initial',
              '',
              this.startX - 100,
              this.startY,
              20,
              20,
              'ellipse;fillColor=#000000;strokeColor=#000000;' as unknown as CellStyle
            );
            stateMap.set('initial', initCell);
          }
          fromCell = stateMap.get('initial');
        } else {
          fromCell = stateMap.get(conn.from);
        }

        if (conn.to === 'final') {
          // Create final state (circle with border)
          if (!stateMap.has('final')) {
            const finalCell = this.graph.insertVertex(
              parent,
              'state_final',
              '',
              this.startX + 500,
              this.startY,
              20,
              20,
              'ellipse;fillColor=#ffffff;strokeColor=#000000;strokeWidth=2;' as unknown as CellStyle
            );
            stateMap.set('final', finalCell);
          }
          toCell = stateMap.get('final');
        } else {
          toCell = stateMap.get(conn.to);
        }

        if (fromCell && toCell) {
          const transitionStyle = 'endArrow=block;strokeColor=#0288d1;';
          const edge = this.graph.insertEdge(parent, null, conn.label || '', fromCell, toCell, transitionStyle as unknown as CellStyle);
          const [a, b] = String(fromCell.getId()) < String(toCell.getId()) ? [fromCell, toCell] : [toCell, fromCell];
          const inner = pairCount.get(a) ?? new Map<Cell, number>();
          pairCount.set(a, inner);
          const n = inner.get(b) ?? 0;
          inner.set(b, n + 1);
          const ga = a.getGeometry();
          const gb = b.getGeometry();
          if (n > 0 && a !== b && ga && gb && edge.getGeometry()) {
            const ax = ga.x + ga.width / 2;
            const ay = ga.y + ga.height / 2;
            const bx = gb.x + gb.width / 2;
            const by = gb.y + gb.height / 2;
            const len = Math.hypot(bx - ax, by - ay) || 1;
            const side = n % 2 === 1 ? 1 : -1;
            const off = 36 * Math.ceil(n / 2) * side;
            const geo = edge.getGeometry()!.clone();
            geo.points = [new Point((ax + bx) / 2 + (-(by - ay) / len) * off, (ay + by) / 2 + ((bx - ax) / len) * off)];
            this.graph.getDataModel().setGeometry(edge, geo);
          }
        }
      });
    });

    // the PlantUML panel fits the view to the new diagram; the AI tools keep the view (fit: false)

    if (options.fit !== false) setTimeout(() => this.graph.fit(50), 100);
  }
}
