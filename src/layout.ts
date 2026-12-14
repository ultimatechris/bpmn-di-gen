import { compareIds } from './compare-ids.js';
import { contains, expanded, fitBounds, intersection, overlaps, unionBounds } from './geometry.js';
import type {
  LayoutAssociation, LayoutBoundaryEvent, LayoutDataAssociation, LayoutEdge, LayoutLane,
  LayoutModel, LayoutNode, LayoutParticipant, ProcessGraph,
} from './model.js';
import type { Bounds, Diagnostic, LayoutOptions, Point } from './types.js';
import { assignEdgePorts, outsideStub, type PortSide } from './ports.js';
import { assignRanks } from './rank.js';
import type { ExistingDiElement } from './read-di.js';
import { routeHitsBounds, routeOrthogonal, type OccupiedSegment } from './router.js';

interface Spacing {
  rankGap: number;
  nodeGap: number;
  paddingX: number;
  paddingY: number;
  laneMinHeight: number;
  poolGap: number;
  routingClearance: number;
  edgeSeparation: number;
}

const SPACING: Record<NonNullable<LayoutOptions['spacing']>, Spacing> = {
  compact: {
    rankGap: 70, nodeGap: 25, paddingX: 35, paddingY: 25, laneMinHeight: 110, poolGap: 50,
    routingClearance: 8, edgeSeparation: 8,
  },
  normal: {
    rankGap: 110, nodeGap: 40, paddingX: 55, paddingY: 35, laneMinHeight: 140, poolGap: 70,
    routingClearance: 10, edgeSeparation: 10,
  },
  spacious: {
    rankGap: 160, nodeGap: 60, paddingX: 80, paddingY: 50, laneMinHeight: 180, poolGap: 100,
    routingClearance: 12, edgeSeparation: 12,
  },
};

const POOL_HEADER = 30;
const LANE_HEADER = 30;
const BLACK_BOX_PARTICIPANT_HEIGHT = 120;
const SUBPROCESS_PADDING = 40;
const BOUNDARY_EVENT_GAP = 4;

function boundaryEventsByHost(graph: ProcessGraph): Map<string, LayoutBoundaryEvent[]> {
  const byHost = new Map<string, LayoutBoundaryEvent[]>();
  for (const event of graph.boundaryEvents) {
    const attached = byHost.get(event.hostId) ?? [];
    attached.push(event);
    byHost.set(event.hostId, attached);
  }
  return byHost;
}

function descendants(lane: LayoutLane, byId: Map<string, LayoutLane>): LayoutLane[] {
  if (!lane.childIds.length) return [lane];
  return lane.childIds.flatMap((id) => descendants(byId.get(id)!, byId));
}

function effectiveLeaf(node: LayoutNode, leaves: LayoutLane[], byId: Map<string, LayoutLane>): LayoutLane {
  const selected = node.laneId ? byId.get(node.laneId) : undefined;
  if (!selected) return leaves[0];
  return descendants(selected, byId)[0];
}

function rankLayout(nodes: LayoutNode[], rankGap: number): { widths: number[]; offsets: number[]; contentWidth: number } {
  const maxRank = nodes.reduce((maximum, node) => Math.max(maximum, node.rank), 0);
  const widths = Array.from({ length: maxRank + 1 }, () => 100);
  for (const node of nodes) {
    if (node.width > widths[node.rank]) widths[node.rank] = node.width;
  }
  const offsets: number[] = new Array(maxRank + 1).fill(0);
  for (let rank = 1; rank <= maxRank; rank += 1) {
    offsets[rank] = offsets[rank - 1] + widths[rank - 1] + rankGap;
  }
  return { widths, offsets, contentWidth: offsets[maxRank] + widths[maxRank] };
}

function presizeSubprocesses(graph: ProcessGraph, spacing: Spacing): void {
  for (const node of graph.nodes) {
    if (!node.subGraph) continue;
    if (node.subGraph.width > 0) continue;
    presizeSubprocesses(node.subGraph, spacing);
    layoutGraph(node.subGraph, 0, 0, spacing);
    if (node.subGraph.boundaryEvents.length) placeBoundaryEvents(node.subGraph);
    if (node.subGraph.annotations.length) placeAnnotations(node.subGraph, spacing, () => false, true);
    if (node.subGraph.dataElements.length) placeDataElements(node.subGraph, spacing);
    let minX = 0;
    let minY = 0;
    let maxX = node.subGraph.width;
    let maxY = node.subGraph.height;
    for (const shape of [...node.subGraph.boundaryEvents, ...node.subGraph.annotations, ...node.subGraph.dataElements]) {
      if (!shape.bounds) continue;
      minX = Math.min(minX, shape.bounds.x);
      minY = Math.min(minY, shape.bounds.y);
      maxX = Math.max(maxX, shape.bounds.x + shape.bounds.width);
      maxY = Math.max(maxY, shape.bounds.y + shape.bounds.height);
    }
    if (minX < 0 || minY < 0) {
      shiftGraph(node.subGraph, -minX, -minY);
      maxX -= minX;
      maxY -= minY;
    }
    node.subGraph.width = maxX;
    node.subGraph.height = maxY;
    node.width = node.subGraph.width + SUBPROCESS_PADDING * 2;
    node.height = node.subGraph.height + SUBPROCESS_PADDING * 2;
  }
}

function exceptionOnlyNodes(graph: ProcessGraph, hostByBoundary: ReadonlyMap<string, string>): Set<string> {
  if (!hostByBoundary.size) return new Set();
  const hasIncoming = new Set<string>();
  const normalTargets = new Map<string, string[]>();
  for (const edge of graph.edges) {
    hasIncoming.add(edge.targetId);
    if (hostByBoundary.has(edge.sourceId)) continue;
    const targets = normalTargets.get(edge.sourceId) ?? [];
    targets.push(edge.targetId);
    normalTargets.set(edge.sourceId, targets);
  }
  const roots = graph.nodes.filter((node) => !hasIncoming.has(node.id)).map((node) => node.id);
  if (!roots.length) return new Set();
  const normalReachable = new Set<string>(roots);
  const queue = [...roots];
  while (queue.length) {
    const current = queue.pop()!;
    for (const next of normalTargets.get(current) ?? []) {
      if (!normalReachable.has(next)) {
        normalReachable.add(next);
        queue.push(next);
      }
    }
  }
  return new Set(graph.nodes.filter((node) => !normalReachable.has(node.id)).map((node) => node.id));
}

