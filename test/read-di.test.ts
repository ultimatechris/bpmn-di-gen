import { describe, expect, it } from 'vitest';
import { readExistingDi } from '../src/read-di.js';

describe('existing DI reader', () => {
  it('accepts only finite positive bounds and finite routes with movement', () => {
    const definitions = {
      diagrams: [{
        plane: {
          planeElement: [
            {
              $type: 'bpmndi:BPMNShape',
              bpmnElement: { id: 'Valid_Shape' },
              bounds: { x: 10, y: 20, width: 100, height: 80 },
            },
            {
              $type: 'bpmndi:BPMNShape',
              bpmnElement: { id: 'Invalid_Shape' },
              bounds: { x: 10, y: 20, width: Number.POSITIVE_INFINITY, height: 80 },
            },
            {
              $type: 'bpmndi:BPMNEdge',
              bpmnElement: { id: 'Valid_Edge' },
              waypoint: [{ x: 1, y: 2 }, { x: 1, y: 2 }, { x: 3, y: 4 }],
            },
            {
              $type: 'bpmndi:BPMNEdge',
              bpmnElement: { id: 'Invalid_Edge' },
              waypoint: [{ x: 1, y: 2 }, { x: Number.NaN, y: 4 }],
            },
            {
              $type: 'bpmndi:BPMNEdge',
              bpmnElement: { id: 'Collapsed_Edge' },
              waypoint: [{ x: 1, y: 2 }, { x: 1, y: 2 }],
            },
          ],
        },
      }],
    };

    const di = readExistingDi(definitions);
    expect([...di.keys()]).toEqual(['Valid_Shape', 'Valid_Edge']);
  });

  it('keeps valid edge waypoints when a later diagram supplies only label bounds', () => {
    const labelBounds = { x: 12, y: 18, width: 42, height: 16 };
    const waypoints = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
    const edge = { $type: 'bpmndi:BPMNEdge', bpmnElement: { id: 'Flow' } };
    const definitions = {
      diagrams: [
        { plane: { planeElement: [{ ...edge, waypoint: waypoints }] } },
        { plane: { planeElement: [{ ...edge, label: { bounds: labelBounds } }] } },
      ],
    };

    expect(readExistingDi(definitions).get('Flow')).toEqual({ points: waypoints, labelBounds });
  });

  it('merges shape bounds and expansion state independently across diagrams', () => {
    const bounds = { x: 40, y: 50, width: 200, height: 120 };
    const shape = { $type: 'bpmndi:BPMNShape', bpmnElement: { id: 'Sub' } };
    const definitions = {
      diagrams: [
        { plane: { planeElement: [{ ...shape, bounds }] } },
        { plane: { planeElement: [{ ...shape, isExpanded: true }] } },
      ],
    };

    expect(readExistingDi(definitions).get('Sub')).toEqual({ bounds, isExpanded: true });
  });
});
