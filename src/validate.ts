import { BpmnLayoutError } from './errors.js';
import { validBounds, validWaypoints } from './geometry.js';
import type { Diagnostic } from './types.js';

export function diGeometryDiagnostics(definitions: any, requireLabelBounds = false): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const diagrams = definitions.diagrams ?? [];
  const elements = diagrams.flatMap((diagram: any) => diagram.plane?.planeElement ?? []);
  const semanticIds = new Set<string>();
  const visited = new Set<any>();
  const pending = [definitions];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || visited.has(value)) continue;
    visited.add(value);
    if (typeof value.id === 'string' && typeof value.$type === 'string' && !value.$type.startsWith('bpmndi:')) {
      semanticIds.add(value.id);
    }
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith('$') || key === 'di' || key === 'diagrams') continue;
      if (Array.isArray(child)) {
        for (const item of child) pending.push(item);
      } else pending.push(child);
    }
  }

  for (const element of elements) {
    const semanticId = element.bpmnElement?.id;
    const elementId = requireLabelBounds ? element.id : semanticId ?? element.id;
    if (!semanticId || !semanticIds.has(semanticId)) {
      diagnostics.push({
        severity: 'error',
        code: 'UNRESOLVED_DI_REFERENCE',
        message: `DI element ${element.id} does not reference a semantic BPMN element.`,
        elementId,
      });
    }
    if (element.$type === 'bpmndi:BPMNShape') {
      if (!validBounds(element.bounds)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_SHAPE_BOUNDS',
          message: `DI shape ${element.id} has invalid bounds.`,
          elementId,
        });
      }
      if (element.label?.bounds && !validBounds(element.label.bounds)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_SHAPE_LABEL_BOUNDS',
          message: `DI shape ${element.id} has invalid label bounds.`,
          elementId,
        });
      }
    } else if (element.$type === 'bpmndi:BPMNEdge') {
      const points = element.waypoint ?? [];
      if (!validWaypoints(points)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_EDGE_WAYPOINTS',
          message: `DI edge ${element.id} has invalid waypoints.`,
          elementId,
        });
      }
      if (element.label && (requireLabelBounds || element.label.bounds) && !validBounds(element.label.bounds)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_EDGE_LABEL_BOUNDS',
          message: `DI edge ${element.id} has invalid label bounds.`,
          elementId,
        });
      }
    }
  }
  return diagnostics;
}

export function validateGeneratedDefinitions(definitions: any): void {
  const diagnostics = diGeometryDiagnostics(definitions, true);
  const diagrams = definitions.diagrams ?? [];
  if (!diagrams.length || diagrams.some((diagram: any) => !diagram.plane)) {
    diagnostics.unshift({ severity: 'error', code: 'MISSING_DIAGRAM', message: 'Generated BPMN has no diagram plane.' });
  }
  for (const diagram of diagrams) {
    const plane = diagram.plane;
    if (!plane) continue;
    const owner = plane.bpmnElement;
    if (!owner?.id || !['Process', 'Collaboration', 'SubProcess'].some((type) => owner.$instanceOf?.(`bpmn:${type}`))) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_DI_PLANE',
        message: 'Generated BPMN plane does not reference a supported BPMN owner.',
        elementId: owner?.id ?? plane.id ?? diagram.id,
      });
    }
    const seen = new Set<string>();
    for (const entry of plane.planeElement ?? []) {
      const id = entry.bpmnElement?.id;
      if (!id) continue;
      const key = `${entry.$type}:${id}`;
      if (seen.has(key)) {
        diagnostics.push({
          severity: 'error',
          code: 'DUPLICATE_DI_ELEMENT',
          message: `Generated plane ${plane.id ?? owner?.id} contains duplicate DI entries for ${id}.`,
          elementId: id,
        });
      }
      seen.add(key);
    }
  }
  if (diagnostics.length) throw new BpmnLayoutError('Generated BPMN DI failed validation.', diagnostics);
}