function layoutGraph(graph: ProcessGraph, x: number, y: number, spacing: Spacing): void {
  presizeSubprocesses(graph, spacing);
  const boundaryEvents = boundaryEventsByHost(graph);
  const hostByBoundary = new Map(graph.boundaryEvents.map((event) => [event.id, event.hostId]));
  for (const node of graph.nodes) {
    const attached = boundaryEvents.get(node.id);
    if (attached && attached.length > 1) {
      const requiredWidth = attached.reduce((width, event) => width + event.width + BOUNDARY_EVENT_GAP, 0);
      node.width = Math.max(node.width, requiredWidth - BOUNDARY_EVENT_GAP);
    }
  }
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const rankEdges: LayoutEdge[] = [];
  const boundaryEdgeProxies: Array<{ edge: LayoutEdge; proxy: LayoutEdge }> = [];
  for (const edge of graph.edges) {
    const sourceId = hostByBoundary.get(edge.sourceId) ?? edge.sourceId;
    const targetId = hostByBoundary.get(edge.targetId) ?? edge.targetId;
    if (!nodeIds.has(sourceId) || !nodeIds.has(targetId)) continue;
    if (sourceId === edge.sourceId && targetId === edge.targetId) {
      rankEdges.push(edge);
    } else {
      const proxy = { ...edge, sourceId, targetId };
      rankEdges.push(proxy);
      boundaryEdgeProxies.push({ edge, proxy });
    }
  }
  assignRanks(graph.nodes, rankEdges);
  for (const { edge, proxy } of boundaryEdgeProxies) edge.backward = proxy.backward;
  const exceptionOnly = exceptionOnlyNodes(graph, hostByBoundary);
  const sortColumn = (nodes: LayoutNode[]): void => {
    nodes.sort((a, b) =>
      Number(exceptionOnly.has(a.id)) - Number(exceptionOnly.has(b.id))
      || a.order - b.order
      || compareIds(a.id, b.id));
  };
  const { widths: rankWidths, offsets: rankOffsets, contentWidth: ranksWidth } = rankLayout(graph.nodes, spacing.rankGap);
  const contentWidth = ranksWidth + spacing.paddingX * 2;

  if (!graph.lanes.length) {
    const byRank = new Map<number, LayoutNode[]>();
    for (const node of graph.nodes) {
      const group = byRank.get(node.rank) ?? [];
      group.push(node);
      byRank.set(node.rank, group);
    }
    const maximumColumnHeight = [...byRank.values()].reduce((maximum, nodes) => Math.max(
      maximum,
      nodes.reduce((total, node) => total + node.height, 0) + Math.max(0, nodes.length - 1) * spacing.nodeGap,
    ), 0);
    const contentHeight = Math.max(spacing.laneMinHeight, maximumColumnHeight + spacing.paddingY * 2);
    const poolOffset = graph.participant ? POOL_HEADER : 0;
    const contentX = x + poolOffset + spacing.paddingX;
    for (const [rank, nodes] of byRank) {
      sortColumn(nodes);
      const totalHeight = nodes.reduce((total, node) => total + node.height, 0)
        + Math.max(0, nodes.length - 1) * spacing.nodeGap;
      let nodeY = y + (contentHeight - totalHeight) / 2;
      for (const node of nodes) {
        node.bounds = {
          x: contentX + rankOffsets[rank] + (rankWidths[rank] - node.width) / 2,
          y: nodeY,
          width: node.width,
          height: node.height,
        };
        nodeY += node.height + spacing.nodeGap;
      }
    }
    graph.width = contentWidth + poolOffset;
    graph.height = contentHeight;
    if (graph.participant) graph.participant.bounds = { x, y, width: graph.width, height: graph.height };
    return;
  }

  const laneById = new Map(graph.lanes.map((lane) => [lane.id, lane]));
  const leaves = graph.lanes.filter((lane) => !lane.childIds.length);
  const maximumDepth = graph.lanes.reduce((maximum, lane) => Math.max(maximum, lane.depth), 0);
  const participantOffset = graph.participant ? POOL_HEADER : 0;
  const contentX = x + participantOffset + (maximumDepth + 1) * LANE_HEADER + spacing.paddingX;
  const right = contentX + contentWidth - spacing.paddingX;
  const leafHeights = new Map<string, number>();
  const nodesByLeaf = new Map(leaves.map((leaf) => [leaf.id, [] as LayoutNode[]]));

  for (const node of graph.nodes) {
    const leaf = effectiveLeaf(node, leaves, laneById);
    nodesByLeaf.get(leaf.id)!.push(node);
  }

  for (const leaf of leaves) {
    const laneNodes = nodesByLeaf.get(leaf.id)!;
    const rankCounts = new Map<number, LayoutNode[]>();
    for (const node of laneNodes) {
      const group = rankCounts.get(node.rank) ?? [];
      group.push(node);
      rankCounts.set(node.rank, group);
    }
    const needed = [...rankCounts.values()].reduce((maximum, nodes) => Math.max(
      maximum,
      nodes.reduce((total, node) => total + node.height, 0) + Math.max(0, nodes.length - 1) * spacing.nodeGap,
    ), 0);
    leafHeights.set(leaf.id, Math.max(spacing.laneMinHeight, needed + spacing.paddingY * 2));
  }

  let laneY = y;
  for (const leaf of leaves) {
    const height = leafHeights.get(leaf.id)!;
    leaf.bounds = {
      x: x + participantOffset + leaf.depth * LANE_HEADER,
      y: laneY,
      width: right - (x + participantOffset + leaf.depth * LANE_HEADER),
      height,
    };
    const laneNodes = nodesByLeaf.get(leaf.id)!;
    const rankGroups = new Map<number, LayoutNode[]>();
    for (const node of laneNodes) {
      const group = rankGroups.get(node.rank) ?? [];
      group.push(node);
      rankGroups.set(node.rank, group);
    }
    for (const [rank, nodes] of rankGroups) {
      sortColumn(nodes);
      const totalHeight = nodes.reduce((total, node) => total + node.height, 0)
        + Math.max(0, nodes.length - 1) * spacing.nodeGap;
      let nodeY = laneY + (height - totalHeight) / 2;
      for (const node of nodes) {
        node.bounds = {
          x: contentX + rankOffsets[rank] + (rankWidths[rank] - node.width) / 2,
          y: nodeY,
          width: node.width,
          height: node.height,
        };
        nodeY += node.height + spacing.nodeGap;
      }
    }
    laneY += height;
  }

  for (const lane of [...graph.lanes].sort((a, b) => b.depth - a.depth)) {
    if (!lane.childIds.length) continue;
    const children = lane.childIds.map((id) => laneById.get(id)!).filter((child) => child.bounds);
    const top = children.reduce((minimum, child) => Math.min(minimum, child.bounds!.y), Number.POSITIVE_INFINITY);
    const bottom = children.reduce(
      (maximum, child) => Math.max(maximum, child.bounds!.y + child.bounds!.height),
      Number.NEGATIVE_INFINITY,
    );
    const laneX = x + participantOffset + lane.depth * LANE_HEADER;
    lane.bounds = { x: laneX, y: top, width: right - laneX, height: bottom - top };
  }

  graph.width = right - x;
  graph.height = laneY - y;
  if (graph.participant) graph.participant.bounds = { x, y, width: graph.width, height: graph.height };
}

function centerY(bounds: Bounds): number {
  return bounds.y + bounds.height / 2;
}

function centerX(bounds: Bounds): number {
  return bounds.x + bounds.width / 2;
}

function segmentKey(edgeId: string, start: Point, end: Point): string {
  const forward = start.x < end.x || (start.x === end.x && start.y <= end.y);
  const a = forward ? start : end;
  const b = forward ? end : start;
  return `${edgeId}\0${a.x},${a.y}:${b.x},${b.y}`;
}

function addOccupiedSegments(
  edgeId: string,
  points: Point[],
  occupied: OccupiedSegment[],
  seen: Set<string>,
): void {
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if ((start.x === end.x || start.y === end.y) && (start.x !== end.x || start.y !== end.y)) {
      const key = segmentKey(edgeId, start, end);
      if (!seen.has(key)) {
        seen.add(key);
        occupied.push({ edgeId, start, end });
      }
    }
  }
}

function horizontalCorridorBlocked(
  sourceId: string,
  targetId: string,
  source: Bounds,
  target: Bounds,
  boundsById: Map<string, Bounds>,
  clearance: number,
): boolean {
  const startX = source.x + source.width;
  const endX = target.x;
  if (endX <= startX) return false;
  const y = centerY(source);
  if (y !== centerY(target)) return false;
  for (const [id, bounds] of boundsById) {
    if (id === sourceId || id === targetId) continue;
    const obstacle = expanded(bounds, clearance);
    if (y > obstacle.y && y < obstacle.y + obstacle.height
      && Math.min(endX, obstacle.x + obstacle.width) - Math.max(startX, obstacle.x) > 0) return true;
  }
  return false;
}

function gatewayPort(point: Point, side: PortSide, bounds: Bounds | undefined): Point {
  if (!bounds) return point;
  // Slots are allocated on the bounding box. Move the waypoint inward to the diamond.
  if (side === 'left' || side === 'right') {
    const inset = Math.abs(point.y - centerY(bounds)) * bounds.width / bounds.height;
    return { x: point.x + (side === 'left' ? inset : -inset), y: point.y };
  }
  const inset = Math.abs(point.x - centerX(bounds)) * bounds.height / bounds.width;
  return { x: point.x, y: point.y + (side === 'top' ? inset : -inset) };
}

