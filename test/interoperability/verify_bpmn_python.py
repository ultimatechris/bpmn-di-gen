#!/usr/bin/env python3
"""Import generated BPMN with the independent bpmn-python implementation."""

import sys
from pathlib import Path
from xml.etree import ElementTree

import networkx as nx

# bpmn-python 0.0.18 uses the NetworkX 1.x compatibility attributes.
nx.Graph.node = property(lambda graph: graph._node)
nx.Graph.edge = property(lambda graph: graph._adj)

from bpmn_python.bpmn_diagram_import import BpmnDiagramGraphImport
from bpmn_python.bpmn_diagram_rep import BpmnDiagramGraph
from bpmn_python.bpmn_python_consts import Consts

BPMN = "{http://www.omg.org/spec/BPMN/20100524/MODEL}"
BPMNDI = "{http://www.omg.org/spec/BPMN/20100524/DI}"
DC = "{http://www.omg.org/spec/DD/20100524/DC}"
DI = "{http://www.omg.org/spec/DD/20100524/DI}"


def imported_lanes(lane_set):
    for lane_id, lane in lane_set.get(Consts.lanes, {}).items():
        yield lane_id, lane
        yield from imported_lanes(lane.get(Consts.child_lane_set, {}))


def verify(filename):
    diagram = BpmnDiagramGraph()
    BpmnDiagramGraphImport.load_diagram_from_xml(filename, diagram)
    root = ElementTree.parse(filename).getroot()
    plane = root.find(f"{BPMNDI}BPMNDiagram/{BPMNDI}BPMNPlane")
    assert diagram.plane_attributes[Consts.bpmn_element] == plane.attrib["bpmnElement"]

    shapes = dict(diagram.diagram_graph.nodes(data=True))
    shapes.update(diagram.collaboration.get(Consts.participants, {}))
    for process in diagram.process_elements.values():
        shapes.update(imported_lanes(process.get(Consts.lane_set, {})))
    for kind in ("lane", "participant"):
        assert all(item.attrib["id"] in shapes for item in root.iter(BPMN + kind)), kind
    imported_shapes = 0
    for shape in plane.findall(f"{BPMNDI}BPMNShape"):
        element_id = shape.attrib["bpmnElement"]
        if element_id in shapes:
            expected = shape.find(f"{DC}Bounds").attrib
            assert all(shapes[element_id][key] == expected[key] for key in ("x", "y", "width", "height")), element_id
            imported_shapes += 1
    assert imported_shapes > 0, "No diagram bounds were imported"

    flows = {**diagram.sequence_flows, **diagram.collaboration.get(Consts.message_flows, {})}
    for kind in ("sequenceFlow", "messageFlow"):
        for flow in root.iter(BPMN + kind):
            imported = flows[flow.attrib["id"]]
            assert imported[Consts.source_ref] == flow.attrib["sourceRef"]
            assert imported[Consts.target_ref] == flow.attrib["targetRef"]

    # The independent importer stores one route per unordered endpoint pair.
    expected_routes = {}
    for edge in plane.findall(f"{BPMNDI}BPMNEdge"):
        flow = flows.get(edge.attrib["bpmnElement"])
        if flow:
            endpoints = tuple(sorted((flow[Consts.source_ref], flow[Consts.target_ref])))
            expected_routes[endpoints] = [(point.attrib["x"], point.attrib["y"]) for point in edge.findall(f"{DI}waypoint")]
    for (source, target), waypoints in expected_routes.items():
        assert diagram.diagram_graph[source][target][Consts.waypoints] == waypoints, (source, target)
    print(f"{Path(filename).name}: {imported_shapes} imported bounds, {len(flows)} flows, {len(expected_routes)} imported routes")


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("usage: verify_bpmn_python.py <layouted.bpmn> [...]")
    for filename in sys.argv[1:]:
        verify(filename)


if __name__ == "__main__":
    main()
