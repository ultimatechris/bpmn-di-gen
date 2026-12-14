import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firefox, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { layoutBpmn, type LayoutOptions } from '../src/index.js';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const directions = ['left-to-right', 'top-to-bottom'] as const;
const partialDiIds = ['Start_Partial', 'Task_Partial', 'End_Partial', 'Flow_StartToTask', 'Flow_TaskToEnd'];

const importCases: Array<{
  name: string;
  fixture: string;
  requiredIds: string[];
  flowLabels?: Record<string, string>;
  clearEndCaption?: { flowId: string; endId: string };
  separateLabels?: [string, string];
  diPolicy?: LayoutOptions['diPolicy'];
  spacing?: LayoutOptions['spacing'];
}> = [
  {
    name: 'a standalone process with a loop',
    fixture: 'single-process.bpmn',
    requiredIds: ['Start', 'Review', 'Decision', 'Flow_Loop', 'End'],
    flowLabels: { Flow_3: 'yes', Flow_4: 'no' },
    clearEndCaption: { flowId: 'Flow_Loop', endId: 'End' },
  },
  {
    name: 'a pool with lanes',
    fixture: 'lanes.bpmn',
    requiredIds: ['Participant_Shop', 'Lane_Office', 'Lane_Empty', 'Flow_3'],
  },
  {
    name: 'a process with nested lanes',
    fixture: 'nested-lanes.bpmn',
    requiredIds: ['Lane_Operations', 'Lane_Team_A', 'Lane_Team_B', 'Flow_2'],
  },
  {
    name: 'a collaboration with message flows',
    fixture: 'collaboration.bpmn',
    requiredIds: [
      'Participant_Customer', 'Participant_Shop', 'Participant_Supplier',
      'MF_Order', 'MF_Confirm', 'MF_Request', 'MF_Delivery',
    ],
    flowLabels: {
      MF_Order: 'Submit order', MF_Confirm: 'Confirm order',
      MF_Request: 'Request stock', MF_Delivery: 'Delivery notice',
    },
  },
  {
    name: 'an expanded subprocess with child flows',
    fixture: 'subprocess.bpmn',
    requiredIds: ['SP1', 'SubStart', 'SubTask', 'SubEnd', 'SubFlow1', 'SubFlow2'],
    flowLabels: { SubFlow1: 'Review' },
  },
  {
    name: 'a purchase approval with a cross-lane return',
    fixture: 'order-approval-loop.bpmn',
    requiredIds: ['Lane_Buyer', 'Lane_Requester', 'ReviseOrder', 'Order_Resubmit', 'OrderReleased'],
    flowLabels: { Order_Accept: 'Approved', Order_SendBack: 'Changes needed', Order_Resubmit: 'Resubmit' },
    clearEndCaption: { flowId: 'Order_Resubmit', endId: 'OrderReleased' },
    separateLabels: ['Order_SendBack', 'CheckTerms'],
  },
  {
    name: 'an incident with a return inside its subprocess',
    fixture: 'incident-subprocess-loop.bpmn',
    requiredIds: ['ResolveIncident', 'CollectLogs', 'Incident_Reassess', 'Mitigated', 'IncidentClosed'],
    flowLabels: { Incident_Enough: 'Sufficient', Incident_Missing: 'Need more logs' },
    clearEndCaption: { flowId: 'Incident_Reassess', endId: 'Mitigated' },
  },
  {
    name: 'a boundary event and its exception flow',
    fixture: 'boundary-events.bpmn',
    requiredIds: ['Task_Main', 'Boundary_Err', 'Task_Handle', 'SF3', 'End_Error'],
  },
  {
    name: 'annotations, data references, and a group',
    fixture: 'artifacts.bpmn',
    requiredIds: ['Ann_Validate', 'Assoc_Validate', 'DataRef_Order', 'DataStore_CRM', 'Group_Core'],
  },
  {
    name: 'a collaboration with an expanded subprocess and timer',
    fixture: 'future-constructs.bpmn',
    requiredIds: ['Participant_Customer', 'Message_Request', 'SubProcess_Handle', 'SubTask', 'Boundary_Timer'],
  },
  {
    name: 'completed partial DI',
    fixture: 'partial-di.bpmn',
    requiredIds: partialDiIds,
    flowLabels: { Flow_StartToTask: 'Review', Flow_TaskToEnd: 'Complete' },
    diPolicy: 'complete',
  },
  {
    name: 'repaired partial DI',
    fixture: 'partial-di.bpmn',
    requiredIds: partialDiIds,
    flowLabels: { Flow_StartToTask: 'Review', Flow_TaskToEnd: 'Complete' },
    diPolicy: 'repair',
  },
  {
    name: 'the README purchase order repair',
    fixture: '../../docs/examples/order-approval-partial.bpmn',
    requiredIds: ['Lane_Buyer', 'Lane_Requester', 'ReadComments', 'ReviseOrder', 'Order_Resubmit'],
    diPolicy: 'repair',
    spacing: 'compact',
  },
];

