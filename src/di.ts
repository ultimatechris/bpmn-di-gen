import type BpmnModdle from 'bpmn-moddle';
import type { LayoutModel, ProcessGraph } from './model.js';
import type { Bounds, LayoutOptions, Point } from './types.js';

function collectIds(value: any, ids: Set<string>): void {
  const visited = new Set<any>();
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    if (typeof current.id === 'string') ids.add(current.id);
    for (const [key, child] of Object.entries(current)) {
      if (key.startsWith('$') || key === 'di') continue;
      if (Array.isArray(child)) {
        for (const item of child) pending.push(item);
      } else pending.push(child);
    }
  }
}

function uniqueId(base: string, used: Set<string>, counters: Map<string, number>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = counters.get(base) ?? 2;
  let id = `${base}_${suffix}`;
  while (used.has(id)) {
    suffix += 1;
    id = `${base}_${suffix}`;
  }
  counters.set(base, suffix + 1);
  used.add(id);
  return id;
}

function dcBounds(moddle: BpmnModdle, bounds: Bounds): any {
  return moddle.create('dc:Bounds', { ...bounds });
}

function waypoint(moddle: BpmnModdle, point: Point): any {
  return moddle.create('dc:Point', { ...point });
}

export function writeDiagramInterchange(moddle: BpmnModdle, model: LayoutModel, options: LayoutOptions): void {
  const used = new Set<string>();
  const counters = new Map<string, number>();
  collectIds(model.definitions, used);
  let planeElements: any[] = [];
  const diagrams: any[] = [];

  const createDiagram = (planeElement: any): void => {
    planeElements = [];
    const diagram = moddle.create('bpmndi:BPMNDiagram', {
      id: uniqueId('BPMNDiagram_AutoLayout', used, counters),
    });
    diagram.plane = moddle.create('bpmndi:BPMNPlane', {
      id: uniqueId('BPMNPlane_AutoLayout', used, counters),
      bpmnElement: planeElement,
      planeElement: planeElements,
    });
    diagrams.push(diagram);
  };

  const addShape = (element: any, bounds: Bounds, extra: Record<string, unknown> = {}): void => {
    planeElements.push(moddle.create('bpmndi:BPMNShape', {
      id: uniqueId(`${element.id}_di`, used, counters),
      bpmnElement: element,
      bounds: dcBounds(moddle, bounds),
      ...extra,
    }));
  };
  const addEdge = (element: any, points: Point[], labelBounds?: Bounds): void => {
    planeElements.push(moddle.create('bpmndi:BPMNEdge', {
      id: uniqueId(`${element.id}_di`, used, counters),
      bpmnElement: element,
      waypoint: points.map((point) => waypoint(moddle, point)),
      ...(labelBounds && { label: moddle.create('bpmndi:BPMNLabel', { bounds: dcBounds(moddle, labelBounds) }) }),
    }));
  };

  const emitGraph = (graph: ProcessGraph, isHorizontal: boolean): void => {
    for (const lane of graph.lanes) {
      if (lane.bounds) addShape(lane.element, lane.bounds, { isHorizontal });
    }
    for (const node of graph.nodes) {
      if (node.subGraph) {
        addShape(node.element, node.bounds!, { isExpanded: true });
        emitGraph(node.subGraph, isHorizontal);
      } else {
        const extra = node.element.$instanceOf?.('bpmn:SubProcess') ? { isExpanded: false } : {};
        addShape(node.element, node.bounds!, extra);
      }
    }
    for (const be of graph.boundaryEvents) {
      if (be.bounds) addShape(be.element, be.bounds);
    }
    for (const edge of graph.edges) {
      if (edge.points) addEdge(edge.element, edge.points, edge.labelBounds);
    }
    for (const ann of graph.annotations) {
      if (ann.bounds) addShape(ann.element, ann.bounds);
    }
    for (const assoc of graph.associations) {
      if (assoc.points) addEdge(assoc.element, assoc.points);
    }
    for (const de of graph.dataElements) {
      if (de.bounds) addShape(de.element, de.bounds);
    }
    for (const da of graph.dataAssociations) {
      if (da.points) addEdge(da.element, da.points);
    }
    for (const group of graph.groups) {
      if (group.bounds) addShape(group.element, group.bounds);
    }
  };

  const isHorizontal = options.direction !== 'top-to-bottom';
  if (model.collaboration) {
    createDiagram(model.collaboration);
    for (const graph of model.graphs) {
      if (graph.participant?.bounds) addShape(graph.participant.element, graph.participant.bounds, { isHorizontal });
      emitGraph(graph, isHorizontal);
    }
    for (const edge of model.messageEdges) {
      if (edge.points) addEdge(edge.element, edge.points, edge.labelBounds);
    }
    for (const participant of model.blackBoxParticipants) {
      if (participant.bounds) addShape(participant.element, participant.bounds, { isHorizontal });
    }
  } else {
    for (const graph of model.graphs) {
      createDiagram(graph.process);
      emitGraph(graph, isHorizontal);
    }
  }

  model.definitions.diagrams = diagrams;
}
