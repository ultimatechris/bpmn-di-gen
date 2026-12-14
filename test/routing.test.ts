import { readFile } from 'node:fs/promises';
import BpmnModdle from 'bpmn-moddle';
import { describe, expect, it } from 'vitest';
import { layoutBpmn, type LayoutDirection } from '../src/index.js';
import { routeOrthogonal } from '../src/router.js';

const BYPASS_PROCESS = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  id="Definitions_Routing" targetNamespace="http://example.com/routing">
  <bpmn:process id="Process_Routing">
    <bpmn:startEvent id="Start" />
    <bpmn:exclusiveGateway id="Split" />
    <bpmn:task id="OptionalTask" name="Optional work" />
    <bpmn:exclusiveGateway id="Join" />
    <bpmn:endEvent id="End" />
    <bpmn:sequenceFlow id="Flow_Start" sourceRef="Start" targetRef="Split" />
    <bpmn:sequenceFlow id="Flow_Work" sourceRef="Split" targetRef="OptionalTask" />
    <bpmn:sequenceFlow id="Flow_WorkDone" sourceRef="OptionalTask" targetRef="Join" />
    <bpmn:sequenceFlow id="Flow_Bypass" sourceRef="Split" targetRef="Join" />
    <bpmn:sequenceFlow id="Flow_End" sourceRef="Join" targetRef="End" />
  </bpmn:process>
</bpmn:definitions>`;

const MESSAGE_OBSTACLE_PROCESS = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  id="Definitions_MessageRouting" targetNamespace="http://example.com/message-routing">
  <bpmn:collaboration id="Collaboration_MessageRouting">
    <bpmn:participant id="Participant_Process" processRef="Process_MessageRouting" />
    <bpmn:participant id="Participant_Receiver" />
    <bpmn:messageFlow id="Message_ToReceiver" sourceRef="Task_Source" targetRef="Participant_Receiver" />
  </bpmn:collaboration>
  <bpmn:process id="Process_MessageRouting">
    <bpmn:laneSet id="LaneSet_MessageRouting">
      <bpmn:lane id="Lane_Source"><bpmn:flowNodeRef>Task_Source</bpmn:flowNodeRef></bpmn:lane>
      <bpmn:lane id="Lane_Obstacle"><bpmn:flowNodeRef>Task_Obstacle</bpmn:flowNodeRef></bpmn:lane>
    </bpmn:laneSet>
    <bpmn:task id="Task_Source" name="Send message" />
    <bpmn:task id="Task_Obstacle" name="Unrelated work" />
  </bpmn:process>
</bpmn:definitions>`;

interface Point { x: number; y: number }
interface Rect { x: number; y: number; width: number; height: number }

const directions = ['left-to-right', 'top-to-bottom'] as const;
const spacingOptions = ['compact', 'normal', 'spacious'] as const;

function segments(points: Point[]): Array<{ a: Point; b: Point }> {
  return points.slice(1).map((point, index) => ({ a: points[index], b: point }));
}

function intervalOverlap(a1: number, a2: number, b1: number, b2: number): number {
  return Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2));
}

function segmentHitsRect(segment: { a: Point; b: Point }, rect: Rect): boolean {
  if (segment.a.y === segment.b.y) {
    return segment.a.y > rect.y && segment.a.y < rect.y + rect.height
      && intervalOverlap(segment.a.x, segment.b.x, rect.x, rect.x + rect.width) > 0;
  }
  if (segment.a.x === segment.b.x) {
    return segment.a.x > rect.x && segment.a.x < rect.x + rect.width
      && intervalOverlap(segment.a.y, segment.b.y, rect.y, rect.y + rect.height) > 0;
  }
  return true;
}

function collinearOverlap(
  first: { a: Point; b: Point },
  second: { a: Point; b: Point },
): number {
  if (first.a.y === first.b.y && second.a.y === second.b.y && first.a.y === second.a.y) {
    return Math.max(0, intervalOverlap(first.a.x, first.b.x, second.a.x, second.b.x));
  }
  if (first.a.x === first.b.x && second.a.x === second.b.x && first.a.x === second.a.x) {
    return Math.max(0, intervalOverlap(first.a.y, first.b.y, second.a.y, second.b.y));
  }
  return 0;
}

function properCrossing(
  first: { a: Point; b: Point },
  second: { a: Point; b: Point },
): boolean {
  const firstHorizontal = first.a.y === first.b.y;
  const secondHorizontal = second.a.y === second.b.y;
  if (firstHorizontal === secondHorizontal) return false;
  const horizontal = firstHorizontal ? first : second;
  const vertical = firstHorizontal ? second : first;
  return vertical.a.x > Math.min(horizontal.a.x, horizontal.b.x)
    && vertical.a.x < Math.max(horizontal.a.x, horizontal.b.x)
    && horizontal.a.y > Math.min(vertical.a.y, vertical.b.y)
    && horizontal.a.y < Math.max(vertical.a.y, vertical.b.y);
}

