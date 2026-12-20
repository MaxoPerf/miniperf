import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// The provider adapter reports no usage today, so receipts must not carry tokens or cost.
test('receipts never fabricate tokens or cost; heal rides the receipt log',async()=>{
  const step=await readFile(new URL('../src/journey/runtime-step.ts',import.meta.url),'utf8');
  assert.doesNotMatch(step,/tokens\s*:|cost\s*:/);
  const engine=await readFile(new URL('../src/journey/engine.ts',import.meta.url),'utf8');
  assert.match(engine,/stepId:id\?\?label,iteration:iterationNumber,browser:browserName,step:label,heal/);
});