function routeSequenceEdges(
  graph: ProcessGraph, spacing: Spacing, vertical: boolean, partial?: PartialLayout, container?: Bounds,
): void {
  const boundsById = new Map<string, Bounds>();
  const gatewayBounds = new Map<string, Bounds>();
  for (const node of graph.nodes) {
    if (!node.bounds) continue;
    boundsById.set(node.id, node.bounds);
    if (node.element.$instanceOf?.('bpmn:Gateway')) gatewayBounds.set(node.id, node.bounds);
  }
  for (const be of graph.boundaryEvents) { if (be.bounds) boundsById.set(be.id, be.bounds); }
  const boundaryHosts = new Map(graph.boundaryEvents.map((event) => [event.id, event.hostId]));
  const boundaryEventIds = new Set(boundaryHosts.keys());
  const ports = assignEdgePorts(graph.edges, boundsById, (edge) => {
    const hostId = boundaryHosts.get(edge.sourceId);
    if (hostId) {
      const event = boundsById.get(edge.sourceId)!;
      const host = boundsById.get(hostId);
      const targetSide = edge.backward ? 'top' : 'left';
      if (host && centerY(event) <= host.y) return ['top', targetSide];
      if (host && centerX(event) <= host.x) return ['left', targetSide];
      if (host && centerX(event) >= host.x + host.width) return ['right', targetSide];
      return ['bottom', targetSide];
    }
    const source = boundsById.get(edge.sourceId)!;
    const target = boundsById.get(edge.targetId)!;
    if (edge.backward) {
      if (source.x >= target.x + target.width && centerY(source) > centerY(target)) {
        // After transposition the return enters from the right, clear of the caption below the gateway.
        return ['right', vertical ? 'bottom' : 'right'];
      }
      return ['top', 'top'];
    }
    if (horizontalCorridorBlocked(
      edge.sourceId,
      edge.targetId,
      source,
      target,
      boundsById,
      spacing.routingClearance,
    )) return ['top', 'top'];
    return ['right', 'left'];
  });
  const obstacles = [...boundsById.values()].map((bounds) => expanded(bounds, spacing.routingClearance));
  const occupied: OccupiedSegment[] = [];
  const occupiedKeys = new Set<string>();
  const saved = new Set<string>();
  if (partial) {
    for (const edge of graph.edges) {
      const points = partial.savedRoute(edge.id);
      if (!points) continue;
      edge.points = points;
      saved.add(edge.id);
      addOccupiedSegments(edge.id, points, occupied, occupiedKeys);
    }
  }
  const orderedEdges = [...graph.edges].sort((left, right) => {
    const leftBoundary = boundaryEventIds.has(left.sourceId) ? 1 : 0;
    const rightBoundary = boundaryEventIds.has(right.sourceId) ? 1 : 0;
    const category = Number(left.backward) - Number(right.backward) || leftBoundary - rightBoundary;
    if (category !== 0) return category;
    const leftSource = boundsById.get(left.sourceId)!;
    const leftTarget = boundsById.get(left.targetId)!;
    const rightSource = boundsById.get(right.sourceId)!;
    const rightTarget = boundsById.get(right.targetId)!;
    const leftDistance = Math.abs(centerX(leftTarget) - centerX(leftSource)) + Math.abs(centerY(leftTarget) - centerY(leftSource));
    const rightDistance = Math.abs(centerX(rightTarget) - centerX(rightSource)) + Math.abs(centerY(rightTarget) - centerY(rightSource));
    return leftDistance - rightDistance || compareIds(left.id, right.id);
  });

  const laneById = new Map(graph.lanes.map((lane) => [lane.id, lane]));
  const leaves = graph.lanes.filter((lane) => !lane.childIds.length);
  const laneByNodeId = new Map(partial && leaves.length ? graph.nodes.map((node) =>
    [node.id, effectiveLeaf(node, leaves, laneById)] as const) : []);
  for (const edge of orderedEdges) {
    let area = container;
    const sourceLane = laneByNodeId.get(boundaryHosts.get(edge.sourceId) ?? edge.sourceId);
    if (sourceLane && sourceLane === laneByNodeId.get(boundaryHosts.get(edge.targetId) ?? edge.targetId)) {
      for (let lane: LayoutLane | undefined = sourceLane; lane; lane = lane.parentId ? laneById.get(lane.parentId) : undefined) {
        area = intersection(area, lane.bounds);
      }
    }
    const inArea = ({ x, y }: Point): boolean => !area || (x >= area.x && x <= area.x + area.width
      && y >= area.y && y <= area.y + area.height);
    if (saved.has(edge.id)) {
      if (!edge.points!.every(inArea)) warnRouteConflict(partial!, edge.id);
      continue;
    }
    const edgePorts = ports.get(edge.id);
    if (!edgePorts) continue;
    const startPort = gatewayPort(edgePorts.source, edgePorts.sourceSide, gatewayBounds.get(edge.sourceId));
    const endPort = gatewayPort(edgePorts.target, edgePorts.targetSide, gatewayBounds.get(edge.targetId));
    const routingArea = inArea(startPort) && inArea(endPort) ? area : undefined;
    const fitStub = ({ x, y }: Point): Point => routingArea ? {
      x: Math.max(routingArea.x, Math.min(x, routingArea.x + routingArea.width)),
      y: Math.max(routingArea.y, Math.min(y, routingArea.y + routingArea.height)),
    } : { x, y };
    edge.points = routeOrthogonal({
      edgeId: edge.id,
      startPort,
      endPort,
      startStub: fitStub(outsideStub(edgePorts.source, edgePorts.sourceSide, spacing.routingClearance)),
      endStub: fitStub(outsideStub(edgePorts.target, edgePorts.targetSide, spacing.routingClearance)),
      area: routingArea,
      obstacles,
      occupiedSegments: occupied,
      options: {
        trackSeparation: spacing.edgeSeparation,
        outerMargin: Math.max(8, spacing.paddingY - spacing.routingClearance),
        bendCost: spacing.edgeSeparation * 3,
        // A crossing is undesirable, but it must not justify a diagram-scale detour.
        // Pricing it at six rank gaps permits a local bypass, not a diagram-scale detour.
        crossingCost: edge.backward ? 20_000 : spacing.rankGap * 6,
        overlapCost: 100_000,
        overlapLengthCost: 200,
      },
    });
    if (partial && (!edge.points.every(inArea) || routeHitsBounds(edge.points,
      [...boundsById].filter(([id]) => id !== edge.sourceId && id !== edge.targetId).map(([, bounds]) => bounds)))) {
      warnRouteConflict(partial, edge.id);
    }
    addOccupiedSegments(edge.id, edge.points, occupied, occupiedKeys);
  }
}

function endpointBounds(model: LayoutModel, id: string): Bounds | undefined {
  function nodeBounds(graph: ProcessGraph): Bounds | undefined {
    const boundaryEvent = graph.boundaryEvents.find((event) => event.id === id);
    if (boundaryEvent?.bounds) return boundaryEvent.bounds;
    for (const node of graph.nodes) {
      if (node.id === id && node.bounds) return node.bounds;
      if (node.subGraph) {
        const bounds = nodeBounds(node.subGraph);
        if (bounds) return bounds;
      }
    }
    return undefined;
  }

  for (const graph of model.graphs) {
    const bounds = nodeBounds(graph);
    if (bounds) return bounds;
    if (graph.participant?.id === id) return graph.participant.bounds;
  }
  const blackBox = model.blackBoxParticipants.find((p) => p.id === id);
  if (blackBox?.bounds) return blackBox.bounds;
  return undefined;
}

function collectGraphRoutingGeometry(
  graph: ProcessGraph,
  bounds: Bounds[],
  occupied: OccupiedSegment[],
  occupiedKeys: Set<string>,
): void {
  for (const node of graph.nodes) {
    if (node.bounds) bounds.push(node.bounds);
    if (node.subGraph) collectGraphRoutingGeometry(node.subGraph, bounds, occupied, occupiedKeys);
  }
  for (const event of graph.boundaryEvents) { if (event.bounds) bounds.push(event.bounds); }
  for (const annotation of graph.annotations) { if (annotation.bounds) bounds.push(annotation.bounds); }
  for (const dataElement of graph.dataElements) { if (dataElement.bounds) bounds.push(dataElement.bounds); }
  for (const edge of [...graph.edges, ...graph.associations, ...graph.dataAssociations]) {
    if (edge.points) addOccupiedSegments(edge.id, edge.points, occupied, occupiedKeys);
  }
}

