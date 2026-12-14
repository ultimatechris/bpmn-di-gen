import { BpmnLayoutError } from './errors.js';
import type {
  LayoutAnnotation,
  LayoutAssociation,
  LayoutBoundaryEvent,
  LayoutDataAssociation,
  LayoutDataElement,
  LayoutEdge,
  LayoutGroup,
  LayoutLane,
  LayoutModel,
  LayoutNode,
  LayoutParticipant,
  ProcessGraph,
} from './model.js';
import type { Diagnostic } from './types.js';

const FLOW_NODE_TYPES = [
  'Event',
  'Task',
  'Activity',
  'Gateway',
  'SubProcess',
  'CallActivity',
];
const MAX_NESTING_DEPTH = 256;
const MAX_LAYOUT_ELEMENTS = 1_024;

type ReserveElements = (count: number) => void;

function isType(element: any, suffix: string): boolean {
  return typeof element?.$type === 'string' && element.$type.endsWith(suffix);
}

function isFlowNode(element: any): boolean {
  if (!element?.id || isType(element, 'BoundaryEvent')) return false;
  return FLOW_NODE_TYPES.some((type) => isType(element, type));
}

function dimensions(type: string): { width: number; height: number } {
  if (type.endsWith('Event')) return { width: 36, height: 36 };
  if (type.endsWith('Gateway')) return { width: 50, height: 50 };
  return { width: 100, height: 80 };
}

function collectLanes(
  laneSets: any[] | undefined,
  parentId: string | undefined,
  depth: number,
  lanes: LayoutLane[],
  reserveElements: ReserveElements,
): void {
  if (depth >= MAX_NESTING_DEPTH && laneSets?.length) {
    throw new BpmnLayoutError(`BPMN lane nesting exceeds the supported depth of ${MAX_NESTING_DEPTH}.`);
  }
  for (const laneSet of laneSets ?? []) {
    reserveElements(laneSet.lanes?.length ?? 0);
    for (const lane of laneSet.lanes ?? []) {
      const item: LayoutLane = {
        id: lane.id,
        element: lane,
        parentId,
        childIds: [],
        nodeIds: (lane.flowNodeRef ?? []).map((node: any) => node.id),
        depth,
      };
      lanes.push(item);
      const childStart = lanes.length;
      if (lane.childLaneSet) collectLanes([lane.childLaneSet], lane.id, depth + 1, lanes, reserveElements);
      item.childIds = lanes.slice(childStart).filter((child) => child.parentId === lane.id).map((child) => child.id);
    }
  }
}

function assignLaneMembership(
  nodes: LayoutNode[],
  lanes: LayoutLane[],
  diagnostics: Diagnostic[],
): void {
  const byNode = new Map<string, LayoutLane[]>();
  for (const lane of lanes) {
    for (const nodeId of lane.nodeIds) {
      const memberships = byNode.get(nodeId) ?? [];
      memberships.push(lane);
      byNode.set(nodeId, memberships);
    }
  }

  for (const node of nodes) {
    const memberships = (byNode.get(node.id) ?? []).sort((a, b) => b.depth - a.depth || a.id.localeCompare(b.id));
    if (!memberships.length) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNASSIGNED_LANE_NODE',
        message: `Flow node ${node.id} is not assigned to a lane; it will use the first leaf lane.`,
        elementId: node.id,
      });
      continue;
    }
    const deepest = memberships[0];
    const peers = memberships.filter((lane) => lane.depth === deepest.depth && lane.id !== deepest.id);
    if (peers.length) {
      diagnostics.push({
        severity: 'error',
        code: 'AMBIGUOUS_LANE_MEMBERSHIP',
        message: `Flow node ${node.id} belongs to multiple lanes at the same depth.`,
        elementId: node.id,
      });
    }
    node.laneId = deepest.id;
  }
}

