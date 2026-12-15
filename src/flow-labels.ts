import { contains, expanded, overlaps } from './geometry.js';
import type { LayoutEdge, LayoutModel, ProcessGraph } from './model.js';
import type { Bounds, Diagnostic, Point } from './types.js';

const LABEL_CLEARANCE = 3;
const LABEL_GAPS = [8, 16, 28];
const ANCHOR_FRACTIONS = [0.5, 0.25, 0.75];
const MAX_LABEL_WIDTH = 200;
const COMPACT_LABEL_WIDTH = 64;
const SHAPE_CAPTION_WIDTH = 90;

interface Segment {
  start: Point;
  end: Point;
  length: number;
}

interface RoutedFlow {
  edge: LayoutEdge;
  segments: Segment[];
  container?: Bounds;
}

interface LabelScene {
  flows: RoutedFlow[];
  obstacles: Bounds[];
  frames: Bounds[];
  segments: Segment[];
}

function routeSegments(points: readonly Point[] = []): Segment[] {
  const segments: Segment[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    if (Number.isFinite(length) && length > 0) segments.push({ start, end, length });
  }
  return segments;
}

function collectFlows(scene: LabelScene, edges: readonly LayoutEdge[], container?: Bounds): void {
  for (const edge of edges) {
    if (!edge.points) continue;
    const segments = routeSegments(edge.points);
    scene.flows.push({ edge, segments, container });
    for (const segment of segments) scene.segments.push(segment);
  }
}

function collectGraph(scene: LabelScene, graph: ProcessGraph, container = graph.participant?.bounds): void {
  if (container) scene.frames.push(container);
  for (const lane of graph.lanes) if (lane.bounds) scene.frames.push(lane.bounds);
  for (const group of graph.groups) if (group.bounds) scene.frames.push(group.bounds);
  for (const node of graph.nodes) {
    if (node.subGraph) collectGraph(scene, node.subGraph, node.bounds);
    else if (node.bounds) {
      scene.obstacles.push(node.bounds);
      if (node.element.$instanceOf?.('bpmn:Gateway') || node.element.$instanceOf?.('bpmn:Event')) {
        addShapeCaption(scene, node.bounds, node.element.name);
      }
    }
  }
  for (const shape of [...graph.boundaryEvents, ...graph.annotations, ...graph.dataElements]) {
    if (shape.bounds) scene.obstacles.push(shape.bounds);
  }
  for (const event of graph.boundaryEvents) {
    if (event.bounds) addShapeCaption(scene, event.bounds, event.element.name);
  }
  for (const edge of [...graph.associations, ...graph.dataAssociations]) {
    for (const segment of routeSegments(edge.points)) scene.segments.push(segment);
  }
  collectFlows(scene, graph.edges, container);
}

function addShapeCaption(scene: LabelScene, bounds: Bounds, name: unknown): void {
  if (typeof name !== 'string' || !name.trim()) return;
  const size = estimateLabelSize(name.trim(), SHAPE_CAPTION_WIDTH);
  scene.obstacles.push({
    x: bounds.x + (bounds.width - size.width) / 2,
    y: bounds.y + bounds.height,
    ...size,
  });
}

function estimateLabelSize(name: string, maxWidth: number): Pick<Bounds, 'width' | 'height'> {
  // Use fixed glyph estimates so layout stays deterministic without a browser or fonts.
  const padding = 8;
  const lineLimit = maxWidth - padding;
  let width = 28;
  let rows = 0;
  for (const line of name.split(/\r\n?|\n/u)) {
    let lineWidth = 0;
    let rowWidth = 0;
    rows += 1;
    for (const word of line.trim().split(/\s+/u)) {
      let wordWidth = 0;
      for (const char of word) wordWidth += /^[\x00-\x7F]$/u.test(char) ? 8 : 12;
      lineWidth += (lineWidth ? 8 : 0) + wordWidth;
      if (rowWidth && rowWidth + 8 + wordWidth > lineLimit) {
        rows += 1;
        rowWidth = 0;
      }
      const extraRows = Math.max(0, Math.ceil(wordWidth / lineLimit) - 1);
      rows += extraRows;
      rowWidth += (rowWidth ? 8 : 0) + wordWidth - extraRows * lineLimit;
    }
    width = Math.max(width, Math.min(maxWidth, lineWidth + padding));
  }
  return { width, height: rows * 16 + 2 };
}