function routeMessageEdges(
  model: LayoutModel, spacing: Spacing, savedRoute?: (id: string) => Point[] | undefined,
): void {
  const boundsById = new Map<string, Bounds>();
  for (const edge of model.messageEdges) {
    const source = endpointBounds(model, edge.sourceId);
    const target = endpointBounds(model, edge.targetId);
    if (!source || !target) {
      model.diagnostics.push({
        severity: 'warning',
        code: 'UNROUTABLE_MESSAGE_FLOW',
        message: `Message flow ${edge.id} could not be routed because an endpoint has no shape.`,
        elementId: edge.id,
      });
      continue;
    }
    boundsById.set(edge.sourceId, source);
    boundsById.set(edge.targetId, target);
  }

  const participantIds = new Set([
    ...model.graphs.flatMap((graph) => graph.participant ? [graph.participant.id] : []),
    ...model.blackBoxParticipants.map((participant) => participant.id),
  ]);
  const ports = assignEdgePorts(model.messageEdges, boundsById, (edge) => {
    const source = boundsById.get(edge.sourceId)!;
    const target = boundsById.get(edge.targetId)!;
    return centerY(target) >= centerY(source) ? ['bottom', 'top'] : ['top', 'bottom'];
  }, participantIds);
  const rawObstacles: Bounds[] = [];
  const occupied: OccupiedSegment[] = [];
  const occupiedKeys = new Set<string>();
  for (const graph of model.graphs) collectGraphRoutingGeometry(graph, rawObstacles, occupied, occupiedKeys);
  const obstacles = rawObstacles.map((bounds) => expanded(bounds, spacing.routingClearance));
  const saved = new Set<string>();
  for (const edge of model.messageEdges) {
    const points = savedRoute?.(edge.id);
    if (points) {
      edge.points = points;
      saved.add(edge.id);
      addOccupiedSegments(edge.id, points, occupied, occupiedKeys);
      continue;
    }
    const edgePorts = ports.get(edge.id);
    if (!edgePorts) continue;
    const startStub = outsideStub(edgePorts.source, edgePorts.sourceSide, spacing.routingClearance);
    const endStub = outsideStub(edgePorts.target, edgePorts.targetSide, spacing.routingClearance);
    if (participantIds.has(edge.sourceId)) addOccupiedSegments(edge.id, [edgePorts.source, startStub], occupied, occupiedKeys);
    if (participantIds.has(edge.targetId)) addOccupiedSegments(edge.id, [endStub, edgePorts.target], occupied, occupiedKeys);
  }
  const orderedEdges = [...model.messageEdges].sort((left, right) => {
    const leftSource = boundsById.get(left.sourceId);
    const leftTarget = boundsById.get(left.targetId);
    const rightSource = boundsById.get(right.sourceId);
    const rightTarget = boundsById.get(right.targetId);
    if (!leftSource || !leftTarget) return 1;
    if (!rightSource || !rightTarget) return -1;
    const leftDistance = Math.abs(centerX(leftTarget) - centerX(leftSource)) + Math.abs(centerY(leftTarget) - centerY(leftSource));
    const rightDistance = Math.abs(centerX(rightTarget) - centerX(rightSource)) + Math.abs(centerY(rightTarget) - centerY(rightSource));
    return leftDistance - rightDistance || compareIds(left.id, right.id);
  });

  for (const edge of orderedEdges) {
    if (saved.has(edge.id)) continue;
    const edgePorts = ports.get(edge.id);
    if (!edgePorts) continue;
    edge.points = routeOrthogonal({
      edgeId: edge.id,
      startPort: edgePorts.source,
      endPort: edgePorts.target,
      startStub: outsideStub(edgePorts.source, edgePorts.sourceSide, spacing.routingClearance),
      endStub: outsideStub(edgePorts.target, edgePorts.targetSide, spacing.routingClearance),
      obstacles,
      occupiedSegments: occupied,
      options: {
        trackSeparation: spacing.edgeSeparation,
        outerMargin: Math.max(spacing.poolGap / 2, spacing.routingClearance * 2),
        bendCost: spacing.edgeSeparation * 3,
        // Prefer a local crossing over sending a message flow around a whole pool.
        crossingCost: spacing.rankGap * 6,
        overlapCost: 100_000,
        overlapLengthCost: 200,
      },
    });
    addOccupiedSegments(edge.id, edge.points, occupied, occupiedKeys);
  }
}

function transposeBounds(bounds: Bounds): Bounds {
  return { x: bounds.y, y: bounds.x, width: bounds.height, height: bounds.width };
}

function placeDataElements(
  graph: ProcessGraph,
  spacing: Spacing,
  preserve: (id: string) => boolean = () => false,
): void {
  const boundsById = new Map<string, Bounds>();
  const obstacles: Bounds[] = [];
  for (const node of graph.nodes) {
    if (node.bounds) {
      boundsById.set(node.id, node.bounds);
      obstacles.push(node.bounds);
    }
  }
  for (const be of graph.boundaryEvents) { if (be.bounds) obstacles.push(be.bounds); }
  for (const ann of graph.annotations) { if (ann.bounds) obstacles.push(ann.bounds); }
  for (const de of graph.dataElements) {
    if (preserve(de.id) && de.bounds) obstacles.push(de.bounds);
  }

  let unconnectedX = graph.participant?.bounds ? graph.participant.bounds.x + POOL_HEADER + spacing.paddingX : 50;
  const unconnectedY = graph.participant?.bounds ? graph.participant.bounds.y + spacing.paddingY : 50;
  for (const de of graph.dataElements) {
    if (preserve(de.id)) continue;
    const hostId = de.connectedNodeIds[0];
    const hostBounds = hostId ? boundsById.get(hostId) : undefined;
    const preferred: Bounds = {
      x: hostBounds ? hostBounds.x + hostBounds.width / 2 - de.width / 2 : unconnectedX,
      y: hostBounds ? Math.max(0, hostBounds.y - de.height - spacing.nodeGap) : unconnectedY,
      width: de.width,
      height: de.height,
    };
    const placed = freeBounds(preferred, obstacles, spacing.nodeGap) ?? preferred;
    de.bounds = placed;
    obstacles.push(placed);
    if (!hostBounds) unconnectedX = placed.x + placed.width + spacing.nodeGap;
  }
}

function nearestBorderAnchor(from: Bounds, to: Bounds): Point {
  const dx = centerX(to) - centerX(from);
  const dy = centerY(to) - centerY(from);
  if (Math.abs(dx) * from.height >= Math.abs(dy) * from.width) {
    return { x: dx >= 0 ? from.x + from.width : from.x, y: centerY(from) };
  }
  return { x: centerX(from), y: dy >= 0 ? from.y + from.height : from.y };
}

function routeDataAssociations(graph: ProcessGraph): void {
  const boundsById = new Map<string, Bounds>();
  for (const node of graph.nodes) { if (node.bounds) boundsById.set(node.id, node.bounds); }
  for (const de of graph.dataElements) { if (de.bounds) boundsById.set(de.id, de.bounds); }

  for (const da of graph.dataAssociations) {
    const nodeBounds = boundsById.get(da.nodeId);
    const dataBounds = boundsById.get(da.dataElementId);
    if (!nodeBounds || !dataBounds) continue;
    const nodePort = nearestBorderAnchor(nodeBounds, dataBounds);
    const dataPort = nearestBorderAnchor(dataBounds, nodeBounds);
    da.points = da.direction === 'input' ? [dataPort, nodePort] : [nodePort, dataPort];
  }
}

