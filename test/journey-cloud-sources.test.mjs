// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {promisify} from 'node:util';

const token='only-in-header', variable='MP_TEST_CLOUD_SOURCES';
const revision='a'.repeat(64);
const sources=[
  {name:'cart',revision,sequence:3,createdAt:'2026-03-04T06:00:00.123Z'},
  {name:'help',revision:'b'.repeat(64),sequence:1,createdAt:'2026-03-04T05:00:00.000Z'},
  {name:'cart',revision:'c'.repeat(64),sequence:2,createdAt:'2026-03-04T04:00:00.000Z'},
  {name:'cart',revision,sequence:1,createdAt:'2026-03-04T03:00:00.000Z'}
];

async function fixture(t){
  const state={requests:[],response:{sources},status:200};
  const server=createServer((req,res)=>{
    state.requests.push({path:req.url,headers:req.headers,method:req.method});
    res.writeHead(state.status,{'content-type':'application/json'}).end(JSON.stringify(state.response));
  });
  t.after(()=>{server.closeAllConnections();server.close();});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const destination={origin:'http://127.0.0.1:'+server.address().port,account:'account-1',project:'prj-0123456789'};
  const scope={...destination,'token-env':variable};
  const flags=Object.entries(scope).flatMap(([k,v])=>['--'+k,v]);
  const cli=(...extra)=>promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'cloud','sources',...flags,...extra
  ],{env:{...process.env,[variable]:token},timeout:15000});
  return {state,scope,destination,flags,cli};
}

test('cloud sources lists project history newest first including repeated restored revisions',async t=>{
  const {state,destination,cli}=await fixture(t);
  const {stdout,stderr}=await cli('--json');
  assert.deepEqual(JSON.parse(stdout),{schemaVersion:'1.0.0',action:'sources',startsTest:false,destination,sources});
  const plain=await cli();
  assert.doesNotMatch(stdout+stderr+plain.stdout+plain.stderr,/only-in-header/);
  assert.equal(plain.stdout.split(revision).length-1,2);
  assert.deepEqual(plain.stdout.trim().split('\n').slice(1),sources.map(row=>
    row.createdAt+' · '+row.name+' · sequence '+row.sequence+' · '+row.revision));
  assert.equal(state.requests.length,2);
  for(const request of state.requests){
    assert.equal(request.method,'GET');
    assert.equal(request.path,'/v1/projects/prj-0123456789/miniperf/sources/revisions');
    assert.equal(request.headers.authorization,'Bearer '+token);
    assert.equal(request.headers['x-account-id'],destination.account);
    assert.equal(request.headers['idempotency-key'],undefined);
  }
  state.response={sources:[]};
  assert.deepEqual(JSON.parse((await cli('--json')).stdout).sources,[]);
});

// integration feature: cliFlags/name
test('source history rejects name selectors and write options before sending credentials',async t=>{
  const {state,scope,flags}=await fixture(t);
  const {cloudCommand}=await import('../dist/journey/cloud.js');
  const previous=process.env[variable];
  process.env[variable]=token;
  t.after(()=>{if(previous===undefined)delete process.env[variable];else process.env[variable]=previous;});
  for(const extra of [
    ['--name','cart'],['--output','here'],['--revision',revision],['--at',revision],['--apply'],
    ['--account',scope.account],['--authorize-generation'],['test.yaml']
  ]) await assert.rejects(cloudCommand(['sources',...flags,...extra]));
  const {cloudSources}=await import('../dist/journey/cloud-sources.js');
  for(const invalid of [{origin:'https://example.test/other'},{project:'../elsewhere'},
    {account:'bad account'},{'token-env':'not valid'}])
    await assert.rejects(cloudSources({...scope,...invalid}));
  await assert.rejects(cloudSources(scope,AbortSignal.abort()));
  assert.deepEqual(state.requests,[]);
});

test('project history validates the entire response and never prints credentials or raw payloads',async t=>{
  const {state,scope,cli}=await fixture(t);
  const {cloudSources}=await import('../dist/journey/cloud-sources.js');
  const previous=process.env[variable];
  process.env[variable]=token;
  t.after(()=>{if(previous===undefined)delete process.env[variable];else process.env[variable]=previous;});
  const first=sources[0];
  const rows=Array.from({length:1000},(_,i)=>({...first,sequence:1000-i}));
  state.response={sources:rows};
  assert.deepEqual(await cloudSources(scope),state.response);
  for(const response of [
    {sources:[...rows,first]},{sources,payload:'private-response'}, {sources:null}, {},
    ...[{name:'bad/path'},{revision:'abc'},{sequence:0},{sequence:1001},{sequence:1.5},
      {createdAt:'yesterday'},{payload:'private-response'}].map(fields=>({sources:[first,{...first,...fields}]}))
  ]){
    state.response=response;
    await assert.rejects(cloudSources(scope),/Invalid cloud source history/);
  }
  for(const status of [200,206,403,404]){
    state.status=status;
    state.response=status===206?{sources}:{sources:[{...first,files:{'secret.yaml':'private-response'}}]};
    await assert.rejects(cli('--json'),err=>{
      assert.equal(err.stdout,'');
      assert.doesNotMatch(err.stderr,/only-in-header|private-response|secret.yaml/);
      assert.match(err.stderr,status===403?/denied/:status===404?/404/:/cloud/i);
      return true;
    });
  }
});
