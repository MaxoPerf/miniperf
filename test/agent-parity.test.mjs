import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {catalog,inspectServer} from '../scripts/agent-tools.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=file=>readFile(join(root,file),'utf8');

test('discovery, packaged reference, operator instructions and client tests cover the same tools',async()=>{
  const {names,text}=await catalog();
  const skill=await read('agent-skill/SKILL.md');
  const meta=parse(skill.split('---')[1]);
  assert.equal(meta.name,'miniperf');
  assert.ok(meta.description.trim());
  assert.ok(skill.includes('](references/tools.md)'));
  assert.ok(await read('agent-skill/references/tools.md')===text,
    'MCP discovery changed. Run npm run docs:tools after building and review permissions and contracts.');
  for(const name of names)assert.ok(skill.includes('`'+name+'`'),'Add operator guidance for '+name);
});

test('CI requires the real client suites and includes docs and tests in parity review',async()=>{
  const workflow=parse(await read('.github/workflows/native.yml'));
  assert.ok(workflow.jobs['selected-native'].steps.some(step=>step.run==='npm run test:mcp'));
  const scripts=JSON.parse(await read('package.json')).scripts;
  assert.match(scripts['test:mcp'],/require-all-tests.mjs test\/qualify-mcp.mjs/);
  const review=parse(await read('.github/workflows/feature-parity.yml')).on.pull_request;
  assert.equal(review.paths,undefined);
  assert.equal(review['paths-ignore'],undefined);
  assert.ok(review.types.includes('edited')&&review.types.includes('ready_for_review'));
});

test('default MCP serves trusted installed guidance and validates the documented example offline',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'miniperf-guidance-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  await writeFile(join(workspace,'SKILL.md'),'fixture, never serve this');
  await inspectServer(workspace,[],async client=>{
    const resources=(await client.listResources()).resources;
    for(const [name,file] of [['skill','SKILL.md'],['tools','references/tools.md']]){
      const uri='miniperf://'+name;
      assert.ok(resources.some(r=>r.uri===uri));
      const {contents}=await client.readResource({uri});
      assert.deepEqual(contents,[{uri,mimeType:'text/markdown',text:await read('agent-skill/'+file)}]);
    }
    const names=(await client.listTools()).tools.map(t=>t.name);
    for(const name of ['run_start','cloud_preview','cloud_apply','flow_pin','journey_ai_debug_start'])assert.ok(!names.includes(name));
  });
  await inspectServer(root,[],async client=>{
    const validate=path=>client.callTool({name:'project_validate',arguments:{path}});
    const example=await validate('examples/journey/miniperf.yaml');
    assert.equal(JSON.parse(example.content[0].text).valid,true,example.content[0].text);
    const resized=JSON.parse((await validate('examples/journey/resize.yaml')).content[0].text);
    assert.equal(resized.valid,true);
    assert.equal(resized.plan.scenarios[0].initialConcurrency,2);
    assert.equal(resized.plan.scenarios[0].concurrency,4);
    assert.equal((await validate('missing-example.yaml')).isError,true);
  });
});

test('contributor entry points route feature work to the same parity rules',async()=>{
  for(const file of ['GEMINI.md','CLAUDE.md','.cursor/rules/feature-parity.mdc']){
    const source=await read(file);
    for(const target of ['AGENTS.md','CONTRIBUTING.md'])assert.ok(source.includes(target),file+' must load '+target);
    if(file.endsWith('.mdc'))assert.match(source,/^alwaysApply: true$/m);
  }
  for(const file of ['AGENTS.md','CONTRIBUTING.md','.github/pull_request_template.md']){
    const source=await read(file);
    for(const item of [/MCP/,/agent skill|operator skill/i,/SDK/,/CLI/,/TUI|terminal UI/,/YAML/,/AI provider/i,/managed/i,/check:parity/])
      assert.match(source,item,file+' must cover '+item);
  }
});

test('review requires per-interface evidence and flags unverified, omitted or duplicated rows',async()=>{
  const {incomplete}=await import('../scripts/ci/check-feature-evidence.mjs');
  const template=await read('.github/pull_request_template.md');
  const labels=incomplete(template,'');
  assert.ok(labels.includes('Local MCP and assistant'));
  assert.ok(labels.includes('Regression and integration tests'));
  assert.deepEqual(incomplete(template,template),labels);
  const completed=labels.map(label=>'| '+label+' | verified unchanged | fixture passed and invalid input refused |');
  const body=completed.join('\n');
  assert.deepEqual(incomplete(template,body),[]);
  for(const example of [body.replace('verified unchanged','unverified'),
    body.replace('fixture passed and invalid input refused','<!-- placeholder -->'),
    completed.slice(1).join('\n'),body+'\n'+completed[0]]){
    assert.deepEqual(incomplete(template,example),[labels[0]]);
  }
});
