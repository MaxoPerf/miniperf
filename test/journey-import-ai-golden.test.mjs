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

// Structural cases: [transaction, text, depth] per line. The hosted parser asserts the same rows against the same fixture.
// Convergence decided for TASK-1940 AC1: unheaded lines belong to a transaction named Main, indentation rounds down to
// two-space levels and only counts under a line that ends with a colon, and one-line sugar expands to header plus child.
export const tree={
  'unheaded lines belong to Main':{text:'1: go to https://example.com\n2: click the Buy button',
    rows:[['Main','go to https://example.com',0],['Main','click the Buy button',0]]},
  'a heading after unheaded lines keeps both':{text:'go to https://example.com\n# Pay\nclick Buy',
    rows:[['Main','go to https://example.com',0],['Pay','click Buy',0]]},
  'indentation under a plain line is flattened':{text:'click Buy\n    pay now',
    rows:[['Main','click Buy',0],['Main','pay now',0]]},
  'an odd indent under a block rounds down':{text:'Repeat 2 times:\n   scroll down',
    rows:[['Main','Repeat 2 times:',0],['Main','scroll down',1]]},
  'one-line sugar expands to header and child':{text:'Repeat 2 times: scroll down\nclick Buy',
    rows:[['Main','Repeat 2 times:',0],['Main','scroll down',1],['Main','click Buy',0]]},
  'a first line may be indented':{text:'  Click #a',rows:[['Main','Click #a',0]]},
  'a heading then an indented line':{text:'Click #a\n# Next\n  Click #b',rows:[['Main','Click #a',0],['Next','Click #b',0]]},
  'If and Otherwise sugar':{text:'If true: click A\nOtherwise: click B',
    rows:[['Main','If true:',0],['Main','click A',1],['Main','Otherwise:',0],['Main','click B',1]]}
};
function rows(steps,transaction,depth,out){
  for(const step of steps){
    if(step.transaction!==undefined)rows(step.steps,step.transaction,0,out);
    else if(step.repeat!==undefined){out.push([transaction,`Repeat ${step.repeat} times:`,depth]);rows(step.steps,transaction,depth+1,out);}
    else if(step.if!==undefined){
      out.push([transaction,`If ${step.if}:`,depth]);rows(step.then,transaction,depth+1,out);
      if(step.else){out.push([transaction,'Otherwise:',depth]);rows(step.else,transaction,depth+1,out);}
    }else out.push([transaction,step.ai?.instruction??step.use,depth]);
  }
  return out;
}
for(const [name,{text,rows:expected}] of Object.entries(tree)){
  test('import-ai structure for the hosted parser: '+name,()=>{
    const {yaml}=importAIInstructions(text);
    assert.deepEqual(rows(Object.values(parse(yaml).scenarios).flatMap(scenario=>scenario.steps),'(unnamed)',0,[]),expected);
  });
}