function placeAnnotations(
  graph: ProcessGraph,
  spacing: Spacing,
  preserve: (id: string) => boolean = () => false,
  allowNegative = false,
): void {
  const boundsById = new Map<string, Bounds>();
  const obstacles: Bounds[] = [];
  for (const node of graph.nodes) {
    if (node.bounds) {
      boundsById.set(node.id, node.bounds);
      obstacles.push(node.bounds);
    }
  }
  for (const be of graph.boundaryEvents) {
    if (be.bounds) {
      boundsById.set(be.id, be.bounds);
      obstacles.push(be.bounds);
    }
  }
  for (const de of graph.dataElements) {
    if (de.bounds) {
      boundsById.set(de.id, de.bounds);
      obstacles.push(de.bounds);
    }
  }

  const laneById = new Map(graph.lanes.map((lane) => [lane.id, lane]));
  const leaves = graph.lanes.filter((lane) => !lane.childIds.length);
  const laneBoundsByNodeId = new Map<string, Bounds>();
  if (leaves.length) {
    for (const node of graph.nodes) {
      const leafBounds = effectiveLeaf(node, leaves, laneById).bounds;
      if (leafBounds) laneBoundsByNodeId.set(node.id, leafBounds);
    }
  }

  const rightEdge = graph.nodes.reduce((max, n) => n.bounds ? Math.max(max, n.bounds.x + n.bounds.width) : max, 50);
  let annotationY = graph.participant?.bounds?.y ?? (graph.nodes[0]?.bounds?.y ?? 50);
  const placedAnnotations: Bounds[] = [];
  for (const ann of graph.annotations) {
    if (preserve(ann.id) && ann.bounds) {
      placedAnnotations.push(ann.bounds);
      obstacles.push(ann.bounds);
    }
  }

  for (const ann of graph.annotations) {
    if (preserve(ann.id)) {
      if (ann.bounds) annotationY = Math.max(annotationY, ann.bounds.y + ann.bounds.height + spacing.nodeGap);
      continue;
    }
    const connectedBounds = ann.connectedNodeId ? boundsById.get(ann.connectedNodeId) : undefined;
    if (connectedBounds) {
      const hostLane = ann.connectedNodeId ? laneBoundsByNodeId.get(ann.connectedNodeId) : undefined;
      const gap = spacing.nodeGap;
      const candidates: Bounds[] = [
        { x: centerX(connectedBounds) - ann.width / 2, y: connectedBounds.y - ann.height - gap, width: ann.width, height: ann.height },
        { x: centerX(connectedBounds) - ann.width / 2, y: connectedBounds.y + connectedBounds.height + gap, width: ann.width, height: ann.height },
        { x: connectedBounds.x + connectedBounds.width + gap, y: centerY(connectedBounds) - ann.height / 2, width: ann.width, height: ann.height },
        { x: connectedBounds.x - ann.width - gap, y: centerY(connectedBounds) - ann.height / 2, width: ann.width, height: ann.height },
      ];
      const clear = (candidate: Bounds): boolean => !obstacles.some((other) => overlaps(other, candidate));
      const inView = (candidate: Bounds): boolean => allowNegative || (candidate.x >= 0 && candidate.y >= 0);
      const chosen = (hostLane ? candidates.find((c) => contains(hostLane, c) && clear(c)) : undefined)
        ?? candidates.find((c) => inView(c) && clear(c))
        ?? (hostLane ? freeBounds(candidates[0], obstacles, gap, hostLane) : undefined)
        ?? freeBounds({ ...candidates[0], x: allowNegative ? candidates[0].x : Math.max(0, candidates[0].x), y: allowNegative ? candidates[0].y : Math.max(0, candidates[0].y) }, obstacles, gap)
        ?? candidates[0];
      ann.bounds = chosen;
      placedAnnotations.push(chosen);
      obstacles.push(chosen);
      continue;
    }

    let y = annotationY;
    let candidate: Bounds = { x: rightEdge + spacing.rankGap, y, width: ann.width, height: ann.height };
    let blocker: Bounds | undefined;
    while ((blocker = placedAnnotations.find((other) => overlaps(other, candidate)))) {
      y = blocker.y + blocker.height + spacing.nodeGap;
      candidate = { ...candidate, y };
    }
    ann.bounds = candidate;
    placedAnnotations.push(candidate);
    obstacles.push(candidate);
    annotationY = Math.max(annotationY, candidate.y + candidate.height + spacing.nodeGap);
  }
}

function routeAssociations(graph: ProcessGraph): void {
  const boundsById = new Map<string, Bounds>();
  for (const node of graph.nodes) { if (node.bounds) boundsById.set(node.id, node.bounds); }
  for (const be of graph.boundaryEvents) { if (be.bounds) boundsById.set(be.id, be.bounds); }
  for (const ann of graph.annotations) { if (ann.bounds) boundsById.set(ann.id, ann.bounds); }
  for (const de of graph.dataElements) { if (de.bounds) boundsById.set(de.id, de.bounds); }

  for (const assoc of graph.associations) {
    const source = boundsById.get(assoc.sourceId);
    const target = boundsById.get(assoc.targetId);
    if (!source || !target) continue;
    assoc.points = [
      nearestBorderAnchor(source, target),
      nearestBorderAnchor(target, source),
    ];
  }
}

function boundarySlots(host: Bounds, event: LayoutBoundaryEvent, count: number): Bounds[] {
  const { width, height } = event;
  const pitchX = width + BOUNDARY_EVENT_GAP;
  const pitchY = height + BOUNDARY_EVENT_GAP;
  const across = Math.min(count, Math.max(1, Math.floor((host.width + BOUNDARY_EVENT_GAP) / pitchX)));
  const down = Math.min(count, Math.max(1, Math.floor((host.height + BOUNDARY_EVENT_GAP) / pitchY)));
  const xs = Array.from({ length: across }, (_, index) => centerX(host) + (index - (across - 1) / 2) * pitchX);
  const ys = Array.from({ length: down }, (_, index) => centerY(host) + (index - (down - 1) / 2) * pitchY);
  return [
    ...xs.map((x) => ({ x, y: host.y + host.height })),
    ...xs.map((x) => ({ x, y: host.y })),
    ...ys.map((y) => ({ x: host.x, y })),
    ...ys.map((y) => ({ x: host.x + host.width, y })),
  ].map(({ x, y }) => ({ x: x - width / 2, y: y - height / 2, width, height }));
}

function placeBoundaryEvents(graph: ProcessGraph, preserve: (id: string) => boolean = () => false): void {
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const [hostId, attached] of boundaryEventsByHost(graph)) {
    const host = nodeById.get(hostId)?.bounds;
    if (!host) continue;
    const occupied = attached.flatMap((event) => preserve(event.id) && event.bounds ? [event.bounds] : []);
    const slots = boundarySlots(host, attached[0], attached.length);
    for (const [index, event] of attached.entries()) {
      if (preserve(event.id)) continue;
      const slotIndex = slots.findIndex((slot) => occupied.every((bounds) => !overlaps(slot, bounds)));
      event.bounds = slotIndex >= 0 ? slots.splice(slotIndex, 1)[0] : {
        x: host.x + host.width * (index + 1) / (attached.length + 1) - event.width / 2,
        y: host.y + host.height - event.height / 2,
        width: event.width,
        height: event.height,
      };
      occupied.push(event.bounds);
    }
  }
}

function shiftGraph(graph: ProcessGraph, ox: number, oy: number, preserve?: (id: string) => boolean): void {
  for (const shape of [
    ...graph.nodes, ...graph.boundaryEvents, ...graph.lanes, ...graph.annotations, ...graph.dataElements, ...graph.groups,
  ]) {
    if (shape.bounds && !preserve?.(shape.id)) {
      shape.bounds.x += ox;
      shape.bounds.y += oy;
    }
  }
  for (const edge of [...graph.edges, ...graph.associations, ...graph.dataAssociations]) {
    if (edge.points) edge.points = edge.points.map((p) => ({ x: p.x + ox, y: p.y + oy }));
  }
}

function shiftGraphDeep(graph: ProcessGraph, ox: number, oy: number, preserve?: (id: string) => boolean): void {
  shiftGraph(graph, ox, oy, preserve);
  for (const node of graph.nodes) {
    if (node.subGraph && !preserve?.(node.id)) shiftGraphDeep(node.subGraph, ox, oy, preserve);
  }
}

function applySubgraphOffsets(graph: ProcessGraph): void {
  for (const node of graph.nodes) {
    if (!node.subGraph || !node.bounds) continue;
    const ox = node.bounds.x + SUBPROCESS_PADDING;
    const oy = node.bounds.y + SUBPROCESS_PADDING;
    shiftGraph(node.subGraph, ox, oy);
    applySubgraphOffsets(node.subGraph);
  }
}

const GROUP_PADDING = 20;

function placeGroups(graph: ProcessGraph, preserve: (id: string) => boolean = () => false): void {
  const boundsById = new Map<string, Bounds>();
  for (const node of graph.nodes) { if (node.bounds) boundsById.set(node.id, node.bounds); }

  let emptyGroupIndex = 0;
  for (const group of graph.groups) {
    if (preserve(group.id)) continue;
    const memberBounds = (group.memberNodeIds.length
      ? group.memberNodeIds.map((id) => boundsById.get(id)).filter((b): b is Bounds => !!b)
      : [...boundsById.values()]);
    if (!memberBounds.length) {
      const originX = graph.participant?.bounds?.x ?? 50;
      const originY = (graph.participant?.bounds?.y ?? 50) + emptyGroupIndex * 100;
      group.bounds = { x: originX, y: originY, width: 120, height: 80 };
      emptyGroupIndex += 1;
      continue;
    }
    const extent = memberBounds.reduce((result, bounds) => ({
      left: Math.min(result.left, bounds.x),
      top: Math.min(result.top, bounds.y),
      right: Math.max(result.right, bounds.x + bounds.width),
      bottom: Math.max(result.bottom, bounds.y + bounds.height),
    }), {
      left: Number.POSITIVE_INFINITY,
      top: Number.POSITIVE_INFINITY,
      right: Number.NEGATIVE_INFINITY,
      bottom: Number.NEGATIVE_INFINITY,
    });
    const left = extent.left - GROUP_PADDING;
    const top = extent.top - GROUP_PADDING;
    const right = extent.right + GROUP_PADDING;
    const bottom = extent.bottom + GROUP_PADDING;
    group.bounds = { x: left, y: top, width: right - left, height: bottom - top };
  }
}

