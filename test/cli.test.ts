import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import BpmnModdle from 'bpmn-moddle';
import { describe, expect, it } from 'vitest';

const exec = promisify(execFile);
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

async function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    return { code: 0, ...await exec(process.execPath, [resolve('dist/cli.js'), ...args]) };
  } catch (error) {
    const result = error as { code: unknown; stdout: string; stderr: string };
    if (typeof result.code !== 'number') throw error;
    return { code: result.code, stdout: result.stdout, stderr: result.stderr };
  }
}

async function writeInput(xml: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-check-'));
  const input = join(directory, 'input.bpmn');
  await writeFile(input, xml, 'utf8');
  return input;
}

describe('CLI', () => {
  it('writes a parseable BPMN file and reports layout counts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const output = join(directory, 'layouted.bpmn');
    const result = await exec(process.execPath, [
      resolve('dist/cli.js'),
      join(fixtures, 'lanes.bpmn'),
      '--output', output,
      '--spacing', 'compact',
    ]);
    expect(result.stderr).toContain('11 shapes, 5 edges');
    const xml = await readFile(output, 'utf8');
    const definitions = (await new BpmnModdle().fromXML(xml)).rootElement;
    expect(definitions.diagrams[0].plane.bpmnElement.id).toBe('Collaboration_Order');
  });

  it.each(['--direction', '--spacing', '--di-policy'])('rejects a missing value for %s', async (option) => {
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const output = join(directory, 'layouted.bpmn');
    await expect(exec(process.execPath, [
      resolve('dist/cli.js'),
      join(fixtures, 'single-process.bpmn'),
      '--output', output,
      option,
    ])).rejects.toMatchObject({
      stderr: expect.stringContaining(`Missing value for ${option}`),
    });
  });

  it('passes comma-separated pins to the layout API', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const input = join(directory, 'input.bpmn');
    const output = join(directory, 'layouted.bpmn');
    await writeFile(input, `<?xml version="1.0" encoding="UTF-8"?>
      <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
        id="Definitions_Pins" targetNamespace="http://example.com">
        <bpmn:process id="Process_Pins">
          <bpmn:startEvent id="Start_Pinned" />
          <bpmn:task id="Task_Fresh" />
          <bpmn:sequenceFlow id="Flow_1" sourceRef="Start_Pinned" targetRef="Task_Fresh" />
        </bpmn:process>
        <bpmndi:BPMNDiagram id="Diagram_Old">
          <bpmndi:BPMNPlane id="Plane_Old" bpmnElement="Process_Pins">
            <bpmndi:BPMNShape id="Start_Pinned_di" bpmnElement="Start_Pinned">
              <dc:Bounds x="999" y="888" width="36" height="36" />
            </bpmndi:BPMNShape>
          </bpmndi:BPMNPlane>
        </bpmndi:BPMNDiagram>
      </bpmn:definitions>`, 'utf8');

    await exec(process.execPath, [
      resolve('dist/cli.js'), input, '--output', output, '--pins', 'Start_Pinned,Task_Fresh',
    ]);
    const definitions = (await new BpmnModdle().fromXML(await readFile(output, 'utf8'))).rootElement;
    const pinned = definitions.diagrams[0].plane.planeElement
      .find((element: any) => element.bpmnElement?.id === 'Start_Pinned');
    expect(pinned.bounds).toMatchObject({ x: 999, y: 888 });
  });
});

describe('structured CLI reports', () => {
  it('prints one JSON layout report with metrics and diagnostic element IDs', async () => {
    const source = await readFile(join(fixtures, 'lanes.bpmn'), 'utf8');
    const input = await writeInput(source.replace('<bpmn:flowNodeRef>Start</bpmn:flowNodeRef>', ''));
    const output = join(dirname(input), 'layouted.bpmn');
    const result = await cli(input, '--output', output, '--json');
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'written',
      metrics: { shapeCount: 11, edgeCount: 5 },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'UNASSIGNED_LANE_NODE', elementId: 'Start', severity: 'warning' }),
      ]),
    });
    expect(await readFile(output, 'utf8')).toContain('<bpmndi:BPMNDiagram');
  });

  it('returns structured failures when layout cannot write the output file', async () => {
    const input = join(fixtures, 'lanes.bpmn');
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const failed = await cli(input, '--output', directory, '--json');
    expect(failed.code).toBe(1);
    expect(failed.stderr).toBe('');
    expect(JSON.parse(failed.stdout)).toMatchObject({
      status: 'error', diagnostics: [{ severity: 'error', code: 'OUTPUT_WRITE_FAILED' }],
    });
  });
});

