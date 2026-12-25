// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {agentCommands, createProvider} from '../dist/journey/provider.js';

test('unstructured agent receives the complete predicate reply contract', async t => {
  const dir=await mkdtemp(join(tmpdir(),'predicate-agent-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const agent=join(dir,'agent');
  await writeFile(agent,`#!/usr/bin/env node
let input=''; for await (const chunk of process.stdin) input+=chunk;
const data=JSON.parse(input.slice(input.lastIndexOf('\\n')+1));
// A browser question gets the page tests of version 2; an HTTP one gets the tests of version 1. Each must arrive whole.
for (const part of (data.domain==='browser'?['"predicate":null','"version":2','"domain":"browser"','"cases"','"kind":"element"','"kind":"text"','"kind":"count"','"kind":"page"','exact label']:['"predicate":null','"version":1','"domain":"http"','"cases"','"kind":"json"','"kind":"status"','"kind":"text"','exact label'])) if (!input.includes(part)) process.exit(1);
let predicate;
if(data.question==='unknown') predicate=null;
else if(data.domain==='http') predicate={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};
else predicate={version:1,domain:'browser',cases:[{test:{kind:'element',role:'button',name:'Buy'},value:'available'},{test:{kind:'text',contains:'Sold out'},value:'unavailable'}]};
process.stdout.write(JSON.stringify({predicate}));
`,{mode:0o700});
  const original=agentCommands.get('codex'); agentCommands.set('codex',agent);
  t.after(()=>agentCommands.set('codex',original));
  const signal=new AbortController().signal;
  const provider=createProvider({provider:'codex',signal});
  const http=await provider.compilePredicate({domain:'http',question:'Is the order confirmed?',guidance:[],mode:'compiled',signal});
  assert.deepEqual(http.predicate.cases[0].test,{kind:'json',path:'$.status',equals:'confirmed'});
  const browser=await provider.compilePredicate({domain:'browser',question:'Which state?',guidance:[],labels:['available','unavailable'],mode:'compiled',signal});
  assert.deepEqual(browser.predicate.cases.map(c=>c.value),['available','unavailable']);
  assert.deepEqual(await provider.compilePredicate({domain:'http',question:'unknown',guidance:[],mode:'auto',signal}),{kind:'needs-runtime'});
  await assert.rejects(provider.compilePredicate({domain:'http',question:'unknown',guidance:[],mode:'compiled',signal}),/refused/);
});
