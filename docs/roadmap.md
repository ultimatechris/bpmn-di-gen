# bpmn-di-gen roadmap to 1.0

bpmn-di-gen generates Diagram Interchange (DI) for BPMN 2.0 files and can complete
or repair existing layouts. The goal for 1.0 is a stable Node.js API and CLI that
produce readable diagrams and preserve the process model for a documented set of
BPMN constructs. The [support matrix](support-matrix.md) describes current coverage.

## 0.1.x compatibility baseline

- The [browser import tests](../test/interoperability.test.ts) cover processes,
  lanes, collaborations with message flows, expanded subprocesses, boundary
  events, and partial DI in both layout directions.
- The [layout tests](../test/layout.test.ts) verify that the BPMN model survives
  a round-trip and that lanes and subprocesses contain their contents in both
  layout directions. The [DI policy tests](../test/di-policy.test.ts) verify
  saved bounds, rerouted edges, and pinned routes under `complete` and `repair`.
- The [README example](../README.md#before-and-after) shows how `repair`
  restores a missing rework loop across two lanes in an order approval diagram.

Land these improvements as they are ready. Publish a 0.1 patch when there is a
compatible layout, CLI, or security fix that benefits npm users.

## 0.2.0 readable flow labels

Named sequence and message flows receive `BPMNLabel` bounds. The
[flow label tests](../test/flow-labels.test.ts) check clearance, repeatable
placement, and diagnostics for crowded routes in both layout directions.
`complete` preserves valid saved bounds, and `repair` repositions labels for
rerouted flows. The [browser import tests](../test/interoperability.test.ts)
verify rendered label text and position.

## 0.3.0 CLI for automated workflows

`--json` exposes diagnostic codes, BPMN element IDs, and layout metrics to
scripts. The read-only `--check` command distinguishes usable DI, DI that needs
layout, and invalid BPMN. The [CI example](../README.md#in-ci-or-scripts) shows
how to check a model, generate DI when needed, and consume the diagnostics.

## 0.4.0 reliable partial layouts and larger diagrams

- Place generated shapes around saved geometry within lanes, pools, and
  subprocesses. `DI_LAYOUT_CONFLICT` reports a shape or route that cannot fit
  within the fixed layout constraints.
- The [DI policy regressions](../test/di-policy.test.ts) cover crowded lanes,
  moved or pinned containers, and nested subprocesses in both layout directions.
  They compare saved bounds and routes directly for each policy.
- The [benchmarks](benchmarks.md) record input size, elapsed time, and peak
  memory for small, medium, large, and deeply nested inputs. The documented
  size and nesting limits have acceptance and rejection tests.

## 1.0.0 compatibility commitment

The [compatibility contract](compatibility.md) documents `layoutBpmn`, CLI
flags and exit statuses, supported Node.js versions, and DI preservation rules.
The test suite checks that the same input and options produce the same XML.
Generated coordinates may evolve as layout quality improves.

Tag 1.0.0 when all of the following are true.

- The compatibility corpus passes structural and round-trip checks in CI, and
  the fixtures and README example import into `bpmn-js` and `bpmn-python` in
  both directions. [Corpus and checks](comparison-and-corpus.md#10-compatibility-corpus)
- The support matrix matches the tested constructs, preservation rules, and
  diagnostics. The README shows installation, CLI and API usage, and one way to
  report a reproducible layout bug.
- A clean install from the release tarball runs the API and CLI examples. CI and
  the dependency audit pass, and the changelog describes the stable contract and
  any migration steps from 0.x.

Batch related changes and ship urgent fixes when they are ready. From 1.0
onward, follow [Semantic Versioning](https://semver.org/) for the published
contract: use patch releases for compatible fixes, minor releases for backward-
compatible additions, and major releases for breaking contract changes with
documented migration steps. Follow the
[tag-based release process](../README.md#releasing).
