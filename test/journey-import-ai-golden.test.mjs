import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'yaml';
import {importAIInstructions} from '../dist/index.js';

// The hosted AI step parser in MaxoPerf (packages/recorder-core/src/ai-compile/parse-lines.ts) asserts the same cases
// against fixtures/miniperf-import-ai.json. Keep both in step: a change here must change that fixture.
// src/compiler/parse-lines.ts is the same parser, published as @maxoperf/miniperf/compiler.
const cases={
  'numbered blocks':{text:'# Checkout\nstep1: go to https://example.com\n2: click the Buy button\n3) pay now\n\n# Payment\n4. verify "Done"',
    lines:[['Checkout','go to https://example.com'],['Checkout','click the Buy button'],['Checkout','pay now'],['Payment','verify "Done"']]},
  'repeated and padded headers':{text:'# A\n1. one\n# A\n2. two\n#   B  \n3. three',
    lines:[['A','one'],['A','two'],['B','three']]}
};

for(const [name,{text,lines}] of Object.entries(cases)){
  test('import-ai golden for the hosted parser: '+name,()=>{
    const {yaml}=importAIInstructions(text);
    const steps=Object.values(parse(yaml).scenarios).flatMap(scenario=>scenario.steps);
    assert.deepEqual(steps.flatMap(block=>block.steps.map(step=>[block.transaction,step.ai.instruction])),lines);
  });
}
