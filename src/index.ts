import BpmnModdle from 'bpmn-moddle';
import { analyzeDefinitions } from './analyze.js';
import { validateDiagramCoverage } from './check-di.js';
import { writeDiagramInterchange } from './di.js';
import { BpmnLayoutError } from './errors.js';
import { placeFlowLabels } from './flow-labels.js';
import { applyDiPolicy, layoutModel } from './layout.js';
import type { LayoutModel, ProcessGraph } from './model.js';
import { parseDefinitions, validateStrictXml } from './parse.js';
import { readExistingDi, type ExistingDiElement } from './read-di.js';
import type { LayoutMetrics, LayoutOptions, LayoutResult } from './types.js';
import { validateGeneratedDefinitions } from './validate.js';

export type {
  Diagnostic,
  DiPolicy,
  LayoutDirection,
  LayoutMetrics,
  LayoutOptions,
  LayoutResult,
  LayoutSpacing,
} from './types.js';
export { BpmnLayoutError } from './errors.js';

function metrics(model: LayoutModel): LayoutMetrics {
  const graphs: ProcessGraph[] = [];
  const collectGraphs = (graph: ProcessGraph): void => {
    graphs.push(graph);
    for (const node of graph.nodes) {
      if (node.subGraph) collectGraphs(node.subGraph);
    }
  };
  model.graphs.forEach(collectGraphs);
  const bounds = [] as Array<{ x: number; y: number; width: number; height: number }>;
  for (const graph of graphs) {
    for (const node of graph.nodes) { if (node.bounds) bounds.push(node.bounds); }
    for (const event of graph.boundaryEvents) { if (event.bounds) bounds.push(event.bounds); }
    for (const annotation of graph.annotations) { if (annotation.bounds) bounds.push(annotation.bounds); }
    for (const element of graph.dataElements) { if (element.bounds) bounds.push(element.bounds); }
    for (const group of graph.groups) { if (group.bounds) bounds.push(group.bounds); }
    for (const lane of graph.lanes) { if (lane.bounds) bounds.push(lane.bounds); }
    if (graph.participant?.bounds) bounds.push(graph.participant.bounds);
  }
  for (const participant of model.blackBoxParticipants) {
    if (participant.bounds) bounds.push(participant.bounds);
  }
  if (!bounds.length) {
    return {
      shapeCount: 0,
      edgeCount: 0,
      laneCount: 0,
      participantCount: 0,
      width: 0,
      height: 0,
      backwardEdgeCount: 0,
    };
  }
  const extent = bounds.reduce((result, item) => ({
    minX: Math.min(result.minX, item.x),
    minY: Math.min(result.minY, item.y),
    maxX: Math.max(result.maxX, item.x + item.width),
    maxY: Math.max(result.maxY, item.y + item.height),
  }), {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  });
  return {
    shapeCount: bounds.length,
    edgeCount: graphs.reduce(
      (total, graph) => total
        + graph.edges.filter((edge) => edge.points).length
        + graph.associations.filter((association) => association.points).length
        + graph.dataAssociations.filter((association) => association.points).length,
      0,
    )
      + model.messageEdges.filter((edge) => edge.points).length,
    laneCount: graphs.reduce((total, graph) => total + graph.lanes.length, 0),
    participantCount: model.graphs.filter((graph) => graph.participant).length
      + model.blackBoxParticipants.length,
    width: extent.maxX - extent.minX,
    height: extent.maxY - extent.minY,
    backwardEdgeCount: graphs.reduce(
      (total, graph) => total + graph.edges.filter((edge) => edge.backward).length,
      0,
    ),
  };
}

function normalizeOptions(options: LayoutOptions): Required<Pick<LayoutOptions, 'diPolicy' | 'direction' | 'spacing'>> & { pins: string[] } {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new BpmnLayoutError('Layout options must be an object.');
  }
  const { diPolicy, direction, spacing, pins } = options;
  if (diPolicy !== undefined && !['replace', 'complete', 'repair'].includes(diPolicy)) {
    throw new BpmnLayoutError('Unsupported DI policy. Use replace, complete, or repair.');
  }
  if (direction !== undefined && !['left-to-right', 'top-to-bottom'].includes(direction)) {
    throw new BpmnLayoutError('Unsupported layout direction. Use left-to-right or top-to-bottom.');
  }
  if (spacing !== undefined && !['compact', 'normal', 'spacious'].includes(spacing)) {
    throw new BpmnLayoutError('Unsupported spacing. Use compact, normal, or spacious.');
  }
  const normalizedPins: string[] = [];
  if (pins !== undefined) {
    const message = 'The pins option must be an array of non-empty element IDs.';
    if (!Array.isArray(pins)) throw new BpmnLayoutError(message);
    for (let index = 0; index < pins.length; index += 1) {
      const id = pins[index];
      if (!(index in pins) || typeof id !== 'string' || !id.trim()) throw new BpmnLayoutError(message);
      normalizedPins.push(id);
    }
  }
  return {
    diPolicy: diPolicy ?? 'replace',
    direction: direction ?? 'left-to-right',
    spacing: spacing ?? 'normal',
    pins: normalizedPins,
  };
}

/**
 * Generates BPMN Diagram Interchange shapes and edges for a BPMN 2.0 document.
 *
 * @param xml BPMN 2.0 XML to lay out.
 * @param options Layout direction, spacing, DI policy, and optional pinned element IDs.
 * @returns The generated XML together with layout diagnostics and metrics.
 * @throws {BpmnLayoutError} If the input, options, or generated BPMN document is invalid.
 */
export async function layoutBpmn(xml: string, options: LayoutOptions = {}): Promise<LayoutResult> {
  const resolved = normalizeOptions(options);
  const moddle = new BpmnModdle();
  const { definitions, warnings } = await parseDefinitions(xml, moddle);

  const policy = resolved.diPolicy;
  const pins = new Set(resolved.pins);
  const existingDi = (policy !== 'replace' || pins.size > 0)
    ? readExistingDi(definitions)
    : new Map<string, ExistingDiElement>();

  const model = analyzeDefinitions(definitions, (id) => {
    const shape = existingDi.get(id);
    if (policy === 'replace') return pins.has(id) && shape?.isExpanded === false;
    return shape?.isExpanded === false || (!!shape?.bounds && shape.isExpanded === undefined);
  });
  for (const warning of warnings) {
    model.diagnostics.push({
      severity: 'warning',
      code: 'BPMN_PARSE_WARNING',
      message: warning.message,
      ...(warning.element?.id ? { elementId: warning.element.id } : {}),
    });
  }
  layoutModel(model, resolved, existingDi.size > 0);
  applyDiPolicy(model, existingDi, resolved);
  placeFlowLabels(model);
  const resultMetrics = metrics(model);
  writeDiagramInterchange(moddle, model, resolved);

  let outputXml: string;
  try {
    ({ xml: outputXml } = await moddle.toXML(definitions, { format: true, preamble: true }));
  } catch (error) {
    throw new BpmnLayoutError(`Unable to serialize BPMN XML: ${(error as Error).message}`, [], { cause: error });
  }

  validateStrictXml(outputXml);
  const verificationModdle = new BpmnModdle();
  const reparsed = await verificationModdle.fromXML(outputXml);
  validateGeneratedDefinitions(reparsed.rootElement);
  const coverageDiagnostics = validateDiagramCoverage(reparsed.rootElement, model);
  if (coverageDiagnostics.length) {
    throw new BpmnLayoutError('Generated BPMN DI failed coverage validation.', coverageDiagnostics);
  }
  return { xml: outputXml, diagnostics: model.diagnostics, metrics: resultMetrics };
}
