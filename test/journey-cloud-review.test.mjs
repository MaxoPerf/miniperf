// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {promisify} from 'node:util';
import {managedJourneys} from '../dist/index.js';
import {validate} from '../dist/schemas/index.js';
import {cloudCommand} from '../dist/journey/cloud.js';

const tokenEnv='MP_TEST_CLOUD_REVIEW',token='only-in-header';
const testId='tst-0123456789';
const registered={
  testId,name:'checkout',revision:'a'.repeat(64),proof:'b'.repeat(64),
  users:4,count:2,estimatedVuHours:0.1,browsers:['chromium'],
  placement:{region:'us-east-1',count:2,runnerSize:'m',maxDurationMs:90000,syncStartSeconds:30},
  publicEnv:{SITE:'https://example.test'},
  tunnelRefs:{APP:{id:'tun-0000000001',origin:'https://app.example.test'}},
  runtime:{origins:['https://example.test'],modes:['assert'],maxDecisions:3,shareEvidence:true}
};

async function fixture(t){
  const root=await mkdtemp(resolve('.cloud-review-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const previous=process.env[tokenEnv];
  process.env[tokenEnv]=token;
  t.after(()=>{if(previous===undefined)delete process.env[tokenEnv];else process.env[tokenEnv]=previous;});
  const state={requests:[],response:registered,status:200};
  const server=createServer((req,res)=>{
    state.requests.push({path:req.url,headers:req.headers,method:req.method});
    res.writeHead(state.status,{'content-type':'application/json',location:'/other'}).end(JSON.stringify(state.response));
  });
  t.after(()=>{server.closeAllConnections();server.close();});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const destination={origin:'http://127.0.0.1:'+server.address().port,account:'account-1',project:'prj-0123456789',name:registered.name};
  const scope={...destination,tokenEnv};
  const flags=Object.entries({...destination,'token-env':tokenEnv}).flatMap(([k,v])=>['--'+k,v]);
  const cli=(...extra)=>promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'cloud','review',...flags,'--test',testId,...extra
  ],{cwd:root,timeout:15000});
  const review={schemaVersion:'1.0.0',destination,test:registered};
  return {state,scope,review,flags,cli,root};
}

// feature: cliFlags/test
test('cloud review recovers the registered review for a separate launch preview without starting load',async t=>{
  const {state,scope,review,cli,root}=await fixture(t);
  const sdk=managedJourneys(scope);
  const recovered=await sdk.review(testId);
  assert.deepEqual(recovered,review);
  assert.deepEqual(sdk.preview(recovered,'launch-01'),sdk.preview(review,'launch-01'));
  for(const key of ['account','project','name','origin'])
    assert.throws(()=>sdk.preview({...review,destination:{...review.destination,[key]:'different'}},'launch-01'),/destination/);
  const preview=await cli('--json');
  const expected={...review,action:'review',apply:false,startsTest:false};
  assert.deepEqual(JSON.parse(preview.stdout),expected);
  assert.deepEqual(await readdir(root),[]);
  const output='review.json',file=resolve(root,output);
  const saved=await cli('--json','--output',output,'--apply');
  assert.deepEqual(JSON.parse(saved.stdout),{...expected,apply:true,output});
  assert.equal((await stat(file)).mode&0o777,0o600);
  state.response={...registered,revision:'c'.repeat(64)};
  await assert.rejects(cli('--output',output,'--apply'),/already exists/);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),review);
  assert.deepEqual(await readdir(root),[output]);
  assert.doesNotMatch(preview.stdout+preview.stderr+saved.stdout+saved.stderr,/only-in-header/);
  assert.equal(state.requests.length,4);
  for(const request of state.requests){
    assert.equal(request.method,'GET');
    assert.equal(request.path,'/v1/projects/prj-0123456789/miniperf/tests/'+testId+'/review');
    assert.equal(request.headers.authorization,'Bearer '+token);
    assert.equal(request.headers['x-account-id'],scope.account);
    assert.equal(request.headers['idempotency-key'],undefined);
  }
});

// integration feature: cliFlags/at cliFlags/authorize-load cliFlags/test
test('cloud review rejects invalid selectors and unrelated approval flags before sending credentials',async t=>{
  const {scope,flags,state}=await fixture(t);
  for(const args of [[],['--test','bad'],...[
    ['--apply'],['--output','review.json'],['--key','launch-01'],['--test',testId],
    ['--authorize-load'],['--at',registered.revision],['review.json']
  ].map(extra=>['--test',testId,...extra])])
    await assert.rejects(cloudCommand(['review',...flags,...args]));
  for(const invalid of ['../test',testId+'?redirect',null,[testId]])
    await assert.rejects(managedJourneys(scope).review(invalid));
  await assert.rejects(managedJourneys(scope,AbortSignal.abort()).review(testId));
  assert.deepEqual(state.requests,[]);
});

test('cloud review rejects response drift, redirects and unexpected data without publishing files or leaking diagnostics',async t=>{
  const {scope,root,state,flags}=await fixture(t);
  const sdk=managedJourneys(scope);
  const args=['review',...flags,
    '--test',testId,'--apply','--output',resolve(root,'review.json')];
  for(const patch of [{testId:'tst-1111111111'},{name:'another'},{count:1},{proof:'bad'},
    {secretRefs:{LOGIN:'sec-0000000001'}},{extra:'private-response'}]){
    state.response={...registered,...patch};
    await assert.rejects(cloudCommand(args),/review/i);
  }
  for(const status of [206,302,403,404]){
    state.status=status;
    state.response=status===206?registered:{detail:'private-response'};
    await assert.rejects(sdk.review(testId),error=>{
      assert.doesNotMatch(error.message,/only-in-header|private-response/);
      assert.match(error.message,status===403?/denied/:status===404?/404/:/cloud/i);
      return true;
    });
  }
  assert.equal(state.requests.length,10);
  assert.deepEqual(await readdir(root),[]);
});

test('the recovered review file matches its published schema and a future major is refused',async t=>{
  const {scope}=await fixture(t);
  const sdk=managedJourneys(scope);
  const recovered=await sdk.review(testId);
  assert.deepEqual(validate('cloud-review-file','1.0.0',recovered),[]);
  const future={...recovered,schemaVersion:'2.0.0'};
  assert.notDeepEqual(validate('cloud-review-file','1.0.0',future),[]);
  assert.throws(()=>sdk.preview(future,'launch-01'),/Invalid MiniPerf review/);
});

// feature: cliFlags/expiry
test('cloud share --expiry sets the lifetime of the public link and rejects an unknown one',async t=>{
  const {state,flags,root}=await fixture(t);
  const share=(...extra)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'cloud','share','d'.repeat(64),
    ...flags,'--json',...extra],{cwd:root,timeout:15000});
  assert.equal(JSON.parse((await share('--expiry','1day')).stdout).expiry,'1day');
  assert.equal(JSON.parse((await share()).stdout).expiry,'2weeks');
  await assert.rejects(share('--expiry','forever'),/Valid expiry values/);
  assert.equal(state.requests.length,0,'a preview creates no link');
});
