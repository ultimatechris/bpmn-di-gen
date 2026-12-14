# Support Matrix

This matrix describes the 1.0 layout coverage. The [compatibility contract](compatibility.md)
specifies the API, CLI, and preservation rules.

| Area | Status | Notes |
| --- | --- | --- |
| BPMN XML without DI | Supported | Generates one collaboration diagram, or one diagram per standalone process |
| Existing DI | Supported | Replace, complete, and repair policies control preservation |
| Vendor attributes | Preserved | Covered by round-trip tests |
| Extension elements | Preserved | Opaque namespaced content is retained |
| Start, intermediate, and end events | Supported | Standard 36 x 36 bounds |
| Boundary events | Supported | Placed on the host border with an exception flow from the attached event |
| Tasks and activities | Supported | Standard 100 x 80 bounds, with room for boundary events and expanded contents |
| Gateways | Supported | Standard 50 x 50 bounds |
| Collapsed subprocesses | Supported as activities | Covers `SubProcess`, `Transaction`, and `AdHocSubProcess`; internal contents not expanded |
| Expanded subprocesses | Supported | Child elements laid out recursively inside the subprocess shape (including `Transaction` and `AdHocSubProcess`); nesting deeper than 256 levels is rejected |
| Sequence flows | Supported | Orthogonal forward and backward routes |
| Branches and joins | Supported | Stable layered ranking |
| Cycles | Supported | SCC-based ranking and backward channels |
| Disconnected components | Supported | Stable stacked components |
| Text annotations | Supported | Placed beside process content; association routed |
| Associations | Supported | Straight line between source and target |
| Data objects | Supported | DataObjectReference and DataStoreReference placed beside a connected task |
| Data associations | Supported | Routed between task and data element |
| Groups | Supported | Bounding box around member nodes (or all nodes if unresolved) |
| Flat lanes | Supported | Lane membership constrains placement. Conflicting saved bounds produce diagnostics |
| Empty lanes | Supported | Use the configured minimum size in fresh layouts and can shrink to fit a saved container |
| Nested lane sets | Supported | Deepest membership and parent containment up to 256 levels |
| Multiple standalone processes | Supported | Each process receives its own diagram plane |
| One participant and process | Supported | Participant is sized around process/lanes |
| Black-box participants | Supported | Sized to collaboration width; stacked in declaration order |
| Multiple pools | Supported | Stacked vertically in collaboration order |
| Pools sharing one process | Unsupported | Reports `SHARED_PARTICIPANT_PROCESS` |
| Message flows | Supported | Routed between generated participant or flow-node shapes, including expanded subprocess contents |
| Explicit flow label DI | Supported | Places labels for named sequence and message flows after routing. Modelers can use default label positions when no clear placement is found |
| DI policy: replace | Supported | Default — discards existing DI and generates fresh |
| DI policy: complete | Supported | Preserves valid saved shape positions, edge routes, and flow label bounds. Generates missing DI |
| DI policy: repair | Supported | Preserves valid saved shape positions. Reroutes unpinned edges and repositions their labels |
| Element pinning (`pins`) | Supported | Specified element IDs keep valid saved shape positions or edge routes and their label bounds |
| Left-to-right layout | Supported | Default |
| Top-to-bottom layout | Supported | Transposes partitions and direction |
| Spacing presets | Supported | Compact, normal, spacious |
| Node.js API | Supported | Promise-based TypeScript API |
| CLI | Supported | File layout, read-only DI checks, and structured JSON reports |

## Diagnostics

| Code | Meaning |
| --- | --- |
| `BPMN_PARSE_WARNING` | The BPMN parser recovered from input content |
| `INVALID_BPMN_ID` | A semantic BPMN ID is invalid or duplicated |
| `MISSING_BPMN_ID` | An element that needs DI has no ID |
| `INVALID_SEQUENCE_FLOW` | A sequence-flow endpoint is unresolved or unsupported |
| `INVALID_MESSAGE_FLOW` | A message-flow endpoint is unresolved |
| `UNRESOLVED_PARTICIPANT_PROCESS` | A participant references a missing process |
| `SHARED_PARTICIPANT_PROCESS` | Multiple pools in a collaboration reference one process |
| `UNASSIGNED_LANE_NODE` | A flow node has no lane membership and uses the first leaf lane |
| `AMBIGUOUS_LANE_MEMBERSHIP` | A node belongs to multiple lanes at the same depth |
| `UNROUTABLE_MESSAGE_FLOW` | A message-flow endpoint has no generated shape |
| `FLOW_LABEL_UNPLACED` | A named flow has no clear label position near its route |
| `DI_LAYOUT_CONFLICT` | A shape or route cannot fit the saved layout constraints |
| `LAYOUT_SIZE_LIMIT` | The document exceeds the 1,024-entry layout budget |
| `XML_SIZE_LIMIT` | The input exceeds 8,388,608 UTF-16 code units |
| `XML_DEPTH_LIMIT` | XML element nesting exceeds 1,024 levels |
| `UNREFERENCED_PROCESS` | A process in a collaboration document is not referenced by any participant and is not laid out |
| `UNSUPPORTED_ELEMENT` | A preserved BPMN element is outside the current layout subset |
| `UNRESOLVED_GROUP_MEMBERS` | A group category resolves to no flow nodes, so all graph nodes are used |

### Diagram and input checks

| Code | Meaning |
| --- | --- |
| `INVALID_BPMN` | The input could not be parsed, violates a layout limit, or has invalid semantics |
| `INVALID_DI_PLANE` | The plane has no supported BPMN owner |
| `MISSING_DIAGRAM` | A required diagram plane is absent |
| `MISSING_DI_SHAPE` | A supported BPMN element has no required shape |
| `MISSING_DI_EDGE` | A supported flow or association has no required edge |
| `DI_ELEMENT_WRONG_PLANE` | A DI entry is on the wrong process or collaboration plane |
| `INVALID_DI_ELEMENT_TYPE` | An element is drawn with the wrong DI kind |
| `DUPLICATE_DI_ELEMENT` | A plane has repeated DI entries of the same kind for an element |
| `DUPLICATE_DI_ID` | Multiple XML elements use the same DI ID |
| `INVALID_DI_REFERENCE` | The parser reported a DI reference problem |
| `UNRESOLVED_DI_REFERENCE` | A DI entry does not resolve to a semantic BPMN element |
| `INVALID_SHAPE_BOUNDS` | A shape has missing or invalid bounds |
| `INVALID_SHAPE_LABEL_BOUNDS` | A shape label has invalid bounds |
| `INVALID_EDGE_WAYPOINTS` | An edge has invalid or zero-length geometry |
| `INVALID_EDGE_LABEL_BOUNDS` | An edge label has invalid bounds |

`--check` reports these codes in JSON diagnostics. Geometry failures detected
while validating generated output are attached to a `BpmnLayoutError`.

### CLI errors

| Code | Meaning |
| --- | --- |
| `INVALID_ARGUMENTS` | The argument parser rejected the invocation |
| `INPUT_READ_FAILED` | The input file could not be read |
| `DI_CHECK_FAILED` | The DI check could not run to completion |
| `LAYOUT_FAILED` | Layout or its option validation failed |
| `OUTPUT_WRITE_FAILED` | The CLI could not write the output file |
