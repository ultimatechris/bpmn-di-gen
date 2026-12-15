# 1.0 compatibility contract

## Runtime and package entry points

Use Node.js 22 or later. CI covers Node.js 22, 24, and 26. The npm package
provides an ES module with TypeScript declarations and the `bpmn-di-gen`
executable. Import `layoutBpmn`, `BpmnLayoutError`, and the documented types from
`bpmn-di-gen`.

## Library API

```ts
layoutBpmn(xml: string, options?: LayoutOptions): Promise<LayoutResult>
```

Pass BPMN 2.0 XML as a string. The library produces BPMN XML with generated
Diagram Interchange (DI) and preserves the process model for the constructs
listed in the [support matrix](support-matrix.md). Serialization can change
formatting, namespace prefixes, and generated DI IDs. For the same input and
options within a release, the layout is deterministic. Future releases can
improve generated coordinates and routes.

Submit a single well-formed XML document without `<!DOCTYPE>` declarations.
The CLI requires valid UTF-8 input files. Layoutable elements need unique ASCII
IDs because of the BPMN parser's current ID rules. Names and documentation
support Unicode text (including supplementary-plane character references). A
participant with a `processRef` needs a resolvable process, and pools within
the same collaboration need separate processes.

| Option | Accepted values | Default |
| --- | --- | --- |
| `direction` | `left-to-right`, `top-to-bottom` | `left-to-right` |
| `spacing` | `compact`, `normal`, `spacious` | `normal` |
| `diPolicy` | `replace`, `complete`, `repair` | `replace` |
| `pins` | Array of non-empty BPMN element IDs | Empty array |

- `replace` generates new DI. Pins retain valid saved geometry for the IDs
  supplied.
- `complete` retains valid saved shape bounds, edge waypoints, and flow label
  bounds and fills in missing geometry.
- `repair` retains valid saved shape bounds and reroutes unpinned edges. Pinned
  routes retain their valid label bounds.
- Saved coordinates and bounds must be finite and within the supported numeric
  range (`±1e12`, reserving headroom for routing margins and stubs). Shape
  dimensions must be positive and produce distinct bounds. `complete` and
  `repair` regenerate unusable saved geometry.
- `complete` and `repair` keep saved collapsed subprocesses collapsed. A shape
  with `isExpanded="false"` also stays collapsed when pinned under `replace`.
- The generator emits one plane for the supported collaboration or one plane
  per standalone process. Where several saved views depict the same element,
  later usable saved geometry takes precedence.
- Saved geometry can constrain generated positions. `DI_LAYOUT_CONFLICT`
  identifies a placement or route that needs review. The result retains the
  geometry required by the selected policy.

`LayoutResult` contains `xml`, `diagnostics`, and `metrics`. The exported types
include `LayoutOptions`, `LayoutResult`, `LayoutMetrics`, `Diagnostic`,
`LayoutDirection`, `LayoutSpacing`, and `DiPolicy`.

| Metric | Meaning |
| --- | --- |
| `shapeCount`, `edgeCount` | Count of emitted shapes and routed edges |
| `laneCount`, `participantCount` | Count of laid-out lanes and emitted participants |
| `width`, `height` | Span of the generated shape bounds in diagram units |
| `backwardEdgeCount` | Count of sequence flows classified as backward by layout |

Invalid options, input limits, and other domain failures reject with
`BpmnLayoutError`. Its `diagnostics` array can be empty when `message` gives the
reason. A successful result can carry diagnostics, including semantic errors
detected while generating a best-effort diagram. Diagnostics contain
`severity`, `code`, `message`, and `elementId` when available. Use `code` for
automation and `message` for display. New codes and fields can be added in
future releases.

## Command-line interface

```sh
bpmn-di-gen <input.bpmn> --output <output.bpmn> [options]
bpmn-di-gen <input.bpmn> --check [--json]
```

| Flag | Effect |
| --- | --- |
| `-o`, `--output` | Set the output file for layout |
| `--direction`, `--spacing`, `--di-policy` | Set the matching library option |
| `--pins` | Supply comma-separated BPMN element IDs |
| `--check` | Inspect semantic input and DI coverage without writing a file |
| `--json` | Emit one JSON report on stdout |
| `-h`, `--help` | Print usage and exit with status 0 |

In layout mode, status 0 means the CLI wrote the output and status 1 means it
failed. `--check` has its own exit codes and accepts the input path and `--json`.
It checks structural DI and the geometry values read by the BPMN parser.
Full BPMN schema validation and layout quality review are outside this check.
For example, the BPMN parser may read a saved coordinate of `10px` as `10`.

| Mode | Exit code | JSON status |
| --- | ---: | --- |
| Layout | 0 | `written` |
| Layout | 1 | `error` |
| Check | 0 | `valid` |
| Check | 1 | `needs-layout` |
| Check | 2 | `invalid-input` |
| Check | 3 | `error` |

Every JSON report includes `status` and `diagnostics`. A successful layout
also includes `metrics`. BPMN XML is written to the output path. In ordinary
CLI mode, summaries and diagnostics go to stderr.

## Input limits

The limits are 1,024 layout entries, 256 levels of nested lanes or expanded
subprocesses, 1,024 levels of XML element nesting (including extension
elements), and 8,388,608 UTF-16 code units of input. The [benchmarks](benchmarks.md)
describe the entry budget and measurements.

## Migrating from 0.4

- **Runtime**: Node.js 22 or later is now required (Node.js 20 reached end of life).

Existing valid library calls, CLI invocations, and JSON report handling carry
forward. The following stricter validations now fail with `BpmnLayoutError` (or
exit status `2` / `invalid-input` under `--check`):

- **Options**: JavaScript callers should omit unused options or pass
  `undefined`. Unsupported values such as an empty `direction`, a `null`
  `spacing`, or empty `--pins` tokens now fail validation.
- **XML & encoding**: Malformed XML (such as trailing elements, duplicate
  attributes, undefined entities, or illegal control characters), `<!DOCTYPE>`
  declarations, XML nesting deeper than 1,024 levels (`XML_DEPTH_LIMIT`), and
  malformed UTF-8 files passed to the CLI are now rejected.
- **IDs & participant references**: Duplicate or non-ASCII semantic IDs
  (`INVALID_BPMN_ID`), missing IDs on layoutable elements (`MISSING_BPMN_ID`,
  including inside collapsed subprocesses), unresolved participant `processRef`
  values (`UNRESOLVED_PARTICIPANT_PROCESS`), and multiple pools sharing one
  process (`SHARED_PARTICIPANT_PROCESS`) now fail instead of producing partial
  or invalid DI.
- **Output comparisons**: Code that compares generated XML across versions
  should allow layout and ordering changes, including per-rank subprocess column
  widths and locale-independent flow ID tie-breaking.
