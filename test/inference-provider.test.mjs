// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {access,copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {previewInference,sendInference} from '../dist/assistant/inference-plugin.js';

const exec=promisify(execFile), root=resolve('.'), source=resolve('test/fixtures/inference-provider');
const key='opaque-fixture-key';
async function consumer(t) {
  const dir=await mkdtemp(join(tmpdir(),'inference-installed-')), project=join(dir,'consumer'), invalid=join(dir,'invalid');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(project);await mkdir(invalid);
  await writeFile(join(project,'package.json'),'{"name":"consumer","version":"1.0.0","private":true}');
  await writeFile(join(invalid,'package.json'),'{"name":"invalid-inference","version":"1.0.0","type":"module","exports":"./index.js"}');
  await writeFile(join(invalid,'index.js'),(await readFile(join(source,'index.js'),'utf8')).replace("version:'1.0',capabilities","version:'2.0',capabilities"));
  const tarballs=[];
  for (const cwd of [join(root,'packages/sdk'),root,source,invalid]) {
    const {stdout}=await exec('npm',['pack','--offline','--ignore-scripts','--json','--pack-destination',dir],{cwd});
    tarballs.push(join(dir,JSON.parse(stdout)[0].filename));
  }
  // The host lock primes tarballs but does not cache all metadata for a new consumer's ranges.
  const prepare=join(dir,'prepare');
  await mkdir(prepare);
  await copyFile(join(project,'package.json'),join(prepare,'package.json'));
  const options=['--ignore-scripts','--no-audit','--no-fund'];
  await exec('npm',['install','--prefer-offline',...options,...tarballs],{cwd:prepare});
  for (const name of ['package.json','package-lock.json']) {
    await copyFile(join(prepare,name),join(project,name));
  }
  await exec('npm',['ci','--offline',...options],{cwd:project});
  return {project,cli:join(project,'node_modules/@maxoperf/miniperf/dist/cli.js')};
}

test('installed external inference contribution requires approval, bounds context and output, and keeps proposals inert',{timeout:240000},async t=>{
  const {project,cli}=await consumer(t), calls=[];
  const server=createServer(async (req,res)=>{
    let raw='';for await(const chunk of req) raw+=chunk;
    calls.push({url:req.url,auth:req.headers.authorization,body:JSON.parse(raw)});
    if (calls.at(-1).body.model==='redirect') {res.writeHead(307,{location:'/other'}).end();return;}
    if (calls.at(-1).body.model==='quota') {res.writeHead(429).end();return;}
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:key+'\ncorrect\n'}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  // The fixture plugins are unsigned and this test is not about signing; it covers both the CLI spawns and the in-process calls.
  process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
  t.after(()=>{delete process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS;});
  const endpoint=`http://127.0.0.1:${server.address().port}/chat`, env={...process.env,INFERENCE_KEY:key};
  const command=(model,extra=[],op='author',plugin='inference-probe')=>[cli,'assistant',op,'--plugin',plugin,'--provider','probe:chat','--endpoint',endpoint,'--model',model,'--prompt','answer','--context','token: hidden-value','--api-key-env','INFERENCE_KEY',...extra];
  const run=async args=>{try {return {...await exec(process.execPath,args,{cwd:project,env}),code:0};}
    catch (e) {return {code:e.code,stdout:e.stdout,stderr:e.stderr};}};
  const preview=async args=>{const r=await run(args);assert.equal(r.code,0,r.stderr);return JSON.parse(r.stdout).preview;};
  await exec(process.execPath,[join(project,'node_modules/@maxoperf/miniperf-sdk/bin/miniperf-sdk.mjs'),'check','node_modules/inference-probe/index.js','--capabilities','assistant:inference'],{cwd:project});
  for (const op of ['author','diagnose']) {
    const args=command('fixture',[],op), p=await preview(args), before=calls.length;
    assert.equal(p.request.operation,op);assert.equal(p.request.context,'token: [REDACTED]');assert.equal(p.selection.credentialEnv,'INFERENCE_KEY');
    const rejected=await run([...args,'--send','--approve-digest','sha256:wrong']);
    assert.equal(rejected.code,1);assert.equal(calls.length,before);
    const result=await run([...args,'--send','--approve-digest',p.digest]);assert.equal(result.code,0,result.stderr);
    assert.equal(calls.length,before+1);assert.equal(calls.at(-1).url,'/chat');assert.equal(calls.at(-1).auth,'Bearer '+key);
    assert.doesNotMatch(JSON.stringify(calls.at(-1).body),/hidden-value|opaque-fixture/);
    assert.doesNotMatch(result.stdout+result.stderr,/sensitive fixture|opaque-fixture|hidden-value/);
    assert.match(result.stdout,/correct/);assert.match(result.stdout,/toolProposals.*project\.apply/);
    await assert.rejects(access(join(project,'must-stay-absent')),{code:'ENOENT'});
  }
  for(const [model,code,delta,plugin] of [['fixture','incompatible_version',0,'invalid-inference'],['refusal','refused',0],
    ['malformed','invalid_response',0],['overflow','limit_exceeded',0],['quota','rate_limited',1],['redirect','unavailable',1]]) {
    const args=command(model,[],'author',plugin), before=calls.length, p=await preview(args);
    const r=await run([...args,'--send','--approve-digest',p.digest]);
    assert.equal(r.code,1);assert.match(r.stderr,new RegExp(code));assert.equal(calls.length,before+delta);
  }
  assert.ok(calls.every(call=>call.url==='/chat'));
  const long=command('fixture');long[long.indexOf('--context')+1]='x'.repeat(17000);
  const p=await preview(long),before=calls.length;
  assert.match((await run([...long,'--send','--approve-digest',p.digest])).stderr,/limit_exceeded/);assert.equal(calls.length,before);
  for(const model of ['pending','uncooperative']) {
    if (process.platform==='win32') {
      const p=await previewInference(project,'inference-probe','probe:chat',{operation:'author',mode:'local',endpoint,model,prompt:'wait',context:''});
      const abort=new AbortController();
      await assert.rejects(sendInference(project,p,{approved:true,previewDigest:p.digest,signal:abort.signal,timeoutMs:8000,
        onText(text){if(text==='waiting\n') abort.abort();}}),{code:'cancelled'});
      continue;
    }
    const args=command(model),p=await preview(args);
    const child=spawn(process.execPath,[...args,'--send','--approve-digest',p.digest],{cwd:project,env,stdio:['ignore','pipe','pipe']});
    const closed=once(child,'close');let text='',errors='',signalled=false;
    const timer=setTimeout(()=>child.kill('SIGKILL'),15000);
    try {
      child.stdout.on('data',part=>{text+=part;if (!signalled && text.includes('waiting\n')) {signalled=true;child.kill('SIGINT');}});
      child.stderr.on('data',part=>{errors+=part;});
      const [code,signal]=await closed;
      assert.ok(signalled);assert.equal(signal,null);assert.equal(code,1);assert.match(errors,/cancelled/);
    } finally {clearTimeout(timer);if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');}
  }
  assert.equal((await readFile(join(project,'cancelled'),'utf8')).trim(),'observed');
  const stalled=await previewInference(project,'inference-probe','probe:chat',{operation:'author',mode:'local',endpoint,model:'pending',prompt:'wait',context:''});
  await assert.rejects(sendInference(project,stalled,{approved:true,previewDigest:stalled.digest,timeoutMs:40}),{code:'timeout'});
});
