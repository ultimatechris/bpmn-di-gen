import { analyzeDefinitions } from './analyze.js';
import { BpmnLayoutError } from './errors.js';
import { validBounds } from './geometry.js';
import type { LayoutModel, ProcessGraph } from './model.js';
import { parseDefinitions } from './parse.js';
import type { Diagnostic } from './types.js';
import { diGeometryDiagnostics } from './validate.js';

interface CheckResult {
  status: 'valid' | 'needs-layout' | 'invalid-input';
  diagnostics: Diagnostic[];
}

type GeometryKind = 'shape' | 'edge';
type Coverage = Map<string, GeometryKind>;
type DiagramScope = Pick<LayoutModel, 'graphs' | 'blackBoxParticipants' | 'messageEdges'>;
interface PlaneRequirements {
  scope: DiagramScope;
  coverage: Coverage;
}
const diType = { shape: 'bpmndi:BPMNShape', edge: 'bpmndi:BPMNEdge' } as const;
const diagramTagInParseWarning = /^unparsable content <(?:[^:/<>\s]+:)?BPMN(?:Diagram|Plane|Shape|Edge|Label(?:Style)?)[\s/>]/;

function collectCoverage(graph: ProcessGraph, coverage: Coverage, collapsed: ReadonlySet<string>): void {
  const endpoints = new Set([
    ...graph.nodes, ...graph.boundaryEvents, ...graph.annotations, ...graph.dataElements,
  ].map((element) => element.id));
  const shapes = [...endpoints, ...graph.lanes.map((lane) => lane.id), ...graph.groups.map((group) => group.id)];
  if (graph.participant) shapes.push(graph.participant.id);
  for (const id of shapes) coverage.set(id, 'shape');

  for (const edge of [...graph.edges, ...graph.dataAssociations]) coverage.set(edge.id, 'edge');
  for (const edge of graph.associations) {
    if (endpoints.has(edge.sourceId) && endpoints.has(edge.targetId)) coverage.set(edge.id, 'edge');
  }
  for (const node of graph.nodes) {
    if (node.subGraph && !collapsed.has(node.id)) collectCoverage(node.subGraph, coverage, collapsed);
  }
}

function planeCoverage(scope: DiagramScope, collapsed: ReadonlySet<string> = new Set()): Coverage {
  const coverage: Coverage = new Map();
  for (const graph of scope.graphs) collectCoverage(graph, coverage, collapsed);
  for (const participant of scope.blackBoxParticipants) coverage.set(participant.id, 'shape');
  for (const edge of scope.messageEdges) {
    if (coverage.get(edge.sourceId) === 'shape' && coverage.get(edge.targetId) === 'shape') {
      coverage.set(edge.id, 'edge');
    }
  }
  return coverage;
}

function expectedPlanes(model: LayoutModel): Map<string, PlaneRequirements> {
  const scopes = new Map<string, DiagramScope>();
  if (model.collaboration) scopes.set(model.collaboration.id, model);
  else for (const graph of model.graphs) {
    scopes.set(graph.process.id, { graphs: [graph], blackBoxParticipants: [], messageEdges: [] });
  }
  const planes = new Map<string, PlaneRequirements>();
  for (const [id, scope] of scopes) {
    const coverage = planeCoverage(scope);
    if (!id || [...coverage.keys()].some((elementId) => !elementId)) {
      throw new BpmnLayoutError('Layoutable BPMN elements and diagram owners must have IDs.');
    }
    planes.set(id, { scope, coverage });
  }
  return planes;
}