function crossesBounds({ start, end }: Segment, bounds: Bounds): boolean {
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  if (Math.max(start.x, end.x) < bounds.x || Math.min(start.x, end.x) > right
    || Math.max(start.y, end.y) < bounds.y || Math.min(start.y, end.y) > bottom) return false;
  if (start.x === end.x || start.y === end.y) return true;

  // Saved routes can include diagonal segments. Both axes must intersect at the same point on the segment.
  const x0 = (bounds.x - start.x) / (end.x - start.x);
  const x1 = (right - start.x) / (end.x - start.x);
  const y0 = (bounds.y - start.y) / (end.y - start.y);
  const y1 = (bottom - start.y) / (end.y - start.y);
  return Math.max(0, Math.min(x0, x1), Math.min(y0, y1)) <= Math.min(1, Math.max(x0, x1), Math.max(y0, y1));
}

function anchorFractions(segment: Segment, horizontal: boolean, scene: LabelScene): number[] {
  // Also try the middle of gaps between shapes and container borders crossed by the route.
  const axis = horizontal ? 'x' : 'y';
  const span = segment.end[axis] - segment.start[axis];
  const breaks = new Set([0, 1]);
  for (const bounds of [...scene.obstacles, ...scene.frames]) {
    if (!crossesBounds(segment, bounds)) continue;
    const size = horizontal ? bounds.width : bounds.height;
    for (const position of [bounds[axis], bounds[axis] + size]) {
      const fraction = (position - segment.start[axis]) / span;
      if (fraction > 0 && fraction < 1) breaks.add(fraction);
    }
  }
  const splitPoints = [...breaks].sort((a, b) => a - b);
  const mids = splitPoints.slice(1).map((point, index) => (point + splitPoints[index]) / 2);
  return [...new Set([...ANCHOR_FRACTIONS, ...mids])];
}

function* candidateBounds(flow: RoutedFlow, scene: LabelScene, name: string): Generator<Bounds> {
  const segments = [...flow.segments].sort((a, b) => b.length - a.length);
  const anchors = segments.flatMap((segment) => {
    const dx = segment.end.x - segment.start.x;
    const dy = segment.end.y - segment.start.y;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    return anchorFractions(segment, horizontal, scene).map((fraction) => ({
      x: segment.start.x + dx * fraction,
      y: segment.start.y + dy * fraction,
      horizontal,
    }));
  });

  for (const maxWidth of [MAX_LABEL_WIDTH, COMPACT_LABEL_WIDTH]) {
    const size = estimateLabelSize(name, maxWidth);
    for (const gap of LABEL_GAPS) {
      for (const { x, y, horizontal } of anchors) {
        const centerX = x - size.width / 2;
        const centerY = y - size.height / 2;
        const positions = horizontal
          ? [{ x: centerX, y: y - gap - size.height }, { x: centerX, y: y + gap }]
          : [{ x: x + gap, y: centerY }, { x: x - gap - size.width, y: centerY }];
        for (const position of positions) {
          yield { x: Math.round(position.x), y: Math.round(position.y), ...size };
        }
      }
    }
  }
}

function findPlacement(flow: RoutedFlow, scene: LabelScene, name: string): Bounds | undefined {
  for (const bounds of candidateBounds(flow, scene, name)) {
    const padded = expanded(bounds, LABEL_CLEARANCE);
    if ((!flow.container || contains(flow.container, padded))
      && !scene.obstacles.some((other) => overlaps(other, padded))
      && !scene.frames.some((frame) => overlaps(frame, padded) && !contains(frame, padded))
      && !scene.segments.some((segment) => crossesBounds(segment, padded))) return bounds;
  }
  return undefined;
}

function placeScene(scene: LabelScene, diagnostics: Diagnostic[]): void {
  for (const { edge } of scene.flows) {
    if (edge.labelBounds) scene.obstacles.push(edge.labelBounds);
  }
  for (const flow of scene.flows) {
    const { edge } = flow;
    const name = typeof edge.element.name === 'string' ? edge.element.name.trim() : '';
    if (!name || edge.labelBounds) continue;

    const bounds = findPlacement(flow, scene, name);
    if (bounds) {
      edge.labelBounds = bounds;
      scene.obstacles.push(bounds);
    } else {
      diagnostics.push({
        severity: 'warning',
        code: 'FLOW_LABEL_UNPLACED',
        elementId: edge.id,
        message: `Could not place a clear label near flow ${edge.id}.`,
      });
    }
  }
}

export function placeFlowLabels(model: LayoutModel): void {
  const planes = model.collaboration ? [model.graphs] : model.graphs.map((graph) => [graph]);
  for (const graphs of planes) {
    const scene: LabelScene = { flows: [], obstacles: [], frames: [], segments: [] };
    for (const graph of graphs) collectGraph(scene, graph);
    if (model.collaboration) {
      for (const participant of model.blackBoxParticipants) {
        if (participant.bounds) scene.obstacles.push(participant.bounds);
      }
      collectFlows(scene, model.messageEdges);
    }
    placeScene(scene, model.diagnostics);
  }
}
