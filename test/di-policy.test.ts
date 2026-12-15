import { readFile } from 'node:fs/promises';
import BpmnModdle from 'bpmn-moddle';
import { describe, expect, it } from 'vitest';
import { overlaps } from '../src/geometry.js';
import { layoutBpmn, type DiPolicy } from '../src/index.js';
import type { Bounds, Point } from '../src/types.js';
import { directions, edgeMap, inside, parse, shapeMap } from './helpers.js';

function expectEdgeTouchesSource(edge: any, shape: any): void {
  expect(edge.waypoint[0]).toMatchObject({
    x: shape.bounds.x + shape.bounds.width,
    y: shape.bounds.y + shape.bounds.height / 2,
  });
}

function onBorder({ x, y }: Point, bounds: Bounds): boolean {
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  return ((x === bounds.x || x === right) && y >= bounds.y && y <= bottom)
    || ((y === bounds.y || y === bottom) && x >= bounds.x && x <= right);
}

async function retainDi(fixture: string, direction: typeof directions[number], ids: string[],
  update: (shapes: Map<string, any>) => void): Promise<string> {
  const input = await readFile(new URL(`./fixtures/${fixture}.bpmn`, import.meta.url), 'utf8');
  const moddle = new BpmnModdle();
  const definitions = await parse((await layoutBpmn(input, { direction })).xml);
  update(shapeMap(definitions));
  const plane = definitions.diagrams[0].plane;
  plane.planeElement = plane.planeElement.filter((entry: any) => ids.includes(entry.bpmnElement.id));
  return (await moddle.toXML(definitions)).xml;
}

const SIMPLE_BPMN = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  id="Def_Policy" targetNamespace="http://example.com">
  <bpmn:process id="Proc_Policy">
    <bpmn:startEvent id="Start_P" />
    <bpmn:task id="Task_P" name="Work" />
    <bpmn:endEvent id="End_P" />
    <bpmn:sequenceFlow id="SF_P1" sourceRef="Start_P" targetRef="Task_P" />
    <bpmn:sequenceFlow id="SF_P2" sourceRef="Task_P" targetRef="End_P" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diag_Old">
    <bpmndi:BPMNPlane id="Plane_Old" bpmnElement="Proc_Policy">
      <bpmndi:BPMNShape id="Start_P_di" bpmnElement="Start_P">
        <dc:Bounds x="999" y="999" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_P_di" bpmnElement="Task_P">
        <dc:Bounds x="1200" y="980" width="100" height="80" />
      </bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;

const BPMN_WITH_EDGE_DI = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  id="Def_EdgePolicy" targetNamespace="http://example.com">
  <bpmn:process id="Proc_EdgePolicy">
    <bpmn:startEvent id="Edge_Start" />
    <bpmn:endEvent id="Edge_End" />
    <bpmn:sequenceFlow id="Edge_Flow" sourceRef="Edge_Start" targetRef="Edge_End" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Edge_Diagram">
    <bpmndi:BPMNPlane id="Edge_Plane" bpmnElement="Proc_EdgePolicy">
      <bpmndi:BPMNShape id="Edge_Start_di" bpmnElement="Edge_Start">
        <dc:Bounds x="100" y="200" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Edge_End_di" bpmnElement="Edge_End">
        <dc:Bounds x="300" y="400" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="Edge_Flow_di" bpmnElement="Edge_Flow">
        <di:waypoint x="111" y="222" />
        <di:waypoint x="333" y="444" />
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;

describe('diPolicy: replace (default)', () => {
  it('discards all existing DI and generates fresh layout', async () => {
    const result = await layoutBpmn(SIMPLE_BPMN, { diPolicy: 'replace' });
    const shapes = shapeMap(await parse(result.xml));
    expect(shapes.get('Start_P').bounds.x).not.toBe(999);
  });
});

