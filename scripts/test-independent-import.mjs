import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDi } from '../dist/check-di.js';
import { layoutBpmn } from '../dist/index.js';

const fixtures = new URL('../test/fixtures/', import.meta.url);
const models = (await readdir(fixtures)).filter((name) => name.endsWith('.bpmn')).sort()
  .flatMap((name) => (name === 'partial-di.bpmn' ? ['complete', 'repair'] : ['replace'])
    .map((diPolicy) => ({ url: new URL(name, fixtures), diPolicy })));
models.push({ url: new URL('../docs/examples/order-approval-partial.bpmn', import.meta.url),
  diPolicy: 'repair', spacing: 'compact' });

const directory = await mkdtemp(join(tmpdir(), 'bpmn-independent-import-'));
try {
  const outputs = [];
  for (const { url, diPolicy, spacing } of models) {
    const input = await readFile(url, 'utf8');
    for (const direction of ['left-to-right', 'top-to-bottom']) {
      const { xml } = await layoutBpmn(input, { direction, diPolicy, spacing });
      const name = `${basename(fileURLToPath(url), '.bpmn')}-${diPolicy}-${direction}.bpmn`;
      const check = await checkDi(xml);
      if (check.status !== 'valid') throw new Error(`${name}: ${JSON.stringify(check.diagnostics)}`);
      const output = join(directory, name);
      await writeFile(output, xml);
      outputs.push(output);
    }
  }
  const verifier = fileURLToPath(new URL('../test/interoperability/verify_bpmn_python.py', import.meta.url));
  execFileSync(process.env.PYTHON || 'python3', [verifier, ...outputs], {
    stdio: 'inherit', env: { ...process.env, MPLCONFIGDIR: directory },
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}
