# bpmn-di-gen

[![CI](https://github.com/ultimatechris/bpmn-di-gen/actions/workflows/ci.yml/badge.svg)](https://github.com/ultimatechris/bpmn-di-gen/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/bpmn-di-gen.svg)](https://www.npmjs.com/package/bpmn-di-gen)
[![npm downloads over the last 18 months](https://img.shields.io/npm/d18m/bpmn-di-gen?label=npm%20downloads%20%2818m%29)](https://www.npmjs.com/package/bpmn-di-gen)

Add readable layout to BPMN 2.0 files that have none.

BPMN files produced by execution engines, process-mining systems, AI generators,
and other automated tools often contain no visual coordinates. `bpmn-di-gen`
computes BPMN Diagram Interchange (DI) layout and returns the document with its
semantic BPMN content preserved.

```
input.bpmn  ──▶  bpmn-di-gen  ──▶  output.bpmn
(no layout)                         (renderable BPMN DI)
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

Node.js 20 or later. The only runtime dependency is `bpmn-moddle`.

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
npx bpmn-di-gen --help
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

Invalid options or input, excessive subprocess/lane nesting, no layoutable process,
and invalid generated DI throw a `BpmnLayoutError`. Structured diagnostics are
attached when available.

## Development

Use an up-to-date Node.js 20, 22, or 24 for development. From a fresh clone,
install the locked dependencies and Firefox, then run the same test suite as CI.

```sh
npm ci
npm run setup:test-browser
npm run build
npm run test:ci
```

Local `npm test` also compares screenshots against `test/visual/`. Browser font
rendering varies by machine, so CI and the publish workflow skip the pixel-exact
comparison. Regenerate the baselines after an intentional layout change.

```sh
npm run test:visual:update
```

## Releasing

Publishing a version tag runs the release checks and publishes to npm from GitHub
Actions. The tag must exactly match the version in `package.json`:

```sh
npm version patch       # or minor / major
git push origin master --follow-tags
```

Releases use npm Trusted Publishing with GitHub OIDC; no npm token is stored in
the repository or its Actions secrets.

## Security

See the [security policy](https://github.com/ultimatechris/bpmn-di-gen/security/policy)
for private vulnerability reporting.

## License

[MIT](LICENSE)