describe('diPolicy: complete', () => {
  it('keeps existing shape positions and only adds DI for new elements', async () => {
    const result = await layoutBpmn(SIMPLE_BPMN, { diPolicy: 'complete' });
    const definitions = await parse(result.xml);
    const shapes = shapeMap(definitions);
    // Start_P had existing DI at x=999 → must be preserved
    expect(shapes.get('Start_P').bounds.x).toBe(999);
    expect(shapes.get('Start_P').bounds.y).toBe(999);
    // Task_P also had existing DI → preserved
    expect(shapes.get('Task_P').bounds.x).toBe(1200);
    // End_P had no existing DI → auto-layout position (not 999)
    expect(shapes.has('End_P')).toBe(true);
    expect(shapes.get('End_P').bounds.x).not.toBe(999);
    expectEdgeTouchesSource(edgeMap(definitions).get('SF_P1'), shapes.get('Start_P'));
  });

  it('preserves existing shape and edge DI exactly for top-to-bottom layout', async () => {
    const result = await layoutBpmn(BPMN_WITH_EDGE_DI, {
      diPolicy: 'complete',
      direction: 'top-to-bottom',
    });
    const definitions = await parse(result.xml);
    const shapes = shapeMap(definitions);
    const edge = edgeMap(definitions).get('Edge_Flow');
    expect(shapes.get('Edge_Start').bounds).toMatchObject({ x: 100, y: 200, width: 36, height: 36 });
    expect(shapes.get('Edge_End').bounds).toMatchObject({ x: 300, y: 400, width: 36, height: 36 });
    expect(edge.waypoint.map(({ x, y }: any) => ({ x, y }))).toEqual([
      { x: 111, y: 222 },
      { x: 333, y: 444 },
    ]);
  });

  it.each(directions)(
    'keeps generated shapes clear of saved positions in %s layout',
    async (direction) => {
      const generated = shapeMap(await parse((await layoutBpmn(SIMPLE_BPMN, { direction })).xml));
      const { x, y } = generated.get('End_P').bounds;
      const input = SIMPLE_BPMN.replace('x="1200" y="980"', `x="${x}" y="${y}"`);
      const shapes = shapeMap(await parse((await layoutBpmn(input, { diPolicy: 'complete', direction })).xml));
      const saved = shapes.get('Task_P').bounds;
      const added = shapes.get('End_P').bounds;

      expect(saved).toMatchObject({ x, y, width: 100, height: 80 });
      expect(added.x >= saved.x + saved.width || added.x + added.width <= saved.x
        || added.y >= saved.y + saved.height || added.y + added.height <= saved.y).toBe(true);
    },
  );
});