function buildGraph(
  process: any,
  participant: LayoutParticipant | undefined,
  diagnostics: Diagnostic[],
  isCollapsed: (id: string) => boolean,
  reserveElements: ReserveElements,
  nestingDepth = 0,
): ProcessGraph {
  if (nestingDepth > MAX_NESTING_DEPTH) {
    throw new BpmnLayoutError(`BPMN subprocess nesting exceeds the supported depth of ${MAX_NESTING_DEPTH}.`);
  }
  const flowElements = process.flowElements ?? [];
  reserveElements(flowElements.length + (process.artifacts?.length ?? 0));

  // Collect boundary events first
  const boundaryEvents: LayoutBoundaryEvent[] = [];
  for (const element of flowElements) {
    if (!isType(element, 'BoundaryEvent')) continue;
    const hostId = element.attachedToRef?.id;
    if (!hostId) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNSUPPORTED_ELEMENT',
        message: `BoundaryEvent ${element.id} has no attachedToRef and will not be laid out.`,
        elementId: element.id,
      });
      continue;
    }
    boundaryEvents.push({ id: element.id, type: element.$type, element, hostId, width: 36, height: 36 });
  }
  const boundaryEventIds = new Set(boundaryEvents.map((be) => be.id));

  // Collect data elements (DataObjectReference, DataStoreReference)
  const dataElements: LayoutDataElement[] = [];
  const dataAssociations: LayoutDataAssociation[] = [];
  for (const element of flowElements) {
    if (isType(element, 'DataObjectReference')) {
      dataElements.push({ id: element.id, type: 'dataObject', element, connectedNodeIds: [], width: 36, height: 50 });
    } else if (isType(element, 'DataStoreReference')) {
      dataElements.push({ id: element.id, type: 'dataStore', element, connectedNodeIds: [], width: 50, height: 50 });
    }
  }
  const dataElementIds = new Set(dataElements.map((d) => d.id));

  // Warn about remaining unsupported elements
  for (const element of flowElements) {
    if (isType(element, 'BoundaryEvent')) continue;
    if (isType(element, 'DataObjectReference') || isType(element, 'DataStoreReference') || isType(element, 'DataObject')) continue;
    if (!isFlowNode(element) && !isType(element, 'SequenceFlow')) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNSUPPORTED_ELEMENT',
        message: `${element.$type ?? 'BPMN element'} ${element.id ?? ''} is preserved but is not laid out.`.trim(),
        elementId: element.id,
      });
    }
  }
  const rawNodeIds = new Set<string>(flowElements.filter(isFlowNode).map((el: any) => el.id));
  const annotations: LayoutAnnotation[] = [];
  const associations: LayoutAssociation[] = [];
  const groups: LayoutGroup[] = [];
  for (const artifact of process.artifacts ?? []) {
    if (isType(artifact, 'TextAnnotation')) {
      annotations.push({ id: artifact.id, element: artifact, width: 120, height: 60 });
    } else if (isType(artifact, 'Association')) {
      const sourceId = artifact.sourceRef?.id;
      const targetId = artifact.targetRef?.id;
      if (sourceId && targetId) {
        associations.push({ id: artifact.id, element: artifact, sourceId, targetId });
      } else {
        diagnostics.push({
          severity: 'warning',
          code: 'UNSUPPORTED_ELEMENT',
          message: `Association ${artifact.id ?? ''} has an unresolved endpoint.`,
          elementId: artifact.id,
        });
      }
    } else if (isType(artifact, 'Group')) {
      const groupCv = artifact.categoryValueRef;
      const memberNodeIds: string[] = groupCv
        ? flowElements
            .filter((el: any) => rawNodeIds.has(el.id) && Array.isArray(el.categoryValueRef)
              && el.categoryValueRef.some((cv: any) => cv === groupCv || cv.id === groupCv?.id))
            .map((el: any) => el.id)
        : [];
      if (groupCv && !memberNodeIds.length) {
        diagnostics.push({
          severity: 'warning',
          code: 'UNRESOLVED_GROUP_MEMBERS',
          message: `Group ${artifact.id} has a categoryValueRef but no flow elements matched; it will encompass all nodes.`,
          elementId: artifact.id,
        });
      }
      groups.push({ id: artifact.id, element: artifact, memberNodeIds });
    } else {
      diagnostics.push({
        severity: 'warning',
        code: 'UNSUPPORTED_ELEMENT',
        message: `${artifact.$type ?? 'BPMN artifact'} ${artifact.id ?? ''} is preserved but is not laid out.`.trim(),
        elementId: artifact.id,
      });
    }
  }
  // Wire connectedNodeId for annotations referenced by associations
  for (const assoc of associations) {
    const ann = annotations.find((a) => a.id === assoc.targetId);
    if (ann && !ann.connectedNodeId) ann.connectedNodeId = assoc.sourceId;
    const ann2 = annotations.find((a) => a.id === assoc.sourceId);
    if (ann2 && !ann2.connectedNodeId) ann2.connectedNodeId = assoc.targetId;
  }

  // Collect data associations from task/activity elements (after nodes are built, below)
  const nodes: LayoutNode[] = flowElements.filter(isFlowNode).map((element: any, order: number) => {
    const size = dimensions(element.$type);
    return { id: element.id, type: element.$type, element, width: size.width, height: size.height, rank: 0, order };
  });
  const nodeIds = new Set(nodes.map((node) => node.id));

  // Recursively build subgraphs for expanded subprocesses
  for (const node of nodes) {
    if (isType(node.element, 'SubProcess') && node.element.flowElements?.length && !isCollapsed(node.id)) {
      node.subGraph = buildGraph(node.element, undefined, diagnostics, isCollapsed, reserveElements, nestingDepth + 1);
    }
  }

  // Collect data associations from task elements
  for (const element of flowElements) {
    if (!nodeIds.has(element.id)) continue;
    reserveElements((element.dataInputAssociations?.length ?? 0) + (element.dataOutputAssociations?.length ?? 0));
    for (const da of element.dataInputAssociations ?? []) {
      const refs: any[] = da.sourceRef ?? [];
      const dataId = refs[0]?.id;
      if (dataId && dataElementIds.has(dataId)) {
        dataAssociations.push({ id: da.id, element: da, nodeId: element.id, dataElementId: dataId, direction: 'input' });
        dataElements.find((d) => d.id === dataId)?.connectedNodeIds.push(element.id);
      }
    }
    for (const da of element.dataOutputAssociations ?? []) {
      const dataId = da.targetRef?.id ?? (Array.isArray(da.targetRef) ? da.targetRef[0]?.id : undefined);
      if (dataId && dataElementIds.has(dataId)) {
        dataAssociations.push({ id: da.id, element: da, nodeId: element.id, dataElementId: dataId, direction: 'output' });
        dataElements.find((d) => d.id === dataId)?.connectedNodeIds.push(element.id);
      }
    }
  }
  const validEndpoints = new Set([...nodeIds, ...boundaryEventIds]);

  const edges: LayoutEdge[] = flowElements
    .filter((element: any) => isType(element, 'SequenceFlow'))
    .flatMap((element: any) => {
      const sourceId = element.sourceRef?.id;
      const targetId = element.targetRef?.id;
      if (!sourceId || !targetId || !validEndpoints.has(sourceId) || !validEndpoints.has(targetId)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_SEQUENCE_FLOW',
          message: `Sequence flow ${element.id} has an unresolved or unsupported endpoint.`,
          elementId: element.id,
        });
        return [];
      }
      return [{ id: element.id, type: 'sequence' as const, element, sourceId, targetId, backward: false }];
    });

  const lanes: LayoutLane[] = [];
  collectLanes(process.laneSets, undefined, 0, lanes, reserveElements);
  if (lanes.length) assignLaneMembership(nodes, lanes, diagnostics);
  const incoming = new Set(edges.filter((e) => nodeIds.has(e.targetId)).map((e) => e.targetId));
  const roots = nodes.filter((node) => !incoming.has(node.id)).map((node) => node.id);
  return { process, participant, nodes, edges, lanes, roots, width: 0, height: 0, participantOrder: 0, boundaryEvents, annotations, associations, dataElements, dataAssociations, groups };
}