function transposePoint(p: Point): Point {
  return { x: p.y, y: p.x };
}

function transposeGraph(graph: ProcessGraph): void {
  for (const node of graph.nodes) {
    if (node.bounds) node.bounds = transposeBounds(node.bounds);
    if (node.subGraph) transposeGraph(node.subGraph);
  }
  for (const be of graph.boundaryEvents) { if (be.bounds) be.bounds = transposeBounds(be.bounds); }
  for (const lane of graph.lanes) { if (lane.bounds) lane.bounds = transposeBounds(lane.bounds); }
  if (graph.participant?.bounds) graph.participant.bounds = transposeBounds(graph.participant.bounds);
  for (const ann of graph.annotations) { if (ann.bounds) ann.bounds = transposeBounds(ann.bounds); }
  for (const de of graph.dataElements) { if (de.bounds) de.bounds = transposeBounds(de.bounds); }
  for (const group of graph.groups) { if (group.bounds) group.bounds = transposeBounds(group.bounds); }
  for (const edge of graph.edges) {
    if (edge.points) edge.points = edge.points.map(transposePoint);
  }
  for (const assoc of graph.associations) {
    if (assoc.points) assoc.points = assoc.points.map(transposePoint);
  }
  for (const da of graph.dataAssociations) {
    if (da.points) da.points = da.points.map(transposePoint);
  }
  [graph.width, graph.height] = [graph.height, graph.width];
}

function applyTopToBottom(model: LayoutModel): void {
  for (const graph of model.graphs) transposeGraph(graph);
  for (const participant of model.blackBoxParticipants) {
    if (participant.bounds) participant.bounds = transposeBounds(participant.bounds);
  }
}

function placeBoundaryEventsDeep(graph: ProcessGraph): void {
  for (const node of graph.nodes) {
    if (node.subGraph) { placeBoundaryEvents(node.subGraph); placeBoundaryEventsDeep(node.subGraph); }
  }
}

function routeDeep(graph: ProcessGraph, spacing: Spacing, vertical: boolean, isSubgraph = false): void {
  const preservePlaced = (id: string): boolean => isSubgraph && (
    graph.annotations.some((a) => a.id === id && !!a.bounds)
    || graph.dataElements.some((d) => d.id === id && !!d.bounds)
  );
  placeAnnotations(graph, spacing, preservePlaced);
  placeDataElements(graph, spacing, preservePlaced);
  routeSequenceEdges(graph, spacing, vertical);
  routeAssociations(graph);
  routeDataAssociations(graph);
  placeGroups(graph);
  for (const node of graph.nodes) {
    if (node.subGraph) routeDeep(node.subGraph, spacing, vertical, true);
  }
}

function horizontalAlternatives(bounds: Bounds, obstacles: Bounds[], gap: number): Bounds[] {
  const row = obstacles.filter((other) => bounds.y < other.y + other.height && other.y < bounds.y + bounds.height)
    .sort((left, right) => left.x - right.x);

  let after = bounds.x;
  for (const other of row) {
    if (after + bounds.width <= other.x) break;
    if (after < other.x + other.width) after = other.x + other.width + gap;
  }
  let before = bounds.x;
  for (const other of row.reverse()) {
    if (before + bounds.width > other.x && before < other.x + other.width) before = other.x - bounds.width - gap;
  }
  return [{ ...bounds, x: after }, { ...bounds, x: before }];
}

function freeBounds(bounds: Bounds, obstacles: Bounds[], gap: number, area?: Bounds): Bounds | undefined {
  const fitted = fitBounds(bounds, area);
  if (!fitted || !obstacles.some((other) => overlaps(fitted, other))) return fitted;

  for (const separation of [gap, 0]) {
    const rows = new Set([fitted.y]);
    if (area) {
      rows.add(area.y);
      rows.add(area.y + area.height - fitted.height);
      for (const other of obstacles) {
        rows.add(other.y - fitted.height - separation);
        rows.add(other.y + other.height + separation);
      }
    }
    let best: Bounds | undefined;
    let distance = Number.POSITIVE_INFINITY;
    for (const y of rows) {
      if (area && (y < area.y || y + fitted.height > area.y + area.height)) continue;
      for (const candidate of horizontalAlternatives({ ...fitted, y }, obstacles, separation)) {
        const cost = Math.abs(candidate.x - bounds.x) + Math.abs(candidate.y - bounds.y);
        if (cost < distance && (!area || contains(area, candidate))) {
          best = candidate;
          distance = cost;
        }
      }
    }
    if (best) return best;
  }
  return undefined;
}

export function layoutModel(model: LayoutModel, options: LayoutOptions, deferRouting = false): void {
  const spacing = SPACING[options.spacing ?? 'normal'];
  const vertical = options.direction === 'top-to-bottom';

  type GraphItem = { kind: 'graph'; graph: ProcessGraph; order: number };
  type BlackBoxItem = { kind: 'blackbox'; participant: LayoutParticipant; order: number };
  const items: Array<GraphItem | BlackBoxItem> = [
    ...model.graphs.map((graph) => ({ kind: 'graph' as const, graph, order: graph.participantOrder })),
    ...model.blackBoxParticipants.map((participant) => ({
      kind: 'blackbox' as const,
      participant,
      order: participant.participantOrder,
    })),
  ];
  items.sort((a, b) => {
    const diff = a.order - b.order;
    if (diff !== 0) return diff;
    const aId = a.kind === 'graph' ? (a.graph.participant?.id ?? '') : a.participant.id;
    const bId = b.kind === 'graph' ? (b.graph.participant?.id ?? '') : b.participant.id;
    return compareIds(aId, bId);
  });

  if (!model.collaboration) {
    for (const graph of model.graphs) layoutGraph(graph, 50, 50, spacing);
  } else {
    // First pass: compute widths of process graphs.
    let maxWidth = 0;
    for (const item of items) {
      if (item.kind === 'graph') {
        layoutGraph(item.graph, 50, 0, spacing);
        if (item.graph.width > maxWidth) maxWidth = item.graph.width;
      }
    }
    const blackBoxWidth = Math.max(maxWidth, 300);

    // Second pass: stack collaboration participants at their declared order without re-running layoutGraph.
    let y = 50;
    for (const item of items) {
      if (item.kind === 'graph') {
        shiftGraph(item.graph, 0, y);
        if (item.graph.participant?.bounds) item.graph.participant.bounds.y += y;
        y += item.graph.height + spacing.poolGap;
      } else {
        item.participant.bounds = { x: 50, y, width: blackBoxWidth, height: BLACK_BOX_PARTICIPANT_HEIGHT };
        y += BLACK_BOX_PARTICIPANT_HEIGHT + spacing.poolGap;
      }
    }
  }

  for (const graph of model.graphs) applySubgraphOffsets(graph);
  if (!deferRouting) {
    for (const graph of model.graphs) {
      placeBoundaryEvents(graph);
      placeBoundaryEventsDeep(graph);
      routeDeep(graph, spacing, vertical);
    }
  }
  if (vertical) applyTopToBottom(model);
  if (!deferRouting) routeMessageEdges(model, spacing);
}

type ExistingDi = ReadonlyMap<string, ExistingDiElement>;

interface PartialLayout {
  savedBounds: (id: string) => Bounds | undefined;
  savedRoute: (id: string) => Point[] | undefined;
  requiredBounds: ReadonlyMap<string, Bounds>;
  spacing: Spacing;
  vertical: boolean;
  diagnostics: Diagnostic[];
}

function warnRouteConflict(layout: PartialLayout, id: string): void {
  layout.diagnostics.push({ severity: 'warning', code: 'DI_LAYOUT_CONFLICT', elementId: id,
    message: `Route ${id} crosses a container boundary or overlaps a shape under the saved layout constraints.` });
}

