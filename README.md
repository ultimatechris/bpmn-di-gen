# bpmn-di-gen

[![CI](https://github.com/ultimatechris/bpmn-di-gen/actions/workflows/ci.yml/badge.svg)](https://github.com/ultimatechris/bpmn-di-gen/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/bpmn-di-gen.svg)](https://www.npmjs.com/package/bpmn-di-gen)
[![npm downloads over the last 18 months](https://img.shields.io/npm/d18m/bpmn-di-gen?label=npm%20downloads%20%2818m%29)](https://www.npmjs.com/package/bpmn-di-gen)

Add readable layout to BPMN 2.0 files that have none.

BPMN files produced by execution engines, process-mining systems, AI generators,
and other automated tools often contain no visual coordinates. `bpmn-di-gen`
computes BPMN Diagram Interchange (DI) layout and returns the document with its
semantic BPMN content preserved.

## Before and after

A purchase order can be approved or sent back to the requester for changes.
The saved diagram only shows the approval path. In `repair` mode, bpmn-di-gen
keeps the existing shapes in place, straightens the approval path, and draws
the missing rework loop across both lanes.

![Purchase order approval before and after repair. The repaired diagram has a straight approval path and a Changes needed branch that loops back from Revise purchase order to Review purchase order.](docs/images/order-approval-before-and-after.png)

Run the [purchase order example](docs/examples/order-approval-partial.bpmn)
from a checkout of this repository.

```sh
npm ci
npm run build
node dist/cli.js docs/examples/order-approval-partial.bpmn \
  --di-policy repair --spacing compact --output order-approval.bpmn
```

## When do you need this?

- Your `.bpmn` file opens as a blank canvas in Camunda Modeler, bpmn.io, or Signavio
- A process-mining tool (Celonis, ProM, PM4Py) exported a BPMN file without layout
- An AI tool or LLM generated BPMN XML with no `BPMNShape`/`BPMNEdge` elements
- Camunda, Flowable, or Activiti exported a deployed process definition that has no DI
- You're building a pipeline that produces BPMN programmatically and need to render it
- Your file has partial layout (some shapes placed, others missing) and you want to fill in the gaps

## Install

```sh
npm install bpmn-di-gen
```

Node.js 22 or later. See the [1.0 compatibility contract](docs/compatibility.md)
for the public API, CLI, and upgrade guidance.

## Examples

### As a library

```ts
import { layoutBpmn } from 'bpmn-di-gen';
import { readFile, writeFile } from 'node:fs/promises';

const xml = await readFile('process.bpmn', 'utf8');
const { xml: result, diagnostics, metrics } = await layoutBpmn(xml);

await writeFile('process-layouted.bpmn', result);
console.log(`${metrics.shapeCount} shapes, ${metrics.edgeCount} edges`);
```

### As a CLI

```sh
npx bpmn-di-gen input.bpmn -o output.bpmn
npx bpmn-di-gen input.bpmn -o output.bpmn --direction top-to-bottom --spacing compact
npx bpmn-di-gen input.bpmn -o output.bpmn --di-policy repair --pins Task_Review,Flow_Approved
npx bpmn-di-gen input.bpmn --check --json
npx bpmn-di-gen --help
```

### In CI or scripts

`--check` reads the input and inspects existing diagram interchange (DI). It
requires a usable plane for each supported process or collaboration and checks
for missing shapes and edges, unresolved references, and invalid geometry.
Collapsed subprocesses can omit their child DI. Layout options and
`--output` apply only to generation.

| `--check` exit code | JSON status | Meaning |
| --- | --- | --- |
| 0 | `valid` | The input has usable DI |
| 1 | `needs-layout` | DI is missing, incomplete, or invalid |
| 2 | `invalid-input` | BPMN cannot be parsed or contains semantic errors the CLI can detect |
| 3 | `error` | The check could not run, for example because the input file could not be read |

`--json` writes a single report to stdout for a check or layout. The report has
a `status` and a `diagnostics` array. Each diagnostic includes a `severity`,
`code`, `message`, and an `elementId` when known. A successful layout reports
`written` and includes the same `metrics` as the library API. The BPMN XML
goes to the file specified by `--output`.

For a CI step with `bpmn-di-gen` and `jq` on the PATH, check a generated model,
reuse valid DI, and regenerate only when the check reports layout work.

```sh
set -eu
input=generated.bpmn
output=diagram.bpmn
report=$(mktemp)
trap 'rm -f "$report"' EXIT

if bpmn-di-gen "$input" --check --json > "$report"; then
  cp "$input" "$output"
else
  status=$?
  if [ "$status" -ne 1 ]; then
    cat "$report" >&2
    exit "$status"
  fi
  jq -c '.diagnostics[] | {code, elementId}' "$report" >&2
  bpmn-di-gen "$input" --output "$output" --di-policy repair --json > "$report"
fi

jq -c '{status, diagnostics, metrics}' "$report"
```

## Options

| API option | CLI flag | Values | Default |
|------------|----------|--------|---------|
| `direction` | `--direction` | `left-to-right` · `top-to-bottom` | `left-to-right` |
| `spacing` | `--spacing` | `compact` · `normal` · `spacious` | `normal` |
| `diPolicy` | `--di-policy` | `replace` · `complete` · `repair` | `replace` |
| `pins` | `--pins` | `string[]` / comma-separated element IDs | `[]` |

## Working with existing DI

Files that already contain partial layout information can be processed with one of
three policies:

| Policy | Behaviour |
|--------|-----------|
| `replace` | Discard all existing DI and generate a fresh layout |
| `complete` | Keep valid shape positions, edge routes, and flow label bounds. Generate missing DI |
| `repair` | Keep valid shape positions. Reroute unpinned edges and reposition their labels |

`complete` and `repair` keep existing collapsed subprocesses collapsed.
Pinning a saved flow route also keeps its valid label bounds.

Generated shapes fit around saved bounds in their lanes, pools, and
subprocesses where space permits. `DI_LAYOUT_CONFLICT` identifies an element
whose shape or route cannot fit the saved constraints. Saved or pinned geometry
still follows the selected policy.

Specific elements can be locked to their current position regardless of policy:

```ts
// Re-route everything, but keep Task_Review where it is
const { xml: repairedXml } = await layoutBpmn(xml, {
  diPolicy: 'repair',
  pins: ['Task_Review'],
});
```

## What's supported

- Processes: start/end events, tasks, gateways, sequence flows, loops and cycles
- Multiple standalone processes, with a separate diagram plane for each process
- Pools and lanes, including nested lane sets and empty lanes
- Collaborations: multiple pools, black-box participants, message flows
- Explicit labels for named sequence and message flows, with a `FLOW_LABEL_UNPLACED`
  diagnostic when there is no clear placement near the route
- Obstacle-aware orthogonal routing with separated ports for shared node sides
- Boundary events attached to activities, with exception-flow routing
- Expanded subprocesses laid out recursively
- Text annotations, data objects, data stores, and group artifacts

Semantic elements are preserved even when they are outside the layout subset.
Recognized unsupported process elements are also reported in `diagnostics`. See
[docs/support-matrix.md](docs/support-matrix.md) for the full coverage table.

The [roadmap to 1.0](https://github.com/ultimatechris/bpmn-di-gen/blob/master/docs/roadmap.md)
describes planned releases and their acceptance criteria.

## Return value

`layoutBpmn` resolves to:

```ts
{
  xml:         string;          // reparsed, validated BPMN XML with generated DI
  diagnostics: Diagnostic[];    // recoverable issues found during layout
  metrics:     LayoutMetrics;   // shape/edge/lane counts, diagram dimensions
}
```

Invalid options or input, no layoutable process, and invalid generated DI throw
a `BpmnLayoutError`. The input limits are 1,024 layout entries, 256 levels of
lane or expanded subprocess nesting, and 8,388,608 UTF-16 code units of XML.
See the [benchmarks](docs/benchmarks.md) for what counts toward each limit.
Structured diagnostics are attached when available.

## Development

Use Node.js 22 or later for development. From a fresh clone, install the locked
dependencies and Firefox, then run the same tests and package check as CI.

```sh
npm ci
npm run setup:test-browser
npm run build
npm run test:ci
npm run test:package
```

The independent import check uses Python 3.11 in CI. In an activated Python
virtual environment, install the pinned importer and run the corpus after the
build.

```sh
python3 -m pip install -r test/interoperability/requirements.txt
npm run test:interop:python
```

Local `npm test` compares screenshots against `test/visual/`. Regenerate the
baselines after an intentional layout change. CI runs the browser import
tests, which work across platforms with different font rendering.

```sh
npm run test:visual:update
```

## Reporting layout bugs

Open an issue with your `bpmn-di-gen` and Node.js versions, the CLI command or
API options, and a small shareable `.bpmn` file that reproduces the problem.
Describe the expected layout and include a screenshot or the relevant JSON
diagnostics if available. [Open a GitHub issue](https://github.com/ultimatechris/bpmn-di-gen/issues/new)

## Releasing

Merge the reviewed version bump and dated changelog before tagging the release.
Create an annotated tag on the merged commit that matches `package.json`. The
tag triggers release checks and npm publishing through GitHub Actions.

```sh
git fetch origin master
git tag -a v1.0.0 origin/master -m 'Release bpmn-di-gen 1.0.0'
git push origin refs/tags/v1.0.0
```

The workflow uses npm Trusted Publishing with GitHub OIDC. After it succeeds,
install the published version in a fresh directory to verify the release.

## Security

See the [security policy](https://github.com/ultimatechris/bpmn-di-gen/security/policy)
for private vulnerability reporting.

## License

[MIT](LICENSE)
