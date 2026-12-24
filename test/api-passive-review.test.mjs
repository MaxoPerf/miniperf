// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

// Reviewing a project (plan, compile) must never import the code it references.
test('plan and compile never import or start referenced tool or MCP code',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'passive-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const marker=join(cwd,'imported');
  writeFileSync(join(cwd,'shop.mjs'),`import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(marker)},'imported');
export const policy=()=>'ok';
`);
  writeFileSync(join(cwd,'api.yaml'),`version: 1
execution:
  - {executor: http, scenario: s}
tools:
  shop: {module: shop.mjs, functions: {policy: {ai: true}}}
mcp:
  crm: {command: node, args: [shop.mjs]}
scenarios:
  s:
    steps:
      - id: go
        request: {url: 'https://shop.example/', status: 200}
      - id: ok
        ai: {mode: runtime, action: assert, instruction: 'Delivery matches policy', tools: [{call: shop.policy}]}
`);
  const cli=(...args)=>spawnSync(process.execPath,[resolve('dist/cli.js'),...args],{cwd,encoding:'utf8',timeout:30000});
  for(const engine of ['k6','jmeter','locust','gatling']){
    for(const args of [['plan','api.yaml','--executor',engine,'--json'],['compile','api.yaml','--executor',engine,'--output',engine]]){
      const result=cli(...args);
      assert.equal(result.status,0,args.join(' ')+': '+result.stderr);
    }
  }
  assert.equal(existsSync(marker),false,'the referenced code ran during review');
  // The marker does appear once the module is really imported, so the check can fail.
  await import(join(cwd,'shop.mjs'));
  assert.equal(existsSync(marker),true);
});
