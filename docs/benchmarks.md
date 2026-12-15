# Layout benchmarks

Run the benchmark from the repository root with Node.js. The script generates
its own BPMN models, so the results use shareable inputs.

```sh
npm ci
npm run build
node scripts/benchmark-layout.mjs
```

The small, medium, and large models contain 12, 72, and 500 tasks respectively.
They form a chain across three lanes, switching lanes every four tasks. The
nesting cases contain 256 levels and one leaf task. Each row uses three fresh
Node.js processes. Time is the median for `layoutBpmn`, including parsing,
layout, serialization, and output validation. Peak RSS is the highest process
high-water mark of the three runs, including Node.js and its dependencies.

Measured on macOS arm64 with an Apple M1 Pro and Node.js 26.7.0.

| Model | Direction | Input bytes | Shapes | Edges | Median time | Peak RSS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Small | Left to right | 2,159 | 15 | 11 | 19 ms | 63 MiB |
| Small | Top to bottom | 2,159 | 15 | 11 | 18 ms | 63 MiB |
| Medium | Left to right | 11,699 | 75 | 71 | 45 ms | 87 MiB |
| Medium | Top to bottom | 11,699 | 75 | 71 | 43 ms | 89 MiB |
| Large | Left to right | 82,155 | 503 | 499 | 315 ms | 166 MiB |
| Large | Top to bottom | 82,155 | 503 | 499 | 319 ms | 162 MiB |
| Nested subprocesses | Left to right | 12,390 | 257 | 0 | 44 ms | 76 MiB |
| Nested lanes | Left to right | 22,807 | 257 | 0 | 59 ms | 81 MiB |

## Limits

The large case uses 1,002 layout entries. The default budget of 1,024 entries
bounds the amount of work before routing. It counts nodes and flows, lanes,
participants, message flows, artifacts, data associations, and empty standalone
processes considered by layout across the document.
`LAYOUT_SIZE_LIMIT` identifies an input above the budget. Topology and existing
geometry affect the cost of routing within the budget.

Both nesting cases completed at 256 levels, which remains the limit for
expanded subprocesses and lanes. XML element nesting across all tags (including
extension elements) is capped at 1,024 levels (`XML_DEPTH_LIMIT`). Inputs longer
than 8,388,608 UTF-16 code units are rejected before parsing with
`XML_SIZE_LIMIT`.

The [limit tests](https://github.com/ultimatechris/bpmn-di-gen/blob/master/test/errors.test.ts)
exercise inputs at each boundary and above it. These measurements describe the
generated cases on this machine.
