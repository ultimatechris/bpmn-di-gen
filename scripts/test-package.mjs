import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run the package check with npm run test:package.');
const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const directory = await mkdtemp(join(tmpdir(), 'bpmn-package-check-'));
const runNpm = (args, cwd) => execFileSync(process.execPath, [npm, ...args], { cwd, encoding: 'utf8' });

try {
  const tarball = process.argv[2] ? resolve(process.argv[2]) : join(directory, `${manifest.name}-${manifest.version}.tgz`);
  if (!process.argv[2]) runNpm(['pack', '--silent', '--ignore-scripts', '--pack-destination', directory]);
  runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], directory);

  const installed = join(directory, 'node_modules', manifest.name);
  const packaged = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  assert.equal(packaged.version, manifest.version);
  const types = await readFile(join(installed, packaged.types), 'utf8');
  assert.match(types, /layoutBpmn/);
  assert.match(types, /BpmnLayoutError/);
  const blockedImport = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', `import('${manifest.name}/dist/layout.js')`],
    { cwd: directory, encoding: 'utf8' },
  );
  assert.notEqual(blockedImport.status, 0);
  assert.match(blockedImport.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/);
  await copyFile(join(installed, 'docs', 'examples', 'order-approval-partial.bpmn'), join(directory, 'process.bpmn'));
  const readme = await readFile(join(installed, 'README.md'), 'utf8');
  const libraryExample = /^### As a library\r?\n\r?\n```(?:ts|js)\r?\n([\s\S]+?)\r?\n```/m.exec(readme)?.[1];
  assert.ok(libraryExample, 'The package must include the README library example.');
  const printedMetrics = execFileSync(process.execPath, ['--input-type=module', '--eval', libraryExample], {
    cwd: directory, encoding: 'utf8',
  });
  assert.match(printedMetrics, /9 shapes, 7 edges/);

  await writeFile(join(directory, 'consumer.mts'), [
    "import {",
    "  BpmnLayoutError,",
    "  layoutBpmn,",
    "  type Diagnostic,",
    "  type DiPolicy,",
    "  type LayoutDirection,",
    "  type LayoutMetrics,",
    "  type LayoutOptions,",
    "  type LayoutResult,",
    "  type LayoutSpacing,",
    "} from 'bpmn-di-gen';",
    '',
    'const direction: LayoutDirection = "left-to-right";',
    'const spacing: LayoutSpacing = "compact";',
    'const diPolicy: DiPolicy = "repair";',
    'const options: LayoutOptions = { direction, spacing, diPolicy, pins: ["Task_1"] };',
    'export async function checkConsumer(xml: string): Promise<{ metrics: LayoutMetrics; diagnostics: Diagnostic[] }> {',
    '  try {',
    '    const result: LayoutResult = await layoutBpmn(xml, options);',
    '    return { metrics: result.metrics, diagnostics: result.diagnostics };',
    '  } catch (error) {',
    '    if (error instanceof BpmnLayoutError) return { metrics: { shapeCount: 0, edgeCount: 0, laneCount: 0, participantCount: 0, width: 0, height: 0, backwardEdgeCount: 0 }, diagnostics: error.diagnostics };',
    '    throw error;',
    '  }',
    '}',
  ].join('\n'));
  // Both strict consumer type checks run concurrently with the CLI checks below.
  const typeChecks = Promise.allSettled([['NodeNext', 'NodeNext'], ['ESNext', 'Bundler']]
    .map(([moduleKind, moduleResolution]) => promisify(execFile)(process.execPath, [
      tsc, '--noEmit', '--strict', '--target', 'ES2022', '--lib', 'ES2022',
      '--module', moduleKind, '--moduleResolution', moduleResolution, 'consumer.mts',
    ], { cwd: directory, encoding: 'utf8' }).catch((error) => {
      throw new Error(`Consumer type check failed for --module ${moduleKind} --moduleResolution ${moduleResolution}:\n${error.stdout ?? ''}${error.stderr ?? ''}`);
    })));

  function cli(args, status) {
    const result = spawnSync(process.execPath, [npm, 'exec', '--offline', '--', 'bpmn-di-gen', ...args, '--json'], {
      cwd: directory, encoding: 'utf8',
    });
    if (result.error) throw result.error;
    assert.equal(result.status, status, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  }

  const before = cli(['process.bpmn', '--check'], 1);
  assert.equal(before.status, 'needs-layout');
  assert.ok(before.diagnostics.some(({ code, elementId }) => code === 'MISSING_DI_EDGE' && elementId === 'Order_Resubmit'));

  const repaired = cli(['process.bpmn', '--di-policy', 'repair', '--spacing', 'compact', '--output', 'order-approval.bpmn'], 0);
  assert.equal(repaired.status, 'written');
  assert.equal(repaired.metrics.shapeCount, 9);
  assert.equal(repaired.metrics.edgeCount, 7);
  for (const file of ['process-layouted.bpmn', 'order-approval.bpmn']) {
    assert.equal(cli([file, '--check'], 0).status, 'valid');
  }
  for (const typeCheck of await typeChecks) {
    if (typeCheck.status === 'rejected') throw typeCheck.reason;
  }
  console.log(`Verified ${manifest.name}@${manifest.version} from a clean npm install.`);
} finally {
  await rm(directory, { recursive: true, force: true });
}