describe.each(directions)('partial DI in %s layout', (direction) => {
  const policies: Array<{ name: string; diPolicy: DiPolicy; pins: string[]; keepsRoute: boolean }> = [
    { name: 'complete', diPolicy: 'complete', pins: [], keepsRoute: true },
    { name: 'repair with a pinned shape', diPolicy: 'repair', pins: ['Task_Partial'], keepsRoute: false },
    {
      name: 'repair with a pinned shape and route', diPolicy: 'repair',
      pins: ['Task_Partial', 'Flow_StartToTask'], keepsRoute: true,
    },
  ];

  it.each(policies)('handles saved bounds and routes under $name', async ({ diPolicy, pins, keepsRoute }) => {
    const input = await readFile(new URL('./fixtures/partial-di.bpmn', import.meta.url), 'utf8');
    const original = await parse(input);
    const { xml } = await layoutBpmn(input, { direction, diPolicy, pins });
    const output = await parse(xml);
    const savedShapes = shapeMap(original);
    const shapes = shapeMap(output);
    const edges = edgeMap(output);
    const savedRoute = edgeMap(original).get('Flow_StartToTask').waypoint;
    const route = edges.get('Flow_StartToTask').waypoint;

    for (const id of ['Start_Partial', 'Task_Partial']) {
      expect(shapes.get(id).bounds, id).toEqual(savedShapes.get(id).bounds);
    }
    if (keepsRoute) {
      expect(route).toEqual(savedRoute);
    } else {
      expect(route).not.toEqual(savedRoute);
      expect(route.length).toBeGreaterThanOrEqual(2);
      expect(onBorder(route[0], shapes.get('Start_Partial').bounds)).toBe(true);
      expect(onBorder(route.at(-1), shapes.get('Task_Partial').bounds)).toBe(true);
    }

    const added = edges.get('Flow_TaskToEnd').waypoint;
    expect(added.length).toBeGreaterThanOrEqual(2);
    expect(onBorder(added[0], shapes.get('Task_Partial').bounds)).toBe(true);
    expect(onBorder(added.at(-1), shapes.get('End_Partial').bounds)).toBe(true);
  });

  it('uses the saved route as an obstacle when completing another flow', async () => {
    const source = SIMPLE_BPMN.replace('<bpmn:sequenceFlow id="SF_P2"',
      '<bpmn:sequenceFlow id="SF_Parallel" sourceRef="Start_P" targetRef="Task_P" /><bpmn:sequenceFlow id="SF_P2"');
    const generated = await parse((await layoutBpmn(source, { direction })).xml);
    const edges = edgeMap(generated);
    const saved = edges.get('SF_P1');
    saved.waypoint = edges.get('SF_Parallel').waypoint;
    const plane = generated.diagrams[0].plane;
    plane.planeElement = [...shapeMap(generated).values(), saved];
    const moddle = new BpmnModdle();
    const partial = (await moddle.toXML(generated)).xml;
    const result = await layoutBpmn(partial, { direction, diPolicy: 'complete' });
    const completed = edgeMap(await parse(result.xml));
    expect(completed.get('SF_P1').waypoint).toEqual(saved.waypoint);
    expect(completed.get('SF_Parallel').waypoint).not.toEqual(saved.waypoint);
  });

  it('moves generated lanes and flow nodes along with a pinned pool', async () => {
    const poolId = 'Participant_Shop';
    const input = await retainDi('lanes', direction, [poolId], (shapes) => {
      shapes.get(poolId).bounds.x += 5_000;
      shapes.get(poolId).bounds.y += 6_000;
    });
    const result = await layoutBpmn(input, { direction, diPolicy: 'replace', pins: [poolId] });
    const shapes = shapeMap(await parse(result.xml));
    const pool = shapes.get(poolId).bounds;
    expect(pool).toEqual(shapeMap(await parse(input)).get(poolId).bounds);
    for (const id of ['Lane_Office', 'Lane_Warehouse', 'Lane_Shipping', 'Lane_Empty']) {
      expect(inside(shapes.get(id).bounds, pool), id).toBe(true);
    }
    expect(inside(shapes.get('Register').bounds, shapes.get('Lane_Office').bounds)).toBe(true);
    expect(inside(shapes.get('Ship').bounds, shapes.get('Lane_Shipping').bounds)).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('fits generated lanes into a smaller saved pool when the tasks still fit', async () => {
    const poolId = 'Participant_Shop';
    const input = await retainDi('lanes', direction, [poolId], (shapes) => {
      const crossSize = direction === 'left-to-right' ? 'height' : 'width';
      shapes.get(poolId).bounds[crossSize] = 400;
    });
    const result = await layoutBpmn(input, { direction, diPolicy: 'repair' });
    const shapes = shapeMap(await parse(result.xml));
    const pool = shapes.get(poolId).bounds;
    expect(pool).toEqual(shapeMap(await parse(input)).get(poolId).bounds);
    for (const id of ['Lane_Office', 'Lane_Warehouse', 'Lane_Shipping', 'Lane_Empty']) {
      expect(inside(shapes.get(id).bounds, pool), id).toBe(true);
    }
    expect(inside(shapes.get('Register').bounds, shapes.get('Lane_Office').bounds)).toBe(true);
    expect(inside(shapes.get('Ship').bounds, shapes.get('Lane_Shipping').bounds)).toBe(true);
    expect(result.diagnostics.filter(({ code }) => code === 'DI_LAYOUT_CONFLICT')).toEqual([]);
  });

  it('fits a crowded lane inside its moved parent without changing the saved route', async () => {
    const savedIds = ['Lane_Operations', 'Task_A', 'Flow_1'];
    const input = await retainDi('nested-lanes', direction, savedIds, (shapes) => {
      const { bounds: parent } = shapes.get('Lane_Operations');
      parent.x += 5_000;
      parent.y += 6_000;
      const { bounds: start } = shapes.get('Start');
      Object.assign(shapes.get('Task_A').bounds, { x: start.x + 5_000, y: start.y + 6_000 });
    });
    const result = await layoutBpmn(input, { direction, diPolicy: 'complete' });
    const original = await parse(input);
    const output = await parse(result.xml);
    const shapes = shapeMap(output);
    const lane = shapes.get('Lane_Team_A').bounds;
    const start = shapes.get('Start').bounds;
    const saved = shapes.get('Task_A').bounds;
    expect(saved).toEqual(shapeMap(original).get('Task_A').bounds);
    expect(inside(lane, shapes.get('Lane_Operations').bounds)).toBe(true);
    expect(inside(start, lane) && inside(saved, lane)).toBe(true);
    expect(overlaps(start, saved)).toBe(false);
    expect(edgeMap(output).get('Flow_1').waypoint).toEqual(edgeMap(original).get('Flow_1').waypoint);
    expect(result.diagnostics.filter(({ code }) => code === 'DI_LAYOUT_CONFLICT')).toEqual([
      expect.objectContaining({ elementId: 'Flow_1', severity: 'warning' }),
    ]);
  });

  it('reports an impossible saved lane without moving it or dropping a task', async () => {
    const laneId = 'Lane_Team_A';
    const input = await retainDi('nested-lanes', direction, [laneId], (shapes) => {
      Object.assign(shapes.get(laneId).bounds, { width: 20, height: 20 });
    });
    const result = await layoutBpmn(input, { direction, diPolicy: 'repair' });
    const shapes = shapeMap(await parse(result.xml));
    expect(shapes.get(laneId).bounds).toEqual(shapeMap(await parse(input)).get(laneId).bounds);
    expect(shapes.has('Task_A')).toBe(true);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'warning', code: 'DI_LAYOUT_CONFLICT', elementId: 'Task_A',
    }));
  });

  it('places generated ancestor lanes around a pinned leaf task', async () => {
    const id = 'Task_B';
    const input = await retainDi('nested-lanes', direction, [id], (shapes) => {
      shapes.get(id).bounds.x += 5_000;
      shapes.get(id).bounds.y += 6_000;
    });
    const result = await layoutBpmn(input, { direction, diPolicy: 'replace', pins: [id] });
    const shapes = shapeMap(await parse(result.xml));
    expect(shapes.get(id).bounds).toEqual(shapeMap(await parse(input)).get(id).bounds);
    expect(inside(shapes.get(id).bounds, shapes.get('Lane_Team_B').bounds)).toBe(true);
    expect(inside(shapes.get('Lane_Team_B').bounds, shapes.get('Lane_Operations').bounds)).toBe(true);
    expect(overlaps(shapes.get('Lane_Team_A').bounds, shapes.get('Lane_Team_B').bounds)).toBe(false);
  });

  it('fits a generated inner subprocess inside a moved outer subprocess', async () => {
    const source = await readFile(new URL('./fixtures/subprocess.bpmn', import.meta.url), 'utf8');
    const task = '<bpmn:task id="SubTask" name="Work" />';
    const input = source.replace(task, '<bpmn:subProcess id="Inner"><bpmn:task id="DeepTask" /></bpmn:subProcess>' + task);
    const moddle = new BpmnModdle();
    const generated = await parse((await layoutBpmn(input, { direction })).xml);
    const outer = shapeMap(generated).get('SP1');
    expect(outer.isExpanded).toBe(true);
    outer.bounds.x += 5_000;
    outer.bounds.y += 6_000;
    generated.diagrams[0].plane.planeElement = [outer];
    const saved = (await moddle.toXML(generated)).xml;
    const result = await layoutBpmn(saved, { direction, diPolicy: 'repair', pins: ['SP1'] });
    const shapes = shapeMap(await parse(result.xml));
    expect(shapes.get('SP1').bounds).toEqual(outer.bounds);
    expect(inside(shapes.get('Inner').bounds, shapes.get('SP1').bounds)).toBe(true);
    expect(inside(shapes.get('DeepTask').bounds, shapes.get('Inner').bounds)).toBe(true);
    expect(result.diagnostics.filter(({ code }) => code === 'DI_LAYOUT_CONFLICT')).toEqual([]);
  });
});

