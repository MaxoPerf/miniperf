// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {parse} from 'yaml';
import {recompileApiIntent} from '../dist/journey/api-intent.js';

const intent=(id,path)=>`      - id: ${id}
        ai: {action: request, instruction: "GET https://example.org/${path} and expect 200"}
`;
const yaml=(...steps)=>`version: 1
execution:
  - {executor: http, scenario: s}
scenarios:
  s:
    steps:
${steps.join('')}`;
const source=yaml(intent('a','a'),intent('b','b'),`      - id: mine
        request: {url: 'https://example.org/mine', status: 200, headers: {x-edited: yes}}
`);
function counting(){
  const asked=[];
  return {asked,compile:async instruction=>{
    asked.push(instruction);
    const [,method,url,status]=/^(\S+) (\S+) and expect (\d+)$/.exec(instruction);
    return [{request:{method,url,status:Number(status),followRedirects:false}}];
  }};
}

test('recompile calls the provider only for invalidated steps and keeps user edits',async()=>{
  const first=counting();
  const initial=await recompileApiIntent(source,first);
  assert.deepEqual(initial.compiled,['a','b']);
  assert.equal(first.asked.length,2);
  const edited=source.replace('/b and','/b2 and');
  const second=counting();
  const next=await recompileApiIntent(edited,second,{lock:initial.lock});
  assert.deepEqual(next.compiled,['b']);
  assert.deepEqual(next.reused,['a']);
  assert.equal(second.asked.length,1);
  assert.match(next.yaml,/x-edited/,'the hand-written step survives');
  assert.notEqual(next.lock.steps.b.hash,initial.lock.steps.b.hash);
  assert.equal(next.lock.steps.a.hash,initial.lock.steps.a.hash);
});

test('--only recompiles exactly the named steps and rejects unknown ones',async()=>{
  const {lock}=await recompileApiIntent(source,counting());
  const provider=counting();
  const result=await recompileApiIntent(source,provider,{lock,only:['a']});
  assert.deepEqual(result.compiled,['a']);
  assert.equal(provider.asked.length,1);
  await assert.rejects(recompileApiIntent(source,provider,{lock,only:['nope']}),/Unknown step to recompile: nope/);
});

test('frozen replay makes zero provider calls and refuses stale locks',async()=>{
  const {lock}=await recompileApiIntent(source,counting());
  const provider=counting();
  const replay=await recompileApiIntent(source,provider,{lock,frozen:true});
  assert.equal(provider.asked.length,0);
  assert.deepEqual(replay.compiled,[]);
  await assert.rejects(recompileApiIntent(source.replace('/a and','/z and'),provider,{lock,frozen:true}),/a is missing or changed\. No provider was called/);
  await assert.rejects(recompileApiIntent(source,provider,{frozen:true}),/No provider was called/);
  assert.equal(provider.asked.length,0);
});

// feature: cliFlags/only
test('compile --only and --frozen use the lock beside the project',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'recompile-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'p.yaml'),source);
  let calls=0;
  const server=createServer(async(req,res)=>{
    let text='';
    for await(const chunk of req)text+=chunk;
    calls++;
    const instruction=JSON.stringify(JSON.parse(text)).match(/(GET https:\/\/example\.org\/\w+) and expect 200/)[1].split(' ');
    const content=JSON.stringify({steps:[{request:{method:'GET',url:instruction[1],status:200,followRedirects:false}}]});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider=['--compile-provider','local','--compile-model','m','--compile-endpoint','http://127.0.0.1:'+server.address().port+'/v1'];
  const run=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,timeout:30000});
  await run('compile','p.yaml','--executor','k6','--output','one',...provider);
  assert.equal(calls,2);
  const lock=JSON.parse(await readFile(join(dir,'p.intent-lock.json'),'utf8'));
  assert.deepEqual(Object.keys(lock.steps),['a','b']);
  await run('compile','p.yaml','--executor','k6','--output','two','--only','b',...provider);
  assert.equal(calls,3);
  await run('compile','p.yaml','--executor','k6','--output','three','--frozen');
  assert.equal(calls,3,'frozen replay never contacts the provider');
  assert.deepEqual(parse(await readFile(join(dir,'three','reviewed.yaml'),'utf8')).scenarios.s.steps.length,3);
  await assert.rejects(run('compile','p.yaml','--executor','k6','--output','four','--only','zz',...provider),/Unknown step to recompile: zz/);
  await assert.rejects(run('plan','p.yaml','--only','a'),/Use --only with compile --executor/);
});
