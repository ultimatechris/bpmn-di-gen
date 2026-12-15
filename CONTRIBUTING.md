# Contributing

## Development

Use Node.js 22 or later. From a fresh clone, install the locked dependencies and
Firefox, then run the same checks as CI:

```sh
npm ci
npm run setup:test-browser
npm run typecheck
npm run typecheck:web
npm run build
npm run web:build
npm run test:ci
npm run test:package
```

The independent import check uses Python 3.11 in CI. In an activated Python
virtual environment, install the pinned importer and run the corpus after the
build:

```sh
python3 -m pip install -r test/interoperability/requirements.txt
npm run test:interop:python
```

Local `npm test` also compares screenshots against `test/visual/`. Regenerate
the baselines after an intentional layout change:

```sh
npm run test:visual:update
```