describe('subprocess expansion', () => {
  it.each([
    { diPolicy: 'complete', expansion: ' isExpanded="false"' },
    { diPolicy: 'repair', expansion: '' },
  ] as const)('preserves a collapsed subprocess under $diPolicy', async ({ diPolicy, expansion }) => {
    const input = SIMPLE_BPMN.replace('<bpmn:task id="Task_P" name="Work" />',
      '<bpmn:subProcess id="Task_P" name="Work"><bpmn:task id="Inner" /></bpmn:subProcess>')
      .replace('bpmnElement="Task_P">', `bpmnElement="Task_P"${expansion}>`);
    const definitions = await parse((await layoutBpmn(input, { diPolicy })).xml);
    const shapes = shapeMap(definitions);
    const subprocess = definitions.rootElements[0].flowElements.find((element: any) => element.id === 'Task_P');

    expect(shapes.get('Task_P').isExpanded).toBe(false);
    expect(shapes.get('Task_P').bounds).toMatchObject({ x: 1200, y: 980, width: 100, height: 80 });
    expect(shapes.has('Inner')).toBe(false);
    expect(subprocess.flowElements.map((element: any) => element.id)).toEqual(['Inner']);

    const fresh = shapeMap(await parse((await layoutBpmn(input)).xml));
    expect(fresh.get('Task_P').isExpanded).toBe(true);
    expect(fresh.has('Inner')).toBe(true);
  });
});