function routeLength(points: Point[]): number {
  return segments(points).reduce((total, segment) => total
    + Math.abs(segment.b.x - segment.a.x)
    + Math.abs(segment.b.y - segment.a.y), 0);
}

async function routingGeometry(xml: string): Promise<{
  shapes: Map<string, Rect>;
  edges: Array<{ id: string; source: string; target: string; points: Point[] }>;
}> {
  const definitions = (await new BpmnModdle().fromXML(xml)).rootElement;
  const elements = definitions.diagrams[0].plane.planeElement;
  const shapes = new Map<string, Rect>(elements
    .filter((element: any) => element.$type === 'bpmndi:BPMNShape'
      && !['bpmn:Participant', 'bpmn:Lane', 'bpmn:Group'].includes(element.bpmnElement.$type))
    .map((element: any) => [element.bpmnElement.id, {
      x: element.bounds.x,
      y: element.bounds.y,
      width: element.bounds.width,
      height: element.bounds.height,
    }] as const));
  const edges = elements
    .filter((element: any) => element.$type === 'bpmndi:BPMNEdge')
    .map((element: any) => ({
      id: element.bpmnElement.id,
      source: element.bpmnElement.sourceRef.id,
      target: element.bpmnElement.targetRef.id,
      points: element.waypoint.map((point: any) => ({ x: point.x, y: point.y })),
    }));
  return { shapes, edges };
}

function expectCleanRouting(geometry: Awaited<ReturnType<typeof routingGeometry>>): void {
  for (const edge of geometry.edges) {
    for (const [shapeId, bounds] of geometry.shapes) {
      if (shapeId === edge.source || shapeId === edge.target) continue;
      expect(
        segments(edge.points).some((segment) => segmentHitsRect(segment, bounds)),
        `${edge.id} passes through ${shapeId}`,
      ).toBe(false);
    }
  }

  for (let left = 0; left < geometry.edges.length; left += 1) {
    for (let right = left + 1; right < geometry.edges.length; right += 1) {
      const overlap = segments(geometry.edges[left].points).some((first) =>
        segments(geometry.edges[right].points).some((second) => collinearOverlap(first, second) > 0));
      expect(overlap, `${geometry.edges[left].id} overlaps ${geometry.edges[right].id}`).toBe(false);
      const crossing = segments(geometry.edges[left].points).some((first) =>
        segments(geometry.edges[right].points).some((second) => properCrossing(first, second)));
      expect(crossing, `${geometry.edges[left].id} crosses ${geometry.edges[right].id}`).toBe(false);
    }
  }
}

function expectForwardFacingExit(points: Point[], bounds: Rect, direction: LayoutDirection): void {
  const [start, next] = points;
  const vertical = direction === 'top-to-bottom';
  expect(start).toEqual(vertical
    ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height }
    : { x: bounds.x + bounds.width, y: bounds.y + bounds.height / 2 });
  expect(next[vertical ? 'y' : 'x']).toBeGreaterThan(start[vertical ? 'y' : 'x']);
}

