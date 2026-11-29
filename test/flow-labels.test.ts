import { readFile } from 'node:fs/promises';
import BpmnModdle from 'bpmn-moddle';
import { describe, expect, it } from 'vitest';
import { layoutBpmn, type DiPolicy } from '../src/index.js';
import type { Bounds, Point } from '../src/types.js';

const directions = ['left-to-right', 'top-to-bottom'] as const;
const savedLabel = { x: 165, y: 165, width: 54, height: 18 };

function fixture(name: string): Promise<string> {
  return readFile(new URL(`./fixtures/${name}.bpmn`, import.meta.url), 'utf8');
}

async function plane(xml: string): Promise<any[]> {
  const { rootElement, warnings } = await new BpmnModdle().fromXML(xml);
  expect(warnings.map((warning) => warning.message)).toEqual([]);
  return rootElement.diagrams[0].plane.planeElement;
}

function gap(a: Bounds, b: Bounds): number {
  return Math.hypot(
    Math.max(b.x - a.x - a.width, a.x - b.x - b.width, 0),
    Math.max(b.y - a.y - a.height, a.y - b.y - b.height, 0),
  );
}

function expectNearRoute(label: Bounds, waypoints: Point[]): void {
  const segmentGaps = waypoints.slice(1).map((end, index) => {
    const start = waypoints[index];
    return gap(label, {
      x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
    });
  });
  const distance = Math.min(...segmentGaps);
  expect(distance).toBeGreaterThanOrEqual(3);
  expect(distance).toBeLessThanOrEqual(29);
}

describe.each(directions)('flow labels in %s layout', (direction) => {
  it.each([
    { name: 'single-process', ids: ['Flow_3', 'Flow_4'] },
    { name: 'collaboration', ids: ['MF_Order', 'MF_Confirm', 'MF_Request', 'MF_Delivery'] },
  ])('places readable labels for named flows in $name', async ({ name, ids }) => {
    const input = await fixture(name);
    const result = await layoutBpmn(input, { direction });
    expect((await layoutBpmn(input, { direction })).xml).toBe(result.xml);
    expect(result.diagnostics).toEqual([]);
    const elements = await plane(result.xml);
    const edges = elements.filter((element) => element.$type === 'bpmndi:BPMNEdge');
    const shapes = elements.filter((element) => element.$type === 'bpmndi:BPMNShape'
      && !element.bpmnElement.processRef);
    const labeled = edges.filter((edge) => edge.label?.bounds);
    expect(labeled.map((edge) => edge.bpmnElement.id)).toEqual(ids);

    for (const [index, edge] of labeled.entries()) {
      const bounds = edge.label.bounds;
      expect(bounds.width).toBeGreaterThan(0);
      expect(bounds.height).toBeGreaterThan(0);
      expectNearRoute(bounds, edge.waypoint);
      for (const shape of shapes) expect(gap(bounds, shape.bounds), shape.bpmnElement.id).toBeGreaterThanOrEqual(3);
      for (const other of labeled.slice(0, index)) expect(gap(bounds, other.label.bounds)).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps a child flow label inside its expanded subprocess', async () => {
    const { xml, diagnostics } = await layoutBpmn(await fixture('subprocess'), { direction });
    expect(diagnostics).toEqual([]);
    const elements = await plane(xml);
    const container = elements.find((element) => element.bpmnElement.id === 'SP1').bounds;
    const edge = elements.find((element) => element.bpmnElement.id === 'SubFlow1');
    const label = edge.label.bounds;
    expect(label.x).toBeGreaterThanOrEqual(container.x);
    expect(label.y).toBeGreaterThanOrEqual(container.y);
    expect(label.x + label.width).toBeLessThanOrEqual(container.x + container.width);
    expect(label.y + label.height).toBeLessThanOrEqual(container.y + container.height);
    expectNearRoute(label, edge.waypoint);
  });

  it.each<{
    diPolicy: DiPolicy; pins: string[]; preserved: boolean;
  }>([
    { diPolicy: 'complete', pins: [], preserved: true },
    { diPolicy: 'repair', pins: [], preserved: false },
    { diPolicy: 'repair', pins: ['Flow_StartToTask'], preserved: true },
    { diPolicy: 'replace', pins: [], preserved: false },
    { diPolicy: 'replace', pins: ['Flow_StartToTask'], preserved: true },
  ])('handles saved bounds with $diPolicy and pins $pins', async ({ diPolicy, pins, preserved }) => {
    const input = await fixture('partial-di');
    const { xml, diagnostics } = await layoutBpmn(input, { direction, diPolicy, pins });
    expect(diagnostics).toEqual([]);
    const elements = await plane(xml);
    const saved = elements.find((element) => element.bpmnElement.id === 'Flow_StartToTask');
    const added = elements.find((element) => element.bpmnElement.id === 'Flow_TaskToEnd');
    expectNearRoute(added.label.bounds, added.waypoint);
    if (preserved) {
      expect(saved.label.bounds).toMatchObject(savedLabel);
    } else {
      expect(saved.label.bounds).not.toMatchObject(savedLabel);
      expectNearRoute(saved.label.bounds, saved.waypoint);
    }
  });
});

it('generates fresh bounds when the saved label has invalid dimensions', async () => {
  const input = (await fixture('partial-di')).replace('width="54" height="18"', 'width="0" height="18"');
  const { xml } = await layoutBpmn(input, { diPolicy: 'complete' });
  const saved = (await plane(xml)).find((element) => element.bpmnElement.id === 'Flow_StartToTask');
  expect(saved.waypoint[0]).toMatchObject({ x: 126, y: 200 });
  expectNearRoute(saved.label.bounds, saved.waypoint);
});

it('reports a crowded saved route and leaves its geometry intact', async () => {
  const input = (await fixture('partial-di'))
    .replace('x="400" y="160" width="100" height="80"', 'x="100" y="50" width="500" height="220"')
    .replace(/\s*<bpmndi:BPMNLabel>.*<\/bpmndi:BPMNLabel>/u, '');
  const { xml, diagnostics } = await layoutBpmn(input, { diPolicy: 'complete' });
  expect(diagnostics).toContainEqual(expect.objectContaining({
    code: 'FLOW_LABEL_UNPLACED', elementId: 'Flow_StartToTask', severity: 'warning',
  }));
  const saved = (await plane(xml)).find((element) => element.bpmnElement.id === 'Flow_StartToTask');
  expect(saved.label).toBeUndefined();
  expect(saved.waypoint).toMatchObject([
    { x: 126, y: 200 }, { x: 245, y: 200 }, { x: 245, y: 175 }, { x: 400, y: 175 },
  ]);
});