describe('diPolicy: repair', () => {
  it('replaces invalid (zero/negative) bounds with computed layout', async () => {
    const withInvalidDi = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  id="Def_Invalid" targetNamespace="http://example.com">
  <bpmn:process id="Proc_Invalid">
    <bpmn:startEvent id="Inv_Start" />
    <bpmn:task id="Inv_Task" name="Work" />
    <bpmn:endEvent id="Inv_End" />
    <bpmn:sequenceFlow id="Inv_SF1" sourceRef="Inv_Start" targetRef="Inv_Task" />
    <bpmn:sequenceFlow id="Inv_SF2" sourceRef="Inv_Task" targetRef="Inv_End" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diag_Invalid">
    <bpmndi:BPMNPlane id="Plane_Invalid" bpmnElement="Proc_Invalid">
      <bpmndi:BPMNShape id="Inv_Start_di" bpmnElement="Inv_Start">
        <dc:Bounds x="200" y="200" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Inv_Task_di" bpmnElement="Inv_Task">
        <dc:Bounds x="0" y="0" width="-1" height="-1" />
      </bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;
    const result = await layoutBpmn(withInvalidDi, { diPolicy: 'repair' });
    const shapes = shapeMap(await parse(result.xml));
    // Valid existing bounds preserved
    expect(shapes.get('Inv_Start').bounds.x).toBe(200);
    expect(shapes.get('Inv_Start').bounds.y).toBe(200);
    // Invalid bounds replaced with computed layout (positive width/height)
    const taskBounds = shapes.get('Inv_Task').bounds;
    expect(taskBounds.width).toBeGreaterThan(0);
    expect(taskBounds.height).toBeGreaterThan(0);
  });
});

