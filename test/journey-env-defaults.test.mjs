// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// Local-run defaults from MINIPERF_FROZEN and MINIPERF_RUNTIME_*; PATH is emptied where no agent may be detected. The project's
// browser is missing, so a run that passes the review gate fails at launch.
async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'mp-env-'));
  const server=createServer((req,res)=>{
    req.resume();
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:
      JSON.stringify({steps:[{click:{role:'button',name:'Buy'}}],left:[]})}}]}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(cwd,{recursive:true,force:true});});
  const endpoint='http://127.0.0.1:'+server.address().port+'/v1';
  await writeFile(join(cwd,'miniperf.yaml'),stringify({browser:{executablePath:join(cwd,'missing-chrome')},
    scenarios:{shop:{steps:[{go:'http://127.0.0.1:9/p'},{ai:'Find the purchase button on the catalog page'},
      {ai:{action:'assert',mode:'runtime',instruction:'Check confirmation'}}]}}}));
  const compile=['--compile-provider','local','--compile-model','writer','--compile-endpoint',endpoint];
  const base={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd};
  const cli=(args,env={})=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,env:{...base,...env},timeout:30000})
    .then(r=>({code:0,...r}),e=>({code:e.code,stdout:e.stdout,stderr:e.stderr}));
  return {cli,compile,endpoint};
}
const out=r=>r.stdout+r.stderr;

test('MINIPERF_FROZEN=1 and --frozen both pass the generated-action review gate; a bare run stops there',async t=>{
  const {cli,compile}=await fixture(t);
  const runtime=['--runtime-provider','local','--runtime-model','reader','--runtime-endpoint','http://127.0.0.1:9/v1'];
  assert.equal((await cli(['compile',...compile])).code,0);
  const bare=await cli(['run',...compile,...runtime]);
  assert.match(out(bare),/Review generated actions/);
  for(const [args,env] of [[[],{MINIPERF_FROZEN:'1'}],[['--frozen'],{}]]){
    const result=await cli(['run',...compile,...runtime,...args],env);
    assert.notEqual(result.code,0);
    assert.doesNotMatch(out(result),/Review generated actions/);
  }
  // Only the exact value 1 enables it.
  assert.match(out(await cli(['run',...compile,...runtime],{MINIPERF_FROZEN:'0'})),/Review generated actions/);
});

test('--runtime-provider beats MINIPERF_RUNTIME_PROVIDER and the variables supply the flags',async t=>{
  const {cli,compile}=await fixture(t);
  const only=['run','--compile-provider','local','--compile-model','writer','--compile-endpoint',compile[5]];
  // Without any runtime provider the run asks for one.
  assert.match(out(await cli(only,{PATH:''})),/Runtime AI requires/);
  // The variable alone supplies it: the unsupported provider id is now reported instead.
  const env={MINIPERF_RUNTIME_PROVIDER:'agy',MINIPERF_RUNTIME_ENDPOINT:compile[5]};
  const fromEnv=await cli(only,env);
  assert.doesNotMatch(out(fromEnv),/Runtime AI requires/);
  assert.match(out(fromEnv),/unsupported_operation/);
  // A flag wins: with a bad variable and a different flag the variable's error never appears.
  const flag=await cli([...only,'--runtime-provider','local','--runtime-model','reader'],{MINIPERF_RUNTIME_PROVIDER:'agy',MINIPERF_RUNTIME_ENDPOINT:compile[5]});
  assert.doesNotMatch(out(flag),/unsupported_operation/);
});

test('the variables are ignored with --executor',async t=>{
  const {cli}=await fixture(t);
  const env={MINIPERF_FROZEN:'1',MINIPERF_RUNTIME_PROVIDER:'claude',MINIPERF_RUNTIME_MODEL:'m',MINIPERF_RUNTIME_ENDPOINT:'http://127.0.0.1:9/v1'};
  const plain=await cli(['run','--executor','k6']);
  const withEnv=await cli(['run','--executor','k6'],env);
  assert.equal(out(withEnv),out(plain));
  assert.doesNotMatch(out(withEnv),/Unsupported --(frozen|runtime-model)/);
});

test('the variables are ignored for a managed assignment',async t=>{
  const {cli}=await fixture(t);
  const managed={MAXOPERF_RUN_ID:'run',MAXOPERF_RUNNER_ID:'runner',MAXOPERF_SCENARIO_MANIFEST:'missing.json'};
  const env={MINIPERF_FROZEN:'1',MINIPERF_RUNTIME_PROVIDER:'claude',MINIPERF_RUNTIME_MODEL:'m',MINIPERF_RUNTIME_ENDPOINT:'http://127.0.0.1:9/v1'};
  const plain=await cli(['run'],managed);
  const withEnv=await cli(['run'],{...managed,...env});
  assert.notEqual(plain.code,0);
  assert.equal(out(withEnv),out(plain));
});