describe('orthogonal routing', () => {
  it.each(directions)('keeps the rework loop local in %s layout', async (direction) => {
    const input = await readFile(new URL('./fixtures/single-process.bpmn', import.meta.url), 'utf8');
    const geometry = await routingGeometry((await layoutBpmn(input, { direction })).xml);
    expectCleanRouting(geometry);

    const loop = geometry.edges.find((edge) => edge.id === 'Flow_Loop')!;
    const rework = geometry.shapes.get('Rework')!;
    const gateway = geometry.shapes.get('Decision')!;
    const end = geometry.shapes.get('End')!;
    const flowAxis = direction === 'top-to-bottom' ? 'y' : 'x';
    expectForwardFacingExit(loop.points, rework, direction);
    expect(Math.max(...loop.points.map((point) => point[flowAxis]))).toBeLessThan(end[flowAxis]);

    const target = loop.points.at(-1)!;
    const deltaY = Math.abs(target.y - (gateway.y + gateway.height / 2));
    expect(target.x).toBe(gateway.x + gateway.width - deltaY * gateway.width / gateway.height);
  });

  it('does not take a diagram-scale detour to avoid one crossing', () => {
    const route = routeOrthogonal({
      edgeId: 'new-edge',
      startPort: { x: -10, y: 0 },
      startStub: { x: 0, y: 0 },
      endStub: { x: 100, y: 0 },
      endPort: { x: 110, y: 0 },
      obstacles: [],
      occupiedSegments: [{
        edgeId: 'existing-edge',
        start: { x: 50, y: -500 },
        end: { x: 50, y: 500 },
      }],
      options: { crossingCost: 220, bendCost: 30 },
    });

    expect(routeLength(route)).toBeLessThanOrEqual(220);
  });

  it('uses the available path inside a container instead of a shorter route outside it', () => {
    const area = { x: 0, y: 4, width: 100, height: 96 };
    const route = routeOrthogonal({
      edgeId: 'contained-edge',
      startPort: { x: 10, y: 20 }, startStub: { x: 18, y: 20 },
      endStub: { x: 82, y: 20 }, endPort: { x: 90, y: 20 },
      obstacles: [{ x: 40, y: 0, width: 20, height: 70 }],
      occupiedSegments: [], area,
    });

    expect(route.some(({ y }) => y >= 70)).toBe(true);
    expect(route.every(({ x, y }) => x >= 0 && x <= 100 && y >= 4 && y <= 100)).toBe(true);
    expect(segments(route).some((segment) => segmentHitsRect(segment,
      { x: 40, y: 0, width: 20, height: 70 }))).toBe(false);
  });

  it('routes a bypass around the task between its gateways', async () => {
    const result = await layoutBpmn(BYPASS_PROCESS);
    const geometry = await routingGeometry(result.xml);
    expectCleanRouting(geometry);

    const bypass = geometry.edges.find((edge) => edge.id === 'Flow_Bypass');
    expect(bypass?.points.length).toBeGreaterThan(2);
  });

  it('keeps the same bypass clean after top-to-bottom transposition', async () => {
    const result = await layoutBpmn(BYPASS_PROCESS, { direction: 'top-to-bottom' });
    expectCleanRouting(await routingGeometry(result.xml));
  });

  it('routes a message flow around unrelated nodes in intervening lanes', async () => {
    const result = await layoutBpmn(MESSAGE_OBSTACLE_PROCESS);
    const geometry = await routingGeometry(result.xml);
    expectCleanRouting(geometry);

    const message = geometry.edges.find((edge) => edge.id === 'Message_ToReceiver');
    expect(message?.points[0].x).toBe(message?.points.at(-1)?.x);
  });
});

describe.each(directions)('return loops in %s layout', (direction) => {
  it.each(spacingOptions)('keeps a multi-step approval return clear of the end event with %s spacing', async (spacing) => {
    const input = await readFile(new URL('./fixtures/order-approval-loop.bpmn', import.meta.url), 'utf8');
    const geometry = await routingGeometry((await layoutBpmn(input, { direction, spacing })).xml);
    expectCleanRouting(geometry);

    const crossAxis = direction === 'top-to-bottom' ? 'x' : 'y';
    for (const id of ['Order_ToCheck', 'Order_Accept']) {
      const { points } = geometry.edges.find((edge) => edge.id === id)!;
      expect(new Set(points.map((point) => point[crossAxis])).size, `${id} has a step`).toBe(1);
    }

    const loop = geometry.edges.find((edge) => edge.id === 'Order_Resubmit')!;
    const review = geometry.shapes.get('ReviewOrder')!;
    const end = geometry.shapes.get('OrderReleased')!;
    expectForwardFacingExit(loop.points, geometry.shapes.get('ReviseOrder')!, direction);
    const target = loop.points.at(-1)!;
    expect(target.x).toBe(review.x + review.width);
    expect(target.y).toBeGreaterThan(review.y);
    expect(target.y).toBeLessThan(review.y + review.height);
    const endAndCaption = { x: end.x - 32, y: end.y, width: end.width + 64, height: end.height + 20 };
    expect(segments(loop.points).some((segment) => segmentHitsRect(segment, endAndCaption))).toBe(false);
  });

  it.each(spacingOptions)('keeps a review loop inside an expanded subprocess with %s spacing', async (spacing) => {
    const input = await readFile(new URL('./fixtures/incident-subprocess-loop.bpmn', import.meta.url), 'utf8');
    const geometry = await routingGeometry((await layoutBpmn(input, { direction, spacing })).xml);
    const container = geometry.shapes.get('ResolveIncident')!;
    geometry.shapes.delete('ResolveIncident');
    expectCleanRouting(geometry);

    const loop = geometry.edges.find((edge) => edge.id === 'Incident_Reassess')!;
    const end = geometry.shapes.get('Mitigated')!;
    const axis = direction === 'top-to-bottom' ? 'y' : 'x';
    expectForwardFacingExit(loop.points, geometry.shapes.get('CollectLogs')!, direction);
    expect(Math.max(...loop.points.map((point) => point[axis]))).toBeLessThan(end[axis]);
    for (const { x, y } of loop.points) {
      expect(x).toBeGreaterThan(container.x);
      expect(x).toBeLessThan(container.x + container.width);
      expect(y).toBeGreaterThan(container.y);
      expect(y).toBeLessThan(container.y + container.height);
    }
  });
});