describe('pins', () => {
  it('preserves pinned element positions regardless of policy', async () => {
    const result = await layoutBpmn(SIMPLE_BPMN, { diPolicy: 'replace', pins: ['Start_P'] });
    const definitions = await parse(result.xml);
    const shapes = shapeMap(definitions);
    // Pinned element keeps existing DI
    expect(shapes.get('Start_P').bounds.x).toBe(999);
    // Non-pinned element gets fresh layout
    expect(shapes.get('Task_P').bounds.x).not.toBe(1200);
    expectEdgeTouchesSource(edgeMap(definitions).get('SF_P1'), shapes.get('Start_P'));
  });

  it.each(directions)('moves generated subprocess content with a pinned container in %s layout', async (direction) => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
        id="Def_Pinned_Sub" targetNamespace="http://example.com">
        <bpmn:process id="Proc_Pinned_Sub">
          <bpmn:subProcess id="Pinned_Sub"><bpmn:task id="Generated_Child" /></bpmn:subProcess>
        </bpmn:process>
        <bpmndi:BPMNDiagram id="Pinned_Sub_Diagram">
          <bpmndi:BPMNPlane id="Pinned_Sub_Plane" bpmnElement="Proc_Pinned_Sub">
            <bpmndi:BPMNShape id="Pinned_Sub_di" bpmnElement="Pinned_Sub">
              <dc:Bounds x="900" y="700" width="290" height="290" />
            </bpmndi:BPMNShape>
          </bpmndi:BPMNPlane>
        </bpmndi:BPMNDiagram>
      </bpmn:definitions>`;
    const definitions = await parse((await layoutBpmn(xml, { direction, pins: ['Pinned_Sub'] })).xml);
    const shapes = shapeMap(definitions);

    expect(shapes.get('Pinned_Sub').bounds).toMatchObject({ x: 900, y: 700 });
    expect(inside(shapes.get('Generated_Child').bounds, shapes.get('Pinned_Sub').bounds)).toBe(true);
  });

  it('preserves rank order when fitting generated tasks into a narrower saved lane', async () => {
    const partial = await readFile(new URL('../docs/examples/order-approval-partial.bpmn', import.meta.url), 'utf8');
    const result = await layoutBpmn(partial, { diPolicy: 'repair' });
    expect(result.diagnostics).toEqual([]);
    const shapes = shapeMap(await parse(result.xml));
    const lane = shapes.get('Lane_Requester').bounds;
    const read = shapes.get('ReadComments').bounds;
    const revise = shapes.get('ReviseOrder').bounds;
    expect(inside(read, lane)).toBe(true);
    expect(inside(revise, lane)).toBe(true);
    expect(read.x + read.width).toBeLessThan(revise.x);

    // Generalized compression: 3 generated tasks in a 380px-wide saved lane still preserve rank order.
    const tightXml = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" targetNamespace="urn:tight-lane">
      <bpmn:process id="P">
        <bpmn:laneSet id="LS"><bpmn:lane id="L"><bpmn:flowNodeRef>A</bpmn:flowNodeRef><bpmn:flowNodeRef>B</bpmn:flowNodeRef><bpmn:flowNodeRef>C</bpmn:flowNodeRef></bpmn:lane></bpmn:laneSet>
        <bpmn:task id="A" /><bpmn:task id="B" /><bpmn:task id="C" />
        <bpmn:sequenceFlow id="F1" sourceRef="A" targetRef="B" />
        <bpmn:sequenceFlow id="F2" sourceRef="B" targetRef="C" />
      </bpmn:process>
      <bpmndi:BPMNDiagram id="D"><bpmndi:BPMNPlane id="Pl" bpmnElement="P">
        <bpmndi:BPMNShape id="L_di" bpmnElement="L" isHorizontal="true"><dc:Bounds x="50" y="50" width="380" height="140" /></bpmndi:BPMNShape>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
    </bpmn:definitions>`;
    const tightShapes = shapeMap(await parse((await layoutBpmn(tightXml, { diPolicy: 'complete' })).xml));
    const laneBounds = tightShapes.get('L').bounds;
    const a = tightShapes.get('A').bounds;
    const b = tightShapes.get('B').bounds;
    const c = tightShapes.get('C').bounds;
    expect(inside(a, laneBounds) && inside(b, laneBounds) && inside(c, laneBounds)).toBe(true);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x);
    expect(b.x + b.width).toBeLessThanOrEqual(c.x);
  });
});