export function analyzeDefinitions(definitions: any, isCollapsed: (id: string) => boolean): LayoutModel {
  const diagnostics: Diagnostic[] = [];
  let elements = 0;
  const reserveElements: ReserveElements = (count) => {
    elements += count;
    if (elements > MAX_LAYOUT_ELEMENTS) {
      const message = `BPMN layout exceeds the supported limit of ${MAX_LAYOUT_ELEMENTS} elements.`;
      throw new BpmnLayoutError(message, [{ severity: 'error', code: 'LAYOUT_SIZE_LIMIT', message }]);
    }
  };
  const roots = definitions.rootElements ?? [];
  const processes = roots.filter((element: any) => isType(element, 'Process'));
  const collaboration = roots.find((element: any) => isType(element, 'Collaboration'));
  const graphs: ProcessGraph[] = [];
  const blackBoxParticipants: LayoutParticipant[] = [];

  if (collaboration) {
    const collaborationParticipants: any[] = collaboration.participants ?? [];
    reserveElements(collaborationParticipants.length + (collaboration.messageFlows?.length ?? 0));
    collaborationParticipants.forEach((element: any, order: number) => {
      const participant: LayoutParticipant = {
        id: element.id,
        element,
        processId: element.processRef?.id,
        participantOrder: order,
      };
      if (!participant.processId) {
        blackBoxParticipants.push(participant);
        return;
      }
      const process = processes.find((item: any) => item.id === participant.processId);
      if (!process) {
        diagnostics.push({
          severity: 'error',
          code: 'UNRESOLVED_PARTICIPANT_PROCESS',
          message: `Participant ${participant.id} references a missing process.`,
          elementId: participant.id,
        });
        return;
      }
      const graph = buildGraph(process, participant, diagnostics, isCollapsed, reserveElements);
      graph.participantOrder = order;
      graphs.push(graph);
    });
  } else {
    for (const process of processes) graphs.push(buildGraph(process, undefined, diagnostics, isCollapsed, reserveElements));
  }

  if (!graphs.length && !blackBoxParticipants.length) {
    throw new BpmnLayoutError('No layoutable BPMN process was found.', diagnostics);
  }

  const messageEdges: LayoutEdge[] = (collaboration?.messageFlows ?? []).flatMap((element: any) => {
    const sourceId = element.sourceRef?.id;
    const targetId = element.targetRef?.id;
    if (!sourceId || !targetId) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_MESSAGE_FLOW',
        message: `Message flow ${element.id} has an unresolved endpoint.`,
        elementId: element.id,
      });
      return [];
    }
    return [{
      id: element.id,
      type: 'message' as const,
      element,
      sourceId,
      targetId,
      backward: false,
    }];
  });

  const planeElement = collaboration ?? graphs[0]?.process;
  return { definitions, planeElement, collaboration, graphs, messageEdges, diagnostics, blackBoxParticipants };
}