function diagramCoverageDiagnostics(definitions: any, expected: Map<string, PlaneRequirements>): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const missingByOwner = new Map<string, Array<[string, GeometryKind]>>();
  const expectedEntries = new Map<string, { ownerId: string; kind: GeometryKind }>();
  for (const [ownerId, { coverage }] of expected) {
    for (const [id, kind] of coverage) expectedEntries.set(id, { ownerId, kind });
  }
  for (const diagram of definitions.diagrams ?? []) {
    const plane = diagram.plane;
    const owner = plane?.bpmnElement;
    if (!owner?.id || !['Process', 'Collaboration', 'SubProcess'].some((type) => owner.$instanceOf(`bpmn:${type}`))) {
      diagnostics.push({
        severity: 'error', code: 'INVALID_DI_PLANE',
        message: 'A BPMN diagram must have a plane that references a process, collaboration, or subprocess.',
        elementId: owner?.id ?? plane?.id ?? diagram.id,
      });
      continue;
    }

    const present = new Set<string>();
    const collapsed = new Set<string>();
    for (const entry of plane.planeElement ?? []) {
      const id = entry.bpmnElement?.id;
      if (!id) continue;
      if (entry.$type === diType.shape
        && entry.bpmnElement.$instanceOf('bpmn:SubProcess')
        && (entry.isExpanded === false || (entry.isExpanded === undefined && validBounds(entry.bounds)))) {
        collapsed.add(id);
      }
      const expectedEntry = expectedEntries.get(id);
      if (expectedEntry && expected.has(owner.id) && expectedEntry.ownerId !== owner.id) {
        diagnostics.push({
          severity: 'error', code: 'DI_ELEMENT_WRONG_PLANE', elementId: id,
          message: `${id} belongs on a diagram for ${expectedEntry.ownerId}, not ${owner.id}.`,
        });
      }
      if (expectedEntry && entry.$type !== diType[expectedEntry.kind]) {
        diagnostics.push({
          severity: 'error', code: 'INVALID_DI_ELEMENT_TYPE', elementId: id,
          message: `${id} requires a DI ${expectedEntry.kind}, but ${entry.id ?? 'the diagram entry'} is a ${entry.$type}.`,
        });
      }
      const key = `${entry.$type}:${id}`;
      if (present.has(key)) {
        diagnostics.push({
          severity: 'error', code: 'DUPLICATE_DI_ELEMENT', elementId: id,
          message: `More than one DI entry depicts ${id} on plane ${plane.id ?? owner.id}.`,
        });
      }
      present.add(key);
    }
    const requirements = expected.get(owner.id);
    if (!requirements) continue;
    const coverage = collapsed.size ? planeCoverage(requirements.scope, collapsed) : requirements.coverage;
    const missing = [...coverage.entries()].filter(([id, kind]) => !present.has(`${diType[kind]}:${id}`));
    const previous = missingByOwner.get(owner.id);
    if (!previous || previous.length > missing.length) missingByOwner.set(owner.id, missing);
  }

  for (const ownerId of expected.keys()) {
    const missing = missingByOwner.get(ownerId);
    if (!missing) {
      diagnostics.push({
        severity: 'error', code: 'MISSING_DIAGRAM', elementId: ownerId,
        message: `No BPMN diagram plane depicts ${ownerId}.`,
      });
      continue;
    }
    for (const [id, kind] of missing) {
      diagnostics.push({
        severity: 'error', code: kind === 'shape' ? 'MISSING_DI_SHAPE' : 'MISSING_DI_EDGE', elementId: id,
        message: `No DI ${kind} depicts ${id} on the diagram for ${ownerId}.`,
      });
    }
  }
  return diagnostics;
}

export async function checkDi(xml: string): Promise<CheckResult> {
  let parsed: Awaited<ReturnType<typeof parseDefinitions>>;
  let model: LayoutModel;
  let expected: Map<string, PlaneRequirements>;
  try {
    parsed = await parseDefinitions(xml);
    model = analyzeDefinitions(parsed.definitions, () => false);
    expected = expectedPlanes(model);
  } catch (error) {
    if (!(error instanceof BpmnLayoutError)) throw error;
    return {
      status: 'invalid-input',
      diagnostics: [{ severity: 'error', code: 'INVALID_BPMN', message: error.message }, ...error.diagnostics],
    };
  }

  const diagnostics = [...model.diagnostics];
  const diagramWarnings: Diagnostic[] = [];
  for (const warning of parsed.warnings) {
    const type = warning.element?.$type;
    const duplicateId = /^duplicate ID <(.+)>$/.exec(warning.error?.message ?? '')?.[1];
    // The XML reader reports the tag that was rejected, without a typed element.
    if (duplicateId && diagramTagInParseWarning.test(warning.message)) {
      diagramWarnings.push({
        severity: 'error', code: 'DUPLICATE_DI_ID', message: warning.message, elementId: duplicateId,
      });
    } else if (type?.startsWith('bpmndi:') || type?.startsWith('di:') || type?.startsWith('dc:')) {
      diagramWarnings.push({
        severity: 'error', code: 'INVALID_DI_REFERENCE', message: warning.message, elementId: warning.element?.id,
      });
    } else {
      const invalid = duplicateId !== undefined || (type?.startsWith('bpmn:') && warning.property);
      diagnostics.push({
        severity: invalid ? 'error' : 'warning', code: invalid ? 'INVALID_BPMN' : 'BPMN_PARSE_WARNING',
        message: warning.message, elementId: warning.element?.id,
      });
    }
  }
  if (diagnostics.some(({ severity }) => severity === 'error')) return { status: 'invalid-input', diagnostics };

  const diagramIssues = [
    ...diagramWarnings,
    ...diGeometryDiagnostics(parsed.definitions),
    ...diagramCoverageDiagnostics(parsed.definitions, expected),
  ];
  return {
    status: diagramIssues.length ? 'needs-layout' : 'valid',
    diagnostics: [...diagnostics, ...diagramIssues],
  };
}
