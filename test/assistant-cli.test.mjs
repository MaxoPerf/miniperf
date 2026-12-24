// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAssistantCommand } from '../dist/assistant/cli.js';

test('assistant command previews provider payload without sending and can preview an authored file', async t => {
  const dir = await mkdtemp(join(tmpdir(),'miniperf-assistant-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'test.yml'),'execution:\n  - executor: jmeter\n    scenario: {requests: ["http://a.test"]}\n');
  let output=''; const write = s=>{output+=s};
  const code = await runAssistantCommand(['author','--endpoint','http://127.0.0.1:1234/v1','--model','model','--prompt','help','--context','token: hidden'],dir,{stdout:write,stderr:write});
  assert.equal(code,0); assert.match(output,/preview/); assert.doesNotMatch(output,/hidden/);
  output='';
  const proposal = 'execution:\n  - executor: jmeter\n    concurrency: 2\n    scenario: {requests: ["http://a.test"]}\n';
  const result = await runAssistantCommand(['author','--file','test.yml','--content',proposal],dir,{stdout:write,stderr:write});
  assert.equal(result,0); assert.match(output,/concurrency: 2/); assert.match(output,/baseDigest/);
});

test('provider context requires an explicit KPI summary and preserves unavailable legacy populations', async t => {
  const dir = await mkdtemp(join(tmpdir(),'assistant-private-results-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const row = {source_kind:'kpi',timestamp:1,scenario_id:'private-scenario',executor:'k6',label:'private-label',outcome:'all',count:2};
  const source = 'private-file.ldjson';
  await writeFile(join(dir,source),JSON.stringify(row)+'\n');
  async function command(extra) {
    let output='';
    const code = await runAssistantCommand(['diagnose','--results',source,'--endpoint','http://127.0.0.1:1/v1','--model','local','--prompt','Diagnose','--context','Authorization: Bearer private-token',...extra],dir,{stdout:text=>{output+=text;},stderr:text=>{output+=text;}});
    return {code, output};
  }
  const ordinary = await command([]);
  const last = value => JSON.parse(value.output.trim().split('\n').at(-1)).preview;
  assert.equal(ordinary.code,0);
  assert.equal(last(ordinary).request.messages[0].content,'Diagnose\n\nApproved context:\nAuthorization: [REDACTED]');
  const opted = await command(['--include-result-summary']);
  const before = last(opted);
  assert.equal(opted.code,0);
  const approvedContext = before.request.messages[0].content;
  assert.doesNotMatch(approvedContext, /private-/);
  assert.deepEqual(JSON.parse(approvedContext.split('\n').at(-1)),{samples:2,failures:null,p95Ms:null,p99Ms:null});
  await writeFile(join(dir,source),JSON.stringify({...row,count:3})+'\n');
  const stale = await command(['--include-result-summary','--send','--approve-digest',before.digest]);
  assert.equal(stale.code,1);
  assert.match(stale.output,/differs from approved preview/);
});

test('author --describe previews the project format with the description and refuses other uses', async t => {
  const dir = await mkdtemp(join(tmpdir(),'assistant-describe-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  let out='', err='';
  const io = {stdout:text=>{out+=text;},stderr:text=>{err+=text;}};
  const base = ['--endpoint','http://127.0.0.1:1234/v1','--model','model','--describe','get /orders from https://shop.example.test/a'];
  assert.equal(await runAssistantCommand(['author',...base],dir,io),0,err);
  const content = JSON.parse(out).preview.request.messages[0].content;
  assert.match(content,/MiniPerf project[\s\S]*url: TARGET\/path[\s\S]*Description: get \/orders/);
  assert.doesNotMatch(content,/shop\.example/);
  assert.equal(await runAssistantCommand(['explain',...base],dir,io),1);
  assert.equal(await runAssistantCommand(['author',...base,'--prompt','x'],dir,io),1);
  assert.match(err,/replaces --prompt/);
});

test('assistant checks for the selected credential before emitting a file diff or an agent preview', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'assistant-private-diff-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const key='fixture-only-provider-key';
  const base='scenarios:\n  main:\n    steps: [{pauseFor: 1s}]\n';
  await writeFile(join(dir,'test.yml'),base);
  const review=async(args,env)=>{
    let output='',errors='';
    const code=await runAssistantCommand(['author',...args],dir,{env,stdout:s=>{output+=s;},stderr:s=>{errors+=s;}});
    assert.equal(code,1);
    assert.ok(!output && !errors.includes(key));
    assert.match(errors,/preview contains the selected credential/);
  };
  await review(['--file','test.yml','--content',base+'# '+key+'\n','--endpoint','http://127.0.0.1:1',
    '--model','fixture','--prompt','hi','--context','copied '+key,'--api-key-env','FIXTURE_KEY'],{FIXTURE_KEY:key});
  for(const [provider,name] of [['codex','CODEX_API_KEY'],['claude','ANTHROPIC_API_KEY'],['cursor','CURSOR_API_KEY']]){
    await review(['--provider',provider,'--prompt','hi','--context','copied '+key],{[name]:key});
  }
});

test('assistant errors cannot repeat a credential from an invalid input path', async ()=>{
  const key='fixture-only-provider-key';
  let errors='';
  const code=await runAssistantCommand(['author','--file',key+'.missing.yml','--provider','codex','--prompt','hi'],
    process.cwd(),{env:{CODEX_API_KEY:key},stderr:s=>{errors+=s;}});
  assert.equal(code,1);
  assert.ok(errors && !errors.includes(key));
});

test('unexpected arguments never appear in assistant diagnostics',async()=>{
  // The parser used to print unknown arguments before resolving the selected or inherited key.
  // Neither argument order may expose a positional value or a malformed option.
  const key='fixture-only-provider-key';
  for (const [options,env] of [
    [['--api-key-env','FIXTURE_KEY'],{FIXTURE_KEY:key}],
    [['-provider','codex'],{CODEX_API_KEY:key}],
  ]) {
    for (const arg of [key,'--'+key]) for (const args of [[arg,...options],[...options,arg]]) {
      let output='',errors='';
      const code=await runAssistantCommand(['author',...args],process.cwd(),{env,stdout:s=>{output+=s;},stderr:s=>{errors+=s;}});
      assert.equal(code,1);
      assert.ok(!output && !errors.includes(key));
      assert.match(errors,/Unknown or repeated assistant option/);
    }
  }
});

test('offline BYO preview permits an unset named key while sending and plugin previews require it',async()=>{
  // A premature credential check blocked the documented review-before-setup workflow.
  // Setting the key must leave the digest intact and an unset key must still block dispatch.
  const args=['author','--mode','byo','--endpoint','https://127.0.0.1:1/v1','--model','fixture',
    '--prompt','Suggest a three-iteration checkout test','--api-key-env','MODEL_KEY'];
  async function invoke(extra=[],env={}) {
    let output='',errors='';
    const code=await runAssistantCommand([...args,...extra],process.cwd(),{env,stdout:s=>{output+=s;},stderr:s=>{errors+=s;}});
    return {code,output,errors};
  }
  const offline=await invoke();
  assert.equal(offline.code,0,offline.errors);
  const {digest}=JSON.parse(offline.output).preview;
  assert.match(digest,/^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(await invoke([],{MODEL_KEY:'fixture-only-provider-key'}),offline);
  for (const extra of [['--send','--approve-digest',digest],['--plugin','fixture','--provider','fixture:chat']]) {
    const denied=await invoke(extra);
    assert.equal(denied.code,1);
    assert.equal(denied.output,'');
    assert.match(denied.errors,/API key environment variable is not set/);
  }
});
