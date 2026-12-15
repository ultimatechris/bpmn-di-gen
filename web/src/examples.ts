import orderApprovalPartial from '../../docs/examples/order-approval-partial.bpmn?raw';
import collaboration from '../../test/fixtures/collaboration.bpmn?raw';
import incidentSubprocessLoop from '../../test/fixtures/incident-subprocess-loop.bpmn?raw';
import boundaryEvents from '../../test/fixtures/boundary-events.bpmn?raw';
import nestedLanes from '../../test/fixtures/nested-lanes.bpmn?raw';
import artifacts from '../../test/fixtures/artifacts.bpmn?raw';

export interface BpmnExample {
  id: string;
  label: string;
  filename: string;
  xml: string;
}

export const EXAMPLES: BpmnExample[] = [
  {
    id: 'order-approval-partial',
    label: 'Purchase order (partial DI)',
    filename: 'order-approval-partial.bpmn',
    xml: orderApprovalPartial,
  },
  {
    id: 'collaboration',
    label: 'Collaboration & message flows',
    filename: 'collaboration.bpmn',
    xml: collaboration,
  },
  {
    id: 'incident-subprocess-loop',
    label: 'Incident subprocess & loop',
    filename: 'incident-subprocess-loop.bpmn',
    xml: incidentSubprocessLoop,
  },
  {
    id: 'boundary-events',
    label: 'Boundary events & exception flow',
    filename: 'boundary-events.bpmn',
    xml: boundaryEvents,
  },
  {
    id: 'nested-lanes',
    label: 'Nested swimlanes',
    filename: 'nested-lanes.bpmn',
    xml: nestedLanes,
  },
  {
    id: 'artifacts',
    label: 'Annotations, data stores & group',
    filename: 'artifacts.bpmn',
    xml: artifacts,
  },
];