describe('bpmn-js interoperability', () => {
  let browser: Browser | undefined;
  let page: Page;

  beforeAll(async () => {
    browser = await firefox.launch({ headless: true });
    page = await browser.newPage();
    await page.setContent('<div id="canvas" style="width: 1200px; height: 900px"></div>');
    await page.addScriptTag({ path: resolve('node_modules/bpmn-js/dist/bpmn-navigated-viewer.development.js') });
  }, 20_000);

  afterAll(async () => {
    await browser?.close();
  });

  describe.each(directions)('%s layout', (direction) => {
    it.each(importCases)('imports $name without warnings', async (testCase) => {
      const { fixture, requiredIds, diPolicy, spacing, flowLabels = {}, clearEndCaption, separateLabels } = testCase;
      const input = await readFile(join(fixtures, fixture), 'utf8');
      const { xml, metrics } = await layoutBpmn(input, { direction, diPolicy, spacing });
      const imported = await page.evaluate(async ({ bpmnXml, flowIds, clearEndCaption, separateLabels }) => {
        const Viewer = (window as any).BpmnJS;
        const viewer = new Viewer({ container: '#canvas' });
        try {
          const { warnings } = await viewer.importXML(bpmnXml);
          const registry = viewer.get('elementRegistry');
          const elements: Array<{ id: string }> = registry.getAll();
          const labels = flowIds.map((id) => {
            const shape = registry.get(`${id}_label`);
            const bounds = registry.get(id)?.di?.label?.bounds;
            return {
              id,
              text: shape && registry.getGraphics(shape)?.querySelector('text')?.textContent,
              atDiPosition: !!bounds && shape?.x === Math.round(bounds.x) && shape?.y === Math.round(bounds.y),
            };
          });
          let captionClear: boolean | undefined;
          if (clearEndCaption) {
            const { flowId, endId } = clearEndCaption;
            const { x, y, width, height } = registry.get(`${endId}_label`);
            const points: Array<{ x: number; y: number }> = registry.get(flowId).waypoints;
            const overlaps = (start: number, end: number, min: number, max: number) =>
              Math.max(Math.min(start, end), min) < Math.min(Math.max(start, end), max);
            captionClear = points.slice(1).every((end, index) => {
              const start = points[index];
              if (start.y === end.y) return start.y <= y || start.y >= y + height || !overlaps(start.x, end.x, x, x + width);
              return start.x <= x || start.x >= x + width || !overlaps(start.y, end.y, y, y + height);
            });
          }
          let labelsClear: boolean | undefined;
          if (separateLabels) {
            const [first, second] = separateLabels.map((id) => registry.get(`${id}_label`));
            labelsClear = first.x + first.width <= second.x || second.x + second.width <= first.x
              || first.y + first.height <= second.y || second.y + second.height <= first.y;
          }
          return {
            warnings: warnings.map((warning: { message: string }) => warning.message),
            ids: elements.map((element) => element.id),
            labels,
            captionClear,
            labelsClear,
          };
        } finally {
          viewer.destroy();
        }
      }, { bpmnXml: xml, flowIds: Object.keys(flowLabels), clearEndCaption, separateLabels });

      expect(imported.warnings).toEqual([]);
      expect(imported.ids).toEqual(expect.arrayContaining(requiredIds));
      expect(imported.ids.length).toBeGreaterThanOrEqual(metrics.shapeCount + metrics.edgeCount);
      expect(imported.labels).toEqual(Object.entries(flowLabels)
        .map(([id, text]) => ({ id, text, atDiPosition: true })));
      if (clearEndCaption) expect(imported.captionClear).toBe(true);
      if (separateLabels) expect(imported.labelsClear).toBe(true);
    });
  });
});