function fixedBounds(shapes: Array<{ id: string }>, savedBounds: PartialLayout['savedBounds']): Map<string, Bounds> {
  const fixed = new Map<string, Bounds>();
  for (const { id } of shapes) {
    const bounds = savedBounds(id);
    if (bounds) fixed.set(id, bounds);
  }
  return fixed;
}

function placePartialBounds(
  id: string, preferred: Bounds, placed: Map<string, Bounds>, layout: PartialLayout, area?: Bounds,
  required = layout.requiredBounds.get(id),
): Bounds {
  const saved = placed.get(id);
  const obstacles = [...placed].filter(([otherId]) => otherId !== id).map(([, bounds]) => bounds);
  let constrainedArea = area;
  if (required && !saved) {
    const width = Math.max(preferred.width, required.width);
    const height = Math.max(preferred.height, required.height);
    preferred = { ...preferred, width, height };
    // Restrict the origin to positions that enclose the fixed descendants.
    constrainedArea = intersection(area, {
      x: required.x + required.width - width, y: required.y + required.height - height,
      width: 2 * width - required.width, height: 2 * height - required.height,
    });
  }
  const next = saved ?? freeBounds(preferred, obstacles, layout.spacing.nodeGap, constrainedArea);
  const savedConflict = saved && ((area && !contains(area, saved)) || obstacles.some((other) => overlaps(saved, other)));
  if (!next || savedConflict) {
    layout.diagnostics.push({
      severity: 'warning', code: 'DI_LAYOUT_CONFLICT', elementId: id,
      message: saved
        ? `Saved bounds for ${id} overlap another shape or extend outside their container.`
        : `No placement for ${id} can satisfy its container, required contents, and nearby shapes.`,
    });
  }
  const bounds = next ?? fitBounds(preferred, constrainedArea) ?? fitBounds(preferred, area) ?? preferred;
  placed.set(id, bounds);
  return bounds;
}

function collectRequiredBounds(
  graph: ProcessGraph, savedBounds: PartialLayout['savedBounds'], required: Map<string, Bounds>,
): Bounds | undefined {
  let contents: Bounds | undefined;
  const laneById = new Map(graph.lanes.map((lane) => [lane.id, lane]));
  const leaves = graph.lanes.filter((lane) => !lane.childIds.length);
  const laneContents = new Map<string, Bounds>();
  for (const node of graph.nodes) {
    if (node.subGraph) {
      const children = collectRequiredBounds(node.subGraph, savedBounds, required);
      if (children) required.set(node.id, children);
    }
    const bounds = savedBounds(node.id) ?? required.get(node.id);
    if (!bounds) continue;
    if (leaves.length) {
      const laneId = effectiveLeaf(node, leaves, laneById).id;
      laneContents.set(laneId, unionBounds(laneContents.get(laneId), bounds));
    } else contents = unionBounds(contents, bounds);
  }
  for (const lane of [...graph.lanes].reverse()) {
    const children = laneContents.get(lane.id);
    if (children) required.set(lane.id, children);
    const bounds = savedBounds(lane.id) ?? children;
    if (!bounds) continue;
    if (lane.parentId) laneContents.set(lane.parentId, unionBounds(laneContents.get(lane.parentId), bounds));
    else contents = unionBounds(contents, bounds);
  }
  if (contents && graph.participant) required.set(graph.participant.id, contents);
  return contents;
}

function placePartialPools(model: LayoutModel, layout: PartialLayout): void {
  const graphs = new Map(model.graphs.flatMap((graph) => graph.participant ? [[graph.participant.id, graph] as const] : []));
  const pools = [...model.graphs.flatMap((graph) => graph.participant ? [graph.participant] : []), ...model.blackBoxParticipants]
    .sort((left, right) => left.participantOrder - right.participantOrder);
  // Fit along the stacking axis, keeping already saved pools as obstacles.
  const placed = new Map([...fixedBounds(pools, layout.savedBounds)].map(([id, bounds]) => [id, transposeBounds(bounds)]));
  for (const pool of pools) {
    const previous = pool.bounds!;
    const required = layout.requiredBounds.get(pool.id);
    pool.bounds = transposeBounds(placePartialBounds(pool.id, transposeBounds(previous), placed, layout, undefined,
      required && transposeBounds(required)));
    const graph = graphs.get(pool.id);
    if (graph) shiftGraphDeep(graph, pool.bounds.x - previous.x, pool.bounds.y - previous.y);
  }
}

function placePartialLanes(graph: ProcessGraph, layout: PartialLayout, container?: Bounds): Map<string, Point> {
  const shifts = new Map<string, Point>();
  const areas = new Map<string, Bounds>();
  const byParent = new Map<string | undefined, LayoutLane[]>();
  const placedByParent = new Map<string | undefined, Map<string, Bounds>>();
  const scaledLanes = new Map<string, Bounds>();
  for (const lane of graph.lanes) {
    const siblings = byParent.get(lane.parentId) ?? [];
    siblings.push(lane);
    byParent.set(lane.parentId, siblings);
  }
  for (const lane of graph.lanes) {
    const previous = lane.bounds!;
    const parentShift = lane.parentId ? shifts.get(lane.parentId) : undefined;
    const area = lane.parentId ? areas.get(lane.parentId) : container;
    let placed = placedByParent.get(lane.parentId);
    if (!placed) {
      const siblings = byParent.get(lane.parentId)!;
      const fixed = fixedBounds(siblings, layout.savedBounds);
      placed = fixed;
      placedByParent.set(lane.parentId, fixed);
      const generated = siblings.filter(({ id }) => !fixed.has(id));
      const total = generated.reduce((height, member) => height + member.bounds!.height, 0);
      const fixedHeight = [...fixed.values()].reduce((height, saved) => {
        const shared = intersection(saved, area)!;
        return height + (shared.width > 0 ? Math.max(0, shared.height) : 0);
      }, 0);
      const available = (area?.height ?? total + fixedHeight) - fixedHeight;
      if (area && available > 0 && available < total) {
        let y = area.y;
        for (const member of generated) {
          const height = member.bounds!.height * available / total;
          scaledLanes.set(member.id, { ...member.bounds!, x: member.bounds!.x + (parentShift?.x ?? 0), y, height });
          y += height;
        }
      }
    }
    const preferred = scaledLanes.get(lane.id)
      ?? { ...previous, x: previous.x + (parentShift?.x ?? 0), y: previous.y + (parentShift?.y ?? 0) };
    if (area && area.width > 0) preferred.width = Math.min(preferred.width, area.width);
    lane.bounds = placePartialBounds(lane.id, preferred, placed, layout, area);
    shifts.set(lane.id, { x: lane.bounds.x - previous.x, y: lane.bounds.y - previous.y });
    areas.set(lane.id, intersection(area, lane.bounds)!);
  }
  return shifts;
}

