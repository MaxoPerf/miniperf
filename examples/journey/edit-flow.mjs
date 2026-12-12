import { editJourney, inspectJourney, planJourney } from '@maxoperf/miniperf';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const workspace = await mkdtemp(join(tmpdir(), 'miniperf-edit-'));
try {
  const file = join(workspace, 'demo.yaml');
  await mkdir(join(workspace, 'flows'));
  await writeFile(join(workspace, 'flows', 'Cart.yaml'), 'steps:\n  - ai: Click button "Cart"\n');
  await writeFile(join(workspace, 'flows', 'Checkout.yaml'),
    'steps:\n  - ai: Click button "Cart"\n  - ai: Click button "Checkout"\n');
  const source = 'version: 1\nscenarios:\n  buyer:\n    steps:\n      - Use Cart # customer path\n';
  await writeFile(file, source);
  const [step] = inspectJourney(source, file).steps;
  assert.equal(step.readOnly, false);
  assert.equal(planJourney(file, { explain: true })[0].resolution.length, 1);
  const next = editJourney(source, [{ path: step.path, value: 'Use Checkout' }]);
  assert.equal(next, source.replace('Use Cart', '"Use Checkout"'));
  // Only write this disposable project. A client should show the diff before saving.
  await writeFile(file, next);
  const [plan] = planJourney(file, { explain: true });
  assert.deepEqual(plan.resolution.map(item => item.source.file),
    ['flows/Checkout.yaml', 'flows/Checkout.yaml']);
  console.log(`demo.yaml:${step.line}:${step.column} now resolves to ${plan.resolution.length} AI steps`);
} finally {
  await rm(workspace, { recursive: true, force: true });
}
