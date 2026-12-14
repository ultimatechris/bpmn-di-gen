import { describe, expect, it } from 'vitest';
import { checkDi } from '../src/check-di.js';
import { BpmnLayoutError, layoutBpmn } from '../src/index.js';
import { fixture, inside, parse, shapeMap } from './helpers.js';

function processXml(content: string): string {
  return `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" targetNamespace="urn:limits">
    <bpmn:process id="Process_Limits">${content}</bpmn:process></bpmn:definitions>`;
}

describe('diagnostics and errors', () => {
  it('rejects empty and malformed XML with a domain error', async () => {
    await expect(layoutBpmn('')).rejects.toBeInstanceOf(BpmnLayoutError);
    const malformed = layoutBpmn('<broken>');
    await expect(malformed).rejects.toBeInstanceOf(BpmnLayoutError);
    await expect(malformed).rejects.toHaveProperty('cause', expect.any(Error));
  });

  it.each([
    ['a second root element', (xml: string) => xml + '<extra />'],
    ['text outside the root element', (xml: string) => 'extra text' + xml],
    ['a duplicate attribute', (xml: string) => xml.replace('id="Task"', 'id="Task" id="Other"')],
    ['duplicate namespaced attributes', (xml: string) => xml.replace('id="Task"',
      'id="Task" xmlns:a="urn:vendor" xmlns:b="urn:vendor" a:flag="true" b:flag="true"')],
    ['an XML declaration after the root element', (xml: string) => xml + '<?xml version="1.0"?>'],
    ['an XML declaration after whitespace', (xml: string) => ' <?xml version="1.0"?>' + xml],
    ['an undefined XML entity', (xml: string) => xml.replace('id="Task"', 'id="Task" name="&undefinedEntity;"')],
    ['an illegal XML control character', (xml: string) => xml.replace('id="Task"', 'id="Task" name="a\u0001b"')],
    ['an unpaired UTF-16 surrogate', (xml: string) => xml.replace('id="Task"', 'id="Task" name="\uD800A"')],
    ['a DOCTYPE declaration', (xml: string) => '<!DOCTYPE definitions>' + xml],
  ])('rejects %s before generating layout', async (_name, mutate) => {
    const xml = processXml('<bpmn:task id="Task" />');
    await expect(layoutBpmn(mutate(xml))).rejects.toThrow('Unable to parse BPMN XML');
  });

  it('preserves supplementary Unicode character references and XML numeric booleans', async () => {
    const xml = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
        xmlns:x="urn:test"
        targetNamespace="urn:xml-compat">
      <bpmn:process id="P" isExecutable="1">
        <bpmn:task id="FeffTag" x:a\uFEFFb="x" />
        <bpmn:task id="CompTrue" isForCompensation="1" />
        <bpmn:task id="CompFalse" isForCompensation="0" />
        <bpmn:subProcess id="SP" triggeredByEvent="1" name="&#x1F600; &#x10000;">
          <bpmn:task id="T" name="&#128640;" />
        </bpmn:subProcess>
      </bpmn:process>
      <bpmndi:BPMNDiagram id="D">
        <bpmndi:BPMNPlane id="Pl" bpmnElement="P">
          <bpmndi:BPMNShape id="SP_di" bpmnElement="SP" isExpanded="1">
            <dc:Bounds x="50" y="50" width="240" height="160" />
          </bpmndi:BPMNShape>
        </bpmndi:BPMNPlane>
      </bpmndi:BPMNDiagram>
    </bpmn:definitions>`;
    const result = await layoutBpmn(xml, { diPolicy: 'complete' });
    expect(result.xml).toContain('😀 \u{10000}');
    expect(result.xml).toContain('🚀');
    expect(result.xml).not.toContain('\u0000');
    expect(result.xml).toContain('isExecutable="true"');
    expect(result.xml).toContain('triggeredByEvent="true"');
    expect(result.xml).toContain('isExpanded="true"');
    expect(result.xml).toMatch(/id="CompTrue"[^>]*isForCompensation="true"/);
    expect(result.xml).not.toMatch(/id="CompFalse"[^>]*isForCompensation="true"/);
    expect((await checkDi(result.xml)).status).toBe('valid');
  });

  it('rejects deeply nested extension XML with BpmnLayoutError instead of overflowing the stack', async () => {
    const open = '<v:x>'.repeat(1_500);
    const close = '</v:x>'.repeat(1_500);
    const xml = processXml(`<bpmn:extensionElements xmlns:v="urn:v">${open}${close}</bpmn:extensionElements><bpmn:task id="Task" />`);
    await expect(layoutBpmn(xml)).rejects.toMatchObject({
      name: 'BpmnLayoutError',
      diagnostics: [expect.objectContaining({ code: 'XML_DEPTH_LIMIT' })],
    });
  });

  it('snapshots options before awaiting and rejects inherited prototype processRef values', async () => {
    const options: any = { spacing: 'compact', pins: ['Task'] };
    const promise = layoutBpmn(processXml('<bpmn:task id="Task" />'), options);
    options.spacing = 123;
    options.pins.push('');
    await expect(promise).resolves.toMatchObject({ metrics: { shapeCount: 1 } });

    const protoRef = processXml('<bpmn:task id="Task" />').replace('</bpmn:definitions>',
      '<bpmn:collaboration id="Col"><bpmn:participant id="P1" processRef="constructor" /></bpmn:collaboration></bpmn:definitions>');
    await expect(layoutBpmn(protoRef)).rejects.toMatchObject({
      name: 'BpmnLayoutError',
      diagnostics: [expect.objectContaining({ code: 'UNRESOLVED_PARTICIPANT_PROCESS', elementId: 'P1' })],
    });
    expect((await checkDi(protoRef)).status).toBe('invalid-input');
  });

  it('enforces budgets on empty processes and collapsed subprocesses consistently', async () => {
    const emptyProcesses = Array.from({ length: 1_025 }, (_, i) => `<bpmn:process id="P_${i}" />`).join('');
    const emptyXml = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" targetNamespace="urn:empty">${emptyProcesses}</bpmn:definitions>`;
    await expect(layoutBpmn(emptyXml)).rejects.toMatchObject({
      diagnostics: [expect.objectContaining({ code: 'LAYOUT_SIZE_LIMIT' })],
    });

    const collapsedMissingId = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" targetNamespace="urn:collapsed">
      <bpmn:process id="P"><bpmn:subProcess id="SP"><bpmn:task /></bpmn:subProcess></bpmn:process>
      <bpmndi:BPMNDiagram id="D"><bpmndi:BPMNPlane id="Pl" bpmnElement="P">
        <bpmndi:BPMNShape id="SP_di" bpmnElement="SP" isExpanded="false"><dc:Bounds x="50" y="50" width="100" height="80" /></bpmndi:BPMNShape>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram></bpmn:definitions>`;
    await expect(layoutBpmn(collapsedMissingId, { diPolicy: 'complete' })).rejects.toMatchObject({
      diagnostics: [expect.objectContaining({ code: 'MISSING_BPMN_ID' })],
    });

    await expect(layoutBpmn(processXml('<bpmn:subProcess id="S"><bpmn:textAnnotation /></bpmn:subProcess>'))).rejects.toMatchObject({
      diagnostics: [expect.objectContaining({ code: 'MISSING_BPMN_ID' })],
    });

    const collapsedBadFlow = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" targetNamespace="urn:collapsed-flow">
      <bpmn:process id="P"><bpmn:subProcess id="S"><bpmn:task id="T" /><bpmn:sequenceFlow id="F" sourceRef="P" targetRef="T" /></bpmn:subProcess></bpmn:process>
      <bpmndi:BPMNDiagram id="D"><bpmndi:BPMNPlane id="Pl" bpmnElement="P">
        <bpmndi:BPMNShape id="S_di" bpmnElement="S" isExpanded="false"><dc:Bounds x="50" y="50" width="100" height="80" /></bpmndi:BPMNShape>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram></bpmn:definitions>`;
    const collapsedRes = await layoutBpmn(collapsedBadFlow, { diPolicy: 'complete' });
    expect(collapsedRes.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'INVALID_SEQUENCE_FLOW', elementId: 'F' }),
    ]));
  });

  it('handles unreferenced processes, cross-process boundary events, empty groups, and near-limit saved coordinates', async () => {
    const orphanXml = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" targetNamespace="urn:orphan">
      <bpmn:collaboration id="C"><bpmn:participant id="P1" processRef="A" /></bpmn:collaboration>
      <bpmn:process id="A"><bpmn:task id="TA" /></bpmn:process>
      <bpmn:process id="B"><bpmn:task id="TB" /></bpmn:process>
    </bpmn:definitions>`;
    const orphanRes = await layoutBpmn(orphanXml);
    expect(orphanRes.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: 'warning', code: 'UNREFERENCED_PROCESS', elementId: 'B' }),
    ]));
    expect((await checkDi(orphanRes.xml)).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'UNREFERENCED_PROCESS', elementId: 'B' }),
    ]));

    const badBoundary = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" targetNamespace="urn:be">
      <bpmn:process id="P1"><bpmn:task id="T1" /></bpmn:process>
      <bpmn:process id="P2">
        <bpmn:task id="T2" /><bpmn:endEvent id="E1" /><bpmn:endEvent id="E2" />
        <bpmn:boundaryEvent id="BE_Bad" attachedToRef="T1" />
        <bpmn:boundaryEvent id="BE_Ok" attachedToRef="T2" />
        <bpmn:sequenceFlow id="F1" sourceRef="BE_Bad" targetRef="E1" />
        <bpmn:sequenceFlow id="F2" sourceRef="BE_Ok" targetRef="E2" />
      </bpmn:process>
    </bpmn:definitions>`;
    const beRes = await layoutBpmn(badBoundary);
    expect(beRes.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'UNSUPPORTED_ELEMENT', elementId: 'BE_Bad' }),
      expect.objectContaining({ code: 'INVALID_SEQUENCE_FLOW', elementId: 'F1' }),
    ]));

    const emptyGroup = await layoutBpmn(processXml('<bpmn:group id="G_Only" />'));
    expect(emptyGroup.metrics.shapeCount).toBe(1);
    expect((await checkDi(emptyGroup.xml)).status).toBe('valid');

    const nearLimit = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" targetNamespace="urn:coord">
      <bpmn:process id="P"><bpmn:task id="T1" /><bpmn:task id="T2" />
        <bpmn:sequenceFlow id="F" sourceRef="T1" targetRef="T2" /></bpmn:process>
      <bpmndi:BPMNDiagram id="D"><bpmndi:BPMNPlane id="Pl" bpmnElement="P">
        <bpmndi:BPMNShape id="T1_di" bpmnElement="T1"><dc:Bounds x="9007199254740891" y="50" width="100" height="80" /></bpmndi:BPMNShape>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram></bpmn:definitions>`;
    const repaired = await layoutBpmn(nearLimit, { diPolicy: 'complete' });
    expect((await checkDi(repaired.xml)).status).toBe('valid');

    const atSavedBoundary = nearLimit.replace('9007199254740891', '999999999900');
    const boundaryRes = await layoutBpmn(atSavedBoundary, { diPolicy: 'complete' });
    expect((await checkDi(boundaryRes.xml)).status).toBe('valid');

    const tallAnnotation = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
        xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" targetNamespace="urn:tall-ann">
      <bpmn:process id="P"><bpmn:task id="T" /><bpmn:textAnnotation id="A" /><bpmn:textAnnotation id="B" /></bpmn:process>
      <bpmndi:BPMNDiagram id="D"><bpmndi:BPMNPlane id="Pl" bpmnElement="P">
        <bpmndi:BPMNShape id="B_di" bpmnElement="B"><dc:Bounds x="160" y="0" width="120" height="100000000000" /></bpmndi:BPMNShape>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram></bpmn:definitions>`;
    const tallRes = await layoutBpmn(tallAnnotation, { diPolicy: 'complete' });
    expect((await checkDi(tallRes.xml)).status).toBe('valid');
  });

  it('accepts a BOM, namespace aliases, and CDATA containing Unicode text', async () => {
    const content = '<p:task xmlns:p="http://www.omg.org/spec/BPMN/20100524/MODEL" id="Task" name="確認">'
      + '<p:documentation><![CDATA[内容 <draft>]]></p:documentation></p:task>';
    const xml = '\uFEFF<?xml version="1.0"?><?tool instruction?><!-- before -->' + processXml(content) + '<!-- after -->';
    const result = await layoutBpmn(xml);
    const task = (await parse(result.xml)).rootElements[0].flowElements[0];
    expect(task).toMatchObject({ id: 'Task', name: '確認', documentation: [{ text: '内容 <draft>' }] });
  });

  it.each([
    ['process without an ID', processXml('<bpmn:task id="Task" />').replace(' id="Process_Limits"', ''), 'MISSING_BPMN_ID'],
    ['task without an ID', processXml('<bpmn:task />'), 'MISSING_BPMN_ID'],
    ['lane without an ID', processXml('<bpmn:laneSet><bpmn:lane /></bpmn:laneSet>'), 'MISSING_BPMN_ID'],
    ['flow without an ID', processXml('<bpmn:task id="Task"/><bpmn:sequenceFlow sourceRef="Task" targetRef="Task"/>'), 'MISSING_BPMN_ID'],
    ['duplicate task IDs', processXml('<bpmn:task id="Task"/><bpmn:task id="Task"/>'), 'INVALID_BPMN_ID'],
    ['ill-formed task ID', processXml('<bpmn:task id="bad id"/>'), 'INVALID_BPMN_ID'],
  ])('rejects a %s with a structured diagnostic', async (_name, xml, code) => {
    await expect(layoutBpmn(xml)).rejects.toMatchObject({
      name: 'BpmnLayoutError', diagnostics: [expect.objectContaining({ code })],
    });
  });

  it.each([
    ['a missing process', '<bpmn:participant id="P1" processRef="Missing"/>', 'UNRESOLVED_PARTICIPANT_PROCESS'],
    ['a non-process reference', '<bpmn:participant id="P1" processRef="Task"/><bpmn:participant id="P2"/>', 'UNRESOLVED_PARTICIPANT_PROCESS'],
    ['a shared process', '<bpmn:participant id="P1" processRef="Process_Limits"/><bpmn:participant id="P2" processRef="Process_Limits"/>', 'SHARED_PARTICIPANT_PROCESS'],
  ])('reports a collaboration with %s before writing diagram data', async (_name, participants, code) => {
    const xml = processXml('<bpmn:task id="Task" />').replace('</bpmn:definitions>',
      `<bpmn:collaboration id="Collaboration">${participants}</bpmn:collaboration></bpmn:definitions>`);
    await expect(layoutBpmn(xml)).rejects.toMatchObject({
      name: 'BpmnLayoutError', diagnostics: [expect.objectContaining({ code })],
    });
  });

  it('lays out the standalone process alongside an empty collaboration', async () => {
    const xml = processXml('<bpmn:task id="Task" />').replace('</bpmn:definitions>',
      '<bpmn:collaboration id="Empty" /></bpmn:definitions>');
    const result = await layoutBpmn(xml);
    expect(result.metrics).toMatchObject({ shapeCount: 1, participantCount: 0 });
    expect((await parse(result.xml)).diagrams[0].plane.bpmnElement.id).toBe('Process_Limits');
  });

  it('rejects documents without a layoutable process', async () => {
    const xml = `<?xml version="1.0"?>
      <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        id="Definitions_Empty" targetNamespace="http://example.com" />`;
    await expect(layoutBpmn(xml)).rejects.toThrow('No layoutable BPMN process');
  });

  it('accepts 256 expanded subprocess levels and rejects the next level', async () => {
    const leaf = '<bpmn:task id="Nested_Leaf" />';
    const nest = (depth: number): string => Array.from({ length: depth }, (_, index) => index)
      .reduce((content, index) => `<bpmn:subProcess id="Nested_${index}">${content}</bpmn:subProcess>`, leaf);
    await expect(layoutBpmn(processXml(nest(256)))).resolves.toMatchObject({ metrics: { shapeCount: 257 } });
    await expect(layoutBpmn(processXml(nest(257)))).rejects.toMatchObject({
      name: 'BpmnLayoutError',
      message: expect.stringContaining('nesting exceeds the supported depth'),
    });
  });

  it('accepts 256 lane levels and rejects the next level', async () => {
    const lane = '<bpmn:lane id="Leaf"><bpmn:flowNodeRef>Task</bpmn:flowNodeRef></bpmn:lane>';
    const nest = (depth: number): string => Array.from({ length: depth - 1 }, (_, index) => index)
      .reduce((content, index) => `<bpmn:lane id="Lane_${index}"><bpmn:childLaneSet id="Set_${index}">${content}</bpmn:childLaneSet></bpmn:lane>`, lane);
    const xml = (depth: number): string => processXml(`<bpmn:laneSet id="Lanes">${nest(depth)}</bpmn:laneSet><bpmn:task id="Task" />`);
    await expect(layoutBpmn(xml(256))).resolves.toMatchObject({ metrics: { laneCount: 256 } });
    await expect(layoutBpmn(xml(257))).rejects.toThrow('BPMN lane nesting exceeds the supported depth');
  });

  it('caps the number of process entries before routing', async () => {
    const tasks = Array.from({ length: 1_024 }, (_, index) => `<bpmn:task id="Task_${index}" />`).join('');
    await expect(layoutBpmn(processXml(tasks))).resolves.toMatchObject({ metrics: { shapeCount: 1_024 } });
    await expect(layoutBpmn(processXml(tasks + '<bpmn:task id="Extra" />'))).rejects.toMatchObject({
      diagnostics: [expect.objectContaining({ code: 'LAYOUT_SIZE_LIMIT' })],
    });
  });

  it('rejects XML over the input length limit before parsing', async () => {
    const xml = processXml('<bpmn:task id="Task" />');
    const atLimit = xml.padEnd(8 * 1024 * 1024);
    await expect(layoutBpmn(atLimit)).resolves.toMatchObject({ metrics: { shapeCount: 1 } });
    await expect(layoutBpmn(atLimit + ' ')).rejects.toMatchObject({
      diagnostics: [expect.objectContaining({ code: 'XML_SIZE_LIMIT' })],
    });
  });

  it('validates pins at the JavaScript API boundary', async () => {
    const xml = `<?xml version="1.0"?>
      <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        id="Definitions_Pins_Validation" targetNamespace="http://example.com">
        <bpmn:process id="Process_Pins_Validation"><bpmn:startEvent id="Start" /></bpmn:process>
      </bpmn:definitions>`;

    await expect(layoutBpmn(xml, { pins: 'Start' } as any)).rejects.toThrow(
      'The pins option must be an array of non-empty element IDs.',
    );
    await expect(layoutBpmn(xml, { pins: [''] })).rejects.toThrow(
      'The pins option must be an array of non-empty element IDs.',
    );
  });

  it.each([
    [null, 'Layout options must be an object'],
    [[], 'Layout options must be an object'],
    [{ direction: '' }, 'Unsupported layout direction'],
    [{ spacing: null }, 'Unsupported spacing'],
    [{ spacing: Object.create(null) }, 'Unsupported spacing'],
    [{ diPolicy: false }, 'Unsupported DI policy'],
    [{ diPolicy: Symbol('repair') }, 'Unsupported DI policy'],
    [{ pins: new Array(1) }, 'The pins option must be an array of non-empty element IDs'],
  ])('rejects invalid JavaScript options %j with a domain error', async (options, message) => {
    await expect(layoutBpmn(processXml('<bpmn:task id="Task" />'), options as any)).rejects.toMatchObject({
      name: 'BpmnLayoutError', message: expect.stringContaining(message),
    });
  });

  it('reports unassigned lane nodes without dropping them', async () => {
    const xml = `<?xml version="1.0"?>
      <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        id="Definitions_Unassigned" targetNamespace="http://example.com">
        <bpmn:process id="Process_1">
          <bpmn:laneSet id="LaneSet_1"><bpmn:lane id="Lane_1" /></bpmn:laneSet>
          <bpmn:startEvent id="Start" />
        </bpmn:process>
      </bpmn:definitions>`;
    const result = await layoutBpmn(xml);
    expect(result.diagnostics.map((item) => item.code)).toContain('UNASSIGNED_LANE_NODE');
    expect(result.xml).toContain('bpmnElement="Start"');
  });

  it('generates a valid empty plane for an empty process', async () => {
    const xml = `<?xml version="1.0"?>
      <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
        id="Definitions_Empty_Process" targetNamespace="http://example.com">
        <bpmn:process id="Process_Empty" />
      </bpmn:definitions>`;
    const result = await layoutBpmn(xml);
    expect(result.metrics).toMatchObject({ shapeCount: 0, edgeCount: 0, width: 0, height: 0 });
    expect(result.xml).toContain('bpmnElement="Process_Empty"');
  });

  it('reports unsupported future constructs while preserving their semantics', async () => {
    const input = await fixture('future-constructs.bpmn');
    const result = await layoutBpmn(input);
    // Phase 5: all elements in this fixture are now handled — no errors expected.
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);
    expect(result.diagnostics.filter((d) => d.code === 'UNSUPPORTED_ELEMENT')).toHaveLength(0);
    for (const id of ['Participant_Customer', 'Message_Request', 'SubProcess_Handle', 'Boundary_Timer', 'SubTask']) {
      expect(result.xml).toContain(`id="${id}"`);
    }
    const definitions = await parse(result.xml);
    const shapes = shapeMap(definitions);
    expect(shapes.has('Participant_Customer')).toBe(true);
    expect(shapes.has('Boundary_Timer')).toBe(true);
    // SubTask is inside the expanded SubProcess_Handle — must have a shape
    expect(shapes.has('SubTask')).toBe(true);
    const subProcBounds = shapes.get('SubProcess_Handle').bounds;
    expect(inside(shapes.get('SubTask').bounds, subProcBounds)).toBe(true);
  });
});