function fitGeneratedInContainer(
  entries: Array<{ node: LayoutNode; preferred: Bounds }>,
  area: Bounds,
  header: number,
  spacing: Spacing,
): void {
  if (!entries.length || area.width <= 0 || area.height <= 0) return;
  const maxWidth = entries.reduce((max, item) => Math.max(max, item.preferred.width), 0);
  const innerLeft = area.width > header + maxWidth ? area.x + header : area.x;
  const innerRight = area.x + area.width;
  const availW = innerRight - innerLeft;

  const minX = entries.reduce((min, item) => Math.min(min, item.preferred.x), Number.POSITIVE_INFINITY);
  const maxX = entries.reduce((max, item) => Math.max(max, item.preferred.x + item.preferred.width), Number.NEGATIVE_INFINITY);
  const spanX = maxX - minX;
  if (minX < innerLeft || maxX > innerRight) {
    if (spanX <= availW) {
      const pad = Math.min(spacing.paddingX / 2, Math.max(0, (availW - spanX) / 2));
      let dx = 0;
      if (maxX > innerRight - pad) dx = (innerRight - pad) - maxX;
      if (minX + dx < innerLeft + pad) dx = (innerLeft + pad) - minX;
      for (const item of entries) item.preferred.x += dx;
    } else {
      const byRank = new Map<number, Array<{ node: LayoutNode; preferred: Bounds }>>();
      for (const item of entries) {
        const group = byRank.get(item.node.rank) ?? [];
        group.push(item);
        byRank.set(item.node.rank, group);
      }
      const ranks = [...byRank.keys()].sort((a, b) => a - b);
      const colWidths = ranks.map((rank) => byRank.get(rank)!.reduce((max, item) => Math.max(max, item.preferred.width), 0));
      const totalWidth = colWidths.reduce((sum, width) => sum + width, 0);
      if (ranks.length === 1) {
        for (const item of byRank.get(ranks[0])!) {
          item.preferred.x = innerLeft + Math.max(0, (availW - item.preferred.width) / 2);
        }
      } else if (totalWidth <= availW) {
        const gap = (availW - totalWidth) / (ranks.length - 1);
        let cursor = innerLeft;
        for (let index = 0; index < ranks.length; index += 1) {
          const width = colWidths[index];
          for (const item of byRank.get(ranks[index])!) {
            item.preferred.x = cursor + (width - item.preferred.width) / 2;
          }
          cursor += width + gap;
        }
      } else {
        const usableSpan = Math.max(0, availW - colWidths[colWidths.length - 1]);
        for (let index = 0; index < ranks.length; index += 1) {
          const x = innerLeft + usableSpan * index / (ranks.length - 1);
          for (const item of byRank.get(ranks[index])!) item.preferred.x = x;
        }
      }
    }
  }

  const minY = entries.reduce((min, item) => Math.min(min, item.preferred.y), Number.POSITIVE_INFINITY);
  const maxY = entries.reduce((max, item) => Math.max(max, item.preferred.y + item.preferred.height), Number.NEGATIVE_INFINITY);
  const spanY = maxY - minY;
  if (minY < area.y || maxY > area.y + area.height) {
    if (spanY <= area.height) {
      const pad = Math.min(spacing.paddingY / 2, Math.max(0, (area.height - spanY) / 2));
      let dy = 0;
      if (maxY > area.y + area.height - pad) dy = (area.y + area.height - pad) - maxY;
      if (minY + dy < area.y + pad) dy = (area.y + pad) - minY;
      for (const item of entries) item.preferred.y += dy;
    } else {
      const sorted = [...entries].sort((a, b) => a.preferred.y - b.preferred.y || a.node.order - b.node.order);
      const scale = (area.height - sorted[sorted.length - 1].preferred.height) / Math.max(1, sorted[sorted.length - 1].preferred.y - sorted[0].preferred.y);
      const baseY = sorted[0].preferred.y;
      for (const item of sorted) {
        item.preferred.y = area.y + Math.max(0, (item.preferred.y - baseY) * Math.max(0, scale));
      }
    }
  }
}

function refreshPartialGraph(graph: ProcessGraph, layout: PartialLayout, container = graph.participant?.bounds): void {
  const { savedBounds, spacing, vertical } = layout;
  const preserve = (id: string): boolean => !!savedBounds(id);
  const laneShifts = placePartialLanes(graph, layout, container);
  const laneById = new Map(graph.lanes.map((lane) => [lane.id, lane]));
  const leaves = graph.lanes.filter((lane) => !lane.childIds.length);
  const artifacts = [...graph.annotations, ...graph.dataElements];
  const placed = fixedBounds([...graph.nodes, ...artifacts], savedBounds);

  const plans = graph.nodes.map((node) => {
    const previous = node.bounds!;
    const lane = leaves.length ? effectiveLeaf(node, leaves, laneById) : undefined;
    const shift = lane && laneShifts.get(lane.id);
    const preferred = { ...previous, x: previous.x + (shift?.x ?? 0), y: previous.y + (shift?.y ?? 0) };
    let area = container;
    for (let ancestor = lane; ancestor; ancestor = ancestor.parentId ? laneById.get(ancestor.parentId) : undefined) {
      area = intersection(area, ancestor.bounds);
    }
    return { node, previous, lane, preferred, area };
  });

  // Fit generated nodes together per container so clamping preserves topological rank order.
  const generatedByContainer = new Map<string, { area: Bounds; header: number; items: Array<{ node: LayoutNode; preferred: Bounds }> }>();
  for (const plan of plans) {
    if (placed.has(plan.node.id) || !plan.area) continue;
    const key = plan.lane?.id ?? '';
    const bucket = generatedByContainer.get(key) ?? {
      area: plan.area,
      header: plan.lane ? LANE_HEADER : (graph.participant && plan.area === container ? POOL_HEADER : 0),
      items: [],
    };
    bucket.items.push(plan);
    generatedByContainer.set(key, bucket);
  }
  for (const bucket of generatedByContainer.values()) {
    fitGeneratedInContainer(bucket.items, bucket.area, bucket.header, spacing);
  }

  plans.sort((a, b) =>
    Number(!placed.has(a.node.id)) - Number(!placed.has(b.node.id))
    || a.node.rank - b.node.rank
    || a.node.order - b.node.order
    || compareIds(a.node.id, b.node.id));
  for (const { node, previous, preferred, area } of plans) {
    node.bounds = placePartialBounds(node.id, preferred, placed, layout, area);
    if (node.subGraph) {
      shiftGraphDeep(node.subGraph, node.bounds.x - previous.x, node.bounds.y - previous.y);
      refreshPartialGraph(node.subGraph, layout, intersection(area, node.bounds));
    }
  }

  for (const shape of [...graph.boundaryEvents, ...artifacts, ...graph.groups]) {
    shape.bounds = savedBounds(shape.id) ?? shape.bounds;
  }
  placeBoundaryEvents(graph, preserve);
  placeAnnotations(graph, spacing, preserve);
  placeDataElements(graph, spacing, preserve);
  for (const artifact of artifacts) {
    if (artifact.bounds) artifact.bounds = placePartialBounds(artifact.id, artifact.bounds, placed, layout, container);
  }
  placeGroups(graph, preserve);
  routeSequenceEdges(graph, spacing, vertical, layout, container);
  routeAssociations(graph);
  routeDataAssociations(graph);
}

type RoutedEdge = LayoutEdge | LayoutAssociation | LayoutDataAssociation;

function restoreGraphEdges(graph: ProcessGraph, restore: (edge: RoutedEdge) => void): void {
  graph.edges.forEach(restore);
  graph.associations.forEach(restore);
  graph.dataAssociations.forEach(restore);
  for (const node of graph.nodes) {
    if (node.subGraph) restoreGraphEdges(node.subGraph, restore);
  }
}

export function applyDiPolicy(model: LayoutModel, di: ExistingDi, options: LayoutOptions): void {
  const policy = options.diPolicy ?? 'replace';
  const pins = new Set(options.pins ?? []);
  const hasPins = pins.size > 0;
  if (!di.size || (policy === 'replace' && !hasPins)) return;

  const spacing = SPACING[options.spacing ?? 'normal'];
  const vertical = options.direction === 'top-to-bottom';

  function savedBounds(id: string): Bounds | undefined {
    const bounds = policy !== 'replace' || pins.has(id) ? di.get(id)?.bounds : undefined;
    return bounds && (vertical ? transposeBounds(bounds) : bounds);
  }

  function savedRoute(id: string): Point[] | undefined {
    return policy === 'complete' || pins.has(id) ? di.get(id)?.points : undefined;
  }

  function restoreEdge(edge: RoutedEdge): void {
    const entry = di.get(edge.id);
    if (!entry || (policy !== 'complete' && !pins.has(edge.id))) return;
    if (entry.points) edge.points = entry.points;
    if ('type' in edge && (policy === 'complete' || entry.points)) {
      edge.labelBounds = entry.labelBounds;
    }
  }

  const restoreEdges = policy === 'complete' || hasPins;
  const requiredBounds = new Map<string, Bounds>();
  for (const graph of model.graphs) collectRequiredBounds(graph, savedBounds, requiredBounds);
  const layout: PartialLayout = {
    savedBounds, requiredBounds, spacing, vertical, diagnostics: model.diagnostics,
    savedRoute: (id) => {
      const points = savedRoute(id);
      return vertical ? points?.map(transposePoint) : points;
    },
  };
  if (vertical) applyTopToBottom(model);
  placePartialPools(model, layout);
  for (const graph of model.graphs) refreshPartialGraph(graph, layout);
  if (vertical) applyTopToBottom(model);
  routeMessageEdges(model, spacing, savedRoute);

  if (restoreEdges) {
    for (const graph of model.graphs) restoreGraphEdges(graph, restoreEdge);
    model.messageEdges.forEach(restoreEdge);
  }
}
