import { MAX_SAVED_COORDINATE, validBounds, validWaypoints } from './geometry.js';
import type { Bounds, Point } from './types.js';

export interface ExistingDiElement {
  bounds?: Bounds;
  isExpanded?: boolean;
  points?: Point[];
  labelBounds?: Bounds;
}

function copyBounds(bounds: Bounds): Bounds {
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

export function readExistingDi(definitions: any): Map<string, ExistingDiElement> {
  const result = new Map<string, ExistingDiElement>();
  for (const diagram of definitions.diagrams ?? []) {
    for (const element of diagram.plane?.planeElement ?? []) {
      const elementId = element.bpmnElement?.id;
      if (!elementId) continue;
      if (element.$type === 'bpmndi:BPMNShape') {
        const shape: ExistingDiElement = {};
        if (typeof element.isExpanded === 'boolean') shape.isExpanded = element.isExpanded;
        if (validBounds(element.bounds, MAX_SAVED_COORDINATE)) shape.bounds = copyBounds(element.bounds);
        if (shape.bounds || shape.isExpanded !== undefined) {
          result.set(elementId, { ...result.get(elementId), ...shape });
        }
      } else if (element.$type === 'bpmndi:BPMNEdge') {
        const points: Point[] = (element.waypoint ?? []).map((wp: any) => ({ x: wp.x, y: wp.y }));
        const edge: ExistingDiElement = {};
        if (validWaypoints(points, MAX_SAVED_COORDINATE)) edge.points = points;
        if (validBounds(element.label?.bounds, MAX_SAVED_COORDINATE)) edge.labelBounds = copyBounds(element.label.bounds);
        if (edge.points || edge.labelBounds) result.set(elementId, { ...result.get(elementId), ...edge });
      }
    }
  }
  return result;
}
