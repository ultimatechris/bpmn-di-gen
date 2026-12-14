import { compareIds } from './compare-ids.js';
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

const MAX_NESTING_DEPTH = 256;
const MAX_LAYOUT_ELEMENTS = 1_024;

type ReserveElements = (count: number) => void;

function isInstance(element: any, type: string): boolean {
  return typeof element?.$instanceOf === 'function' && element.$instanceOf(type);
}

function isType(element: any, suffix: string): boolean {
  return typeof element?.$type === 'string' && element.$type.endsWith(suffix);
}

function isFlowNode(element: any): boolean {
  if (isInstance(element, 'bpmn:BoundaryEvent') || isInstance(element, 'bpmn:ChoreographyActivity')) return false;
  return isInstance(element, 'bpmn:FlowNode');
}

function requireId(element: { id?: string; $type: string }): string {
  if (element.id) return element.id;
  const message = `Layoutable BPMN element ${element.$type} requires an ID.`;
  throw new BpmnLayoutError(message, [{ severity: 'error', code: 'MISSING_BPMN_ID', message }]);
}

function dimensions(element: any): { width: number; height: number } {
  if (isInstance(element, 'bpmn:Event')) return { width: 36, height: 36 };
  if (isInstance(element, 'bpmn:Gateway')) return { width: 50, height: 50 };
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
        id: requireId(lane),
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
    const memberships = (byNode.get(node.id) ?? []).sort((a, b) => b.depth - a.depth || compareIds(a.id, b.id));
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
  const artifacts = process.artifacts ?? [];
  const elementCount = flowElements.length + artifacts.length;
  reserveElements(nestingDepth === 0 ? Math.max(1, elementCount) : elementCount);

  const nodes: LayoutNode[] = flowElements.filter(isFlowNode).map((element: any, order: number) => {
    const size = dimensions(element);
    return { id: requireId(element), type: element.$type, element, width: size.width, height: size.height, rank: 0, order };
  });
  const nodeIds = new Set(nodes.map((node) => node.id));
  const activityIds = new Set(nodes.filter((node) => isInstance(node.element, 'bpmn:Activity')).map((node) => node.id));

  // Collect boundary events attached to supported activities in this graph
  const boundaryEvents: LayoutBoundaryEvent[] = [];
  for (const element of flowElements) {
    if (!isInstance(element, 'bpmn:BoundaryEvent')) continue;
    const host = element.attachedToRef;
    const hostId = typeof host === 'object' && host !== null ? host.id : undefined;
    if (!hostId || !activityIds.has(hostId)) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNSUPPORTED_ELEMENT',
        message: `BoundaryEvent ${element.id ?? ''} is not attached to a supported activity in the same process and will not be laid out.`.trim(),
        elementId: element.id,
      });
      continue;
    }
    boundaryEvents.push({ id: requireId(element), type: element.$type, element, hostId, width: 36, height: 36 });
  }
  const boundaryEventIds = new Set(boundaryEvents.map((be) => be.id));

  // Collect data elements (DataObjectReference, DataStoreReference)
  const dataElements: LayoutDataElement[] = [];
  const dataElementsById = new Map<string, LayoutDataElement>();
  const dataAssociations: LayoutDataAssociation[] = [];
  for (const element of flowElements) {
    if (isInstance(element, 'bpmn:DataObjectReference')) {
      const item: LayoutDataElement = {
        id: requireId(element), type: 'dataObject', element, connectedNodeIds: [], width: 36, height: 50,
      };
      dataElements.push(item);
      dataElementsById.set(item.id, item);
    } else if (isInstance(element, 'bpmn:DataStoreReference')) {
      const item: LayoutDataElement = {
        id: requireId(element), type: 'dataStore', element, connectedNodeIds: [], width: 50, height: 50,
      };
      dataElements.push(item);
      dataElementsById.set(item.id, item);
    }
  }

  // Warn about remaining unsupported elements
  for (const element of flowElements) {
    if (isInstance(element, 'bpmn:BoundaryEvent')) continue;
    if (isInstance(element, 'bpmn:DataObjectReference')
      || isInstance(element, 'bpmn:DataStoreReference')
      || isInstance(element, 'bpmn:DataObject')) continue;
    if (!isFlowNode(element) && !isInstance(element, 'bpmn:SequenceFlow')) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNSUPPORTED_ELEMENT',
        message: `${element.$type ?? 'BPMN element'} ${element.id ?? ''} is preserved but is not laid out.`.trim(),
        elementId: element.id,
      });
    }
  }

  const annotations: LayoutAnnotation[] = [];
  const annotationsById = new Map<string, LayoutAnnotation>();
  const associations: LayoutAssociation[] = [];
  const groups: LayoutGroup[] = [];
  for (const artifact of artifacts) {
    if (isInstance(artifact, 'bpmn:TextAnnotation')) {
      const item: LayoutAnnotation = { id: requireId(artifact), element: artifact, width: 120, height: 60 };
      annotations.push(item);
      annotationsById.set(item.id, item);
    } else if (isInstance(artifact, 'bpmn:Association')) {
      const sourceId = typeof artifact.sourceRef === 'object' ? artifact.sourceRef?.id : undefined;
      const targetId = typeof artifact.targetRef === 'object' ? artifact.targetRef?.id : undefined;
      if (sourceId && targetId) {
        associations.push({ id: requireId(artifact), element: artifact, sourceId, targetId });
      } else {
        diagnostics.push({
          severity: 'warning',
          code: 'UNSUPPORTED_ELEMENT',
          message: `Association ${artifact.id ?? ''} has an unresolved endpoint.`,
          elementId: artifact.id,
        });
      }
    } else if (isInstance(artifact, 'bpmn:Group')) {
      const groupCv = artifact.categoryValueRef;
      const memberNodeIds: string[] = groupCv
        ? flowElements
            .filter((el: any) => nodeIds.has(el.id) && Array.isArray(el.categoryValueRef)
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
      groups.push({ id: requireId(artifact), element: artifact, memberNodeIds });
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
    const ann = annotationsById.get(assoc.targetId);
    if (ann && !ann.connectedNodeId) ann.connectedNodeId = assoc.sourceId;
    const ann2 = annotationsById.get(assoc.sourceId);
    if (ann2 && !ann2.connectedNodeId) ann2.connectedNodeId = assoc.targetId;
  }

  // Recursively build subgraphs for expanded subprocesses and validate collapsed ones consistently.
  for (const node of nodes) {
    if (!isInstance(node.element, 'bpmn:SubProcess')) continue;
    const hasContents = !!(
      node.element.flowElements?.length
      || node.element.artifacts?.length
      || node.element.laneSets?.length
    );
    if (!hasContents) continue;
    if (isCollapsed(node.id)) {
      buildGraph(node.element, undefined, diagnostics, () => true, reserveElements, nestingDepth + 1);
    } else {
      node.subGraph = buildGraph(node.element, undefined, diagnostics, isCollapsed, reserveElements, nestingDepth + 1);
    }
  }

  // Collect data associations from task elements
  for (const element of flowElements) {
    if (!nodeIds.has(element.id)) continue;
    reserveElements((element.dataInputAssociations?.length ?? 0) + (element.dataOutputAssociations?.length ?? 0));
    for (const da of element.dataInputAssociations ?? []) {
      const refs: any[] = da.sourceRef ?? [];
      const dataId = typeof refs[0] === 'object' ? refs[0]?.id : undefined;
      const target = dataId ? dataElementsById.get(dataId) : undefined;
      if (target) {
        dataAssociations.push({ id: requireId(da), element: da, nodeId: element.id, dataElementId: dataId, direction: 'input' });
        target.connectedNodeIds.push(element.id);
      }
    }
    for (const da of element.dataOutputAssociations ?? []) {
      const ref = Array.isArray(da.targetRef) ? da.targetRef[0] : da.targetRef;
      const dataId = typeof ref === 'object' ? ref?.id : undefined;
      const target = dataId ? dataElementsById.get(dataId) : undefined;
      if (target) {
        dataAssociations.push({ id: requireId(da), element: da, nodeId: element.id, dataElementId: dataId, direction: 'output' });
        target.connectedNodeIds.push(element.id);
      }
    }
  }
  const validEndpoints = new Set([...nodeIds, ...boundaryEventIds]);

  const edges: LayoutEdge[] = flowElements
    .filter((element: any) => isInstance(element, 'bpmn:SequenceFlow'))
    .flatMap((element: any) => {
      const sourceId = typeof element.sourceRef === 'object' ? element.sourceRef?.id : undefined;
      const targetId = typeof element.targetRef === 'object' ? element.targetRef?.id : undefined;
      if (!sourceId || !targetId || !validEndpoints.has(sourceId) || !validEndpoints.has(targetId)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_SEQUENCE_FLOW',
          message: `Sequence flow ${element.id} has an unresolved or unsupported endpoint.`,
          elementId: element.id,
        });
        return [];
      }
      return [{ id: requireId(element), type: 'sequence' as const, element, sourceId, targetId, backward: false }];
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
  const processesById = new Map<string, any>(processes.filter((p: any) => p.id).map((p: any) => [p.id, p]));
  const collaboration = roots.find((element: any) => isType(element, 'Collaboration') && element.participants?.length);
  const graphs: ProcessGraph[] = [];
  const blackBoxParticipants: LayoutParticipant[] = [];

  if (collaboration) {
    requireId(collaboration);
    const collaborationParticipants: any[] = collaboration.participants ?? [];
    reserveElements(collaborationParticipants.length + (collaboration.messageFlows?.length ?? 0));
    const participantsByProcess = new Map<string, string>();
    collaborationParticipants.forEach((element: any, order: number) => {
      const id = requireId(element);
      const rawProcessRef = element.processRef;
      if (rawProcessRef === undefined) {
        blackBoxParticipants.push({ id, element, participantOrder: order });
        return;
      }
      const processId = isInstance(rawProcessRef, 'bpmn:Process') ? rawProcessRef.id : undefined;
      const process = processId ? processesById.get(processId) : undefined;
      if (!process || !processId) {
        const message = `Participant ${id} references a missing process.`;
        throw new BpmnLayoutError(message, [{
          severity: 'error',
          code: 'UNRESOLVED_PARTICIPANT_PROCESS',
          message,
          elementId: id,
        }]);
      }
      const previous = participantsByProcess.get(processId);
      if (previous) {
        const message = `Participants ${previous} and ${id} share process ${processId}. Layout requires a separate process per participant.`;
        throw new BpmnLayoutError(message, [{ severity: 'error', code: 'SHARED_PARTICIPANT_PROCESS',
          message, elementId: id }]);
      }
      participantsByProcess.set(processId, id);
      const participant: LayoutParticipant = { id, element, processId, participantOrder: order };
      const graph = buildGraph(process, participant, diagnostics, isCollapsed, reserveElements);
      graph.participantOrder = order;
      graphs.push(graph);
    });
    for (const process of processes) {
      if (!process.id || !participantsByProcess.has(process.id)) {
        diagnostics.push({
          severity: 'warning',
          code: 'UNREFERENCED_PROCESS',
          message: `Process ${process.id ?? '(unnamed)'} is not referenced by any collaboration participant and is not laid out.`,
          ...(process.id ? { elementId: process.id } : {}),
        });
      }
    }
  } else {
    for (const process of processes) {
      requireId(process);
      graphs.push(buildGraph(process, undefined, diagnostics, isCollapsed, reserveElements));
    }
  }

  if (!graphs.length && !blackBoxParticipants.length) {
    throw new BpmnLayoutError('No layoutable BPMN process was found.', diagnostics);
  }

  const messageEdges: LayoutEdge[] = (collaboration?.messageFlows ?? []).flatMap((element: any) => {
    const sourceId = typeof element.sourceRef === 'object' ? element.sourceRef?.id : undefined;
    const targetId = typeof element.targetRef === 'object' ? element.targetRef?.id : undefined;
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
      id: requireId(element),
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