describe('--check', () => {
  it('reports partial DI by BPMN element ID and leaves the input intact', async () => {
    const original = await readFile(join(fixtures, 'partial-di.bpmn'), 'utf8');
    const input = await writeInput(original);
    const result = await cli('--check', input, '--json');
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'needs-layout',
      diagnostics: [
        { severity: 'error', code: 'MISSING_DI_SHAPE', elementId: 'End_Partial' },
        { severity: 'error', code: 'MISSING_DI_EDGE', elementId: 'Flow_TaskToEnd' },
      ],
    });
    expect(await readFile(input, 'utf8')).toBe(original);
    expect(await readdir(dirname(input))).toEqual(['input.bpmn']);
  });

  it('reports a missing collaboration plane and accepts it after layout', async () => {
    const input = join(fixtures, 'collaboration.bpmn');
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const output = join(directory, 'collaboration.bpmn');
    const missing = await cli(input, '--check', '--json');
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      status: 'needs-layout', diagnostics: [{ code: 'MISSING_DIAGRAM', elementId: 'Collab_OrderFulfillment' }],
    });
    expect((await cli(input, '--output', output)).code).toBe(0);
    const valid = await cli(output, '--check', '--json');
    expect(valid.code).toBe(0);
    expect(valid.stderr).toBe('');
    expect(JSON.parse(valid.stdout)).toEqual({ status: 'valid', diagnostics: [] });
    expect(await cli(output, '--check')).toMatchObject({
      code: 0, stdout: '', stderr: expect.stringContaining('usable DI'),
    });
  });

  it('distinguishes invalid saved geometry from broken BPMN', async () => {
    const partial = await readFile(join(fixtures, 'partial-di.bpmn'), 'utf8');
    const invalid = partial
      .replace('width="100" height="80"', 'width="0" height="80"')
      .replace('x="126" y="200"', 'x="NaN" y="200"')
      .replace('width="54" height="18"', 'width="54" height="-1"');
    const result = await cli(await writeInput(invalid), '--check', '--json');
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'needs-layout',
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_SHAPE_BOUNDS', elementId: 'Task_Partial' }),
        expect.objectContaining({ code: 'INVALID_EDGE_WAYPOINTS', elementId: 'Flow_StartToTask' }),
        expect.objectContaining({ code: 'INVALID_EDGE_LABEL_BOUNDS', elementId: 'Flow_StartToTask' }),
      ]),
    });

    const badReference = partial.replace('bpmnElement="Task_Partial"', 'bpmnElement="Missing"');
    const unresolved = await cli(await writeInput(badReference), '--check', '--json');
    expect(unresolved.code).toBe(1);
    expect(JSON.parse(unresolved.stdout).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'UNRESOLVED_DI_REFERENCE', elementId: 'Task_Partial_di' }),
    ]));
  });

  it('distinguishes repairable duplicate DI IDs from duplicate semantic IDs', async () => {
    const original = await readFile(join(fixtures, 'partial-di.bpmn'), 'utf8');
    const duplicateDi = original.replace('id="Task_Partial_di"', 'id="Start_Partial_di"')
      .replaceAll('bpmndi:', 'diagram:').replace('xmlns:bpmndi=', 'xmlns:diagram=');
    const input = await writeInput(duplicateDi);
    const check = await cli(input, '--check', '--json');
    expect(check.code).toBe(1);
    expect(JSON.parse(check.stdout)).toMatchObject({
      status: 'needs-layout',
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ severity: 'error', code: 'DUPLICATE_DI_ID', elementId: 'Start_Partial_di' }),
      ]),
    });
    const output = join(dirname(input), 'repaired.bpmn');
    expect((await cli(input, '--output', output, '--di-policy', 'repair')).code).toBe(0);
    expect((await cli(output, '--check', '--json')).code).toBe(0);

    const duplicateSemantic = original.replace('id="Task_Partial"', 'id="Start_Partial"');
    const invalid = await cli(await writeInput(duplicateSemantic), '--check', '--json');
    expect(invalid.code).toBe(2);
    expect(JSON.parse(invalid.stdout)).toMatchObject({ status: 'invalid-input' });
  });

  it('reports a collapsed route and regenerates it in complete mode', async () => {
    const source = join(fixtures, 'partial-di.bpmn');
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const output = join(directory, 'layouted.bpmn');
    expect((await cli(source, '--output', output)).code).toBe(0);
    const moddle = new BpmnModdle();
    const { rootElement } = await moddle.fromXML(await readFile(output, 'utf8'));
    const entries = rootElement.diagrams[0].plane.planeElement;
    const edge = entries.find((entry: any) => entry.bpmnElement.id === 'Flow_StartToTask');
    const { x, y } = edge.waypoint[0];
    edge.waypoint = [moddle.create('dc:Point', { x, y }), moddle.create('dc:Point', { x, y })];
    const input = await writeInput((await moddle.toXML(rootElement)).xml);

    const check = await cli(input, '--check', '--json');
    expect(check.code).toBe(1);
    expect(JSON.parse(check.stdout)).toMatchObject({
      status: 'needs-layout',
      diagnostics: [{ code: 'INVALID_EDGE_WAYPOINTS', elementId: 'Flow_StartToTask' }],
    });
    expect((await cli(input, '--output', output, '--di-policy', 'complete')).code).toBe(0);
    expect((await cli(output, '--check', '--json')).code).toBe(0);
  });

  it('rejects a shape depicting a flow even when the correct edge exists', async () => {
    const source = join(fixtures, 'partial-di.bpmn');
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const output = join(directory, 'layouted.bpmn');
    expect((await cli(source, '--output', output)).code).toBe(0);
    const moddle = new BpmnModdle();
    const { rootElement } = await moddle.fromXML(await readFile(output, 'utf8'));
    const entries = rootElement.diagrams[0].plane.planeElement;
    const edge = entries.find((entry: any) => entry.bpmnElement.id === 'Flow_StartToTask');
    entries.push(moddle.create('bpmndi:BPMNShape', {
      id: 'IncorrectFlowShape',
      bpmnElement: edge.bpmnElement,
      bounds: moddle.create('dc:Bounds', { x: 10, y: 10, width: 100, height: 80 }),
    }));
    const input = await writeInput((await moddle.toXML(rootElement)).xml);
    const check = await cli(input, '--check', '--json');
    expect(check.code).toBe(1);
    expect(JSON.parse(check.stdout)).toMatchObject({
      status: 'needs-layout',
      diagnostics: [{ code: 'INVALID_DI_ELEMENT_TYPE', elementId: 'Flow_StartToTask' }],
    });
  });

  it('requires coverage on the right diagram when multiple processes exist', async () => {
    const partial = await readFile(join(fixtures, 'partial-di.bpmn'), 'utf8');
    const source = partial.replace('</bpmn:definitions>',
      '<bpmn:process id="Process_Other"><bpmn:startEvent id="Start_Other" /></bpmn:process></bpmn:definitions>');
    const input = await writeInput(source);
    const output = join(dirname(input), 'complete.bpmn');
    const missing = await cli(input, '--check', '--json');
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stdout).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'MISSING_DIAGRAM', elementId: 'Process_Other' }),
    ]));

    expect((await cli(input, '--output', output)).code).toBe(0);
    expect((await cli(output, '--check', '--json')).code).toBe(0);
    const wrongPlane = (await readFile(output, 'utf8')).replace('bpmnElement="Start_Partial"', 'bpmnElement="Start_Other"');
    const misplaced = await cli(await writeInput(wrongPlane), '--check', '--json');
    expect(misplaced.code).toBe(1);
    expect(JSON.parse(misplaced.stdout).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'DI_ELEMENT_WRONG_PLANE', elementId: 'Start_Other' }),
    ]));
  });

  it('accepts a collapsed subprocess without child DI', async () => {
    const source = join(fixtures, 'subprocess.bpmn');
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const output = join(directory, 'layouted.bpmn');
    expect((await cli(source, '--output', output)).code).toBe(0);
    const parsed = await new BpmnModdle().fromXML(await readFile(output, 'utf8'));
    const plane = parsed.rootElement.diagrams[0].plane;
    plane.planeElement.find((entry: any) => entry.bpmnElement.id === 'SP1').isExpanded = false;
    plane.planeElement = plane.planeElement.filter((entry: any) => !entry.bpmnElement.id.startsWith('Sub'));
    const { xml } = await new BpmnModdle().toXML(parsed.rootElement);
    const result = await cli(await writeInput(xml), '--check', '--json');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ status: 'valid', diagnostics: [] });
  });

  it.each([true, false])('checks expansion separately for each view (complete collapsed view: %s)', async (complete) => {
    const source = join(fixtures, 'subprocess.bpmn');
    const directory = await mkdtemp(join(tmpdir(), 'bpmn-di-gen-'));
    const output = join(directory, 'layouted.bpmn');
    expect((await cli(source, '--output', output)).code).toBe(0);

    const moddle = new BpmnModdle();
    const xml = await readFile(output, 'utf8');
    const { rootElement } = await moddle.fromXML(xml);
    const second = (await moddle.fromXML(xml)).rootElement.diagrams[0];
    second.id += '_second';
    second.plane.id += '_second';
    for (const entry of second.plane.planeElement) entry.id += '_second';

    const [collapsedView, expandedView] = complete
      ? [rootElement.diagrams[0], second]
      : [second, rootElement.diagrams[0]];
    for (const diagram of [collapsedView, expandedView]) {
      diagram.plane.planeElement = diagram.plane.planeElement
        .filter((entry: any) => !entry.bpmnElement.id.startsWith('Sub'));
    }
    collapsedView.plane.planeElement.find((entry: any) => entry.bpmnElement.id === 'SP1').isExpanded = false;
    if (!complete) {
      collapsedView.plane.planeElement = collapsedView.plane.planeElement
        .filter((entry: any) => entry.bpmnElement.id !== 'End_SP');
    }
    rootElement.diagrams.push(second);

    const input = await writeInput((await moddle.toXML(rootElement)).xml);
    const result = await cli(input, '--check', '--json');
    expect(result.code).toBe(complete ? 0 : 1);
    expect(JSON.parse(result.stdout)).toMatchObject(complete
      ? { status: 'valid', diagnostics: [] }
      : { status: 'needs-layout', diagnostics: [{ code: 'MISSING_DI_SHAPE', elementId: 'End_SP' }] });
  });

  it('returns status 2 for malformed XML and unresolved semantic flow references', async () => {
    const malformed = await cli(await writeInput('<broken>'), '--check', '--json');
    expect(malformed.code).toBe(2);
    expect(JSON.parse(malformed.stdout)).toMatchObject({
      status: 'invalid-input', diagnostics: [{ code: 'INVALID_BPMN' }],
    });

    const original = await readFile(join(fixtures, 'partial-di.bpmn'), 'utf8');
    const brokenFlow = original.replace('targetRef="End_Partial"', 'targetRef="Missing"');
    const result = await cli(await writeInput(brokenFlow), '--check', '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'invalid-input',
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_SEQUENCE_FLOW', elementId: 'Flow_TaskToEnd' }),
      ]),
    });
  });

  it('returns status 3 for check usage and file failures', async () => {
    const input = await writeInput('<broken>');
    const output = join(dirname(input), 'unwritten.bpmn');
    const invalid = await cli(input, '--check', '--output', output, '--json');
    expect(invalid.code).toBe(3);
    expect(JSON.parse(invalid.stdout)).toMatchObject({ status: 'error', diagnostics: [{ code: 'INVALID_ARGUMENTS' }] });
    expect(await readdir(dirname(input))).toEqual(['input.bpmn']);

    const absent = await cli(output, '--check', '--json');
    expect(absent.code).toBe(3);
    expect(JSON.parse(absent.stdout)).toMatchObject({ status: 'error', diagnostics: [{ code: 'INPUT_READ_FAILED' }] });
  });
});
