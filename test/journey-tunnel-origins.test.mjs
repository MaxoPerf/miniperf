import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {takeTunnelOrigins} from '../dist/journey/managed.js';
import {parseTunnelOrigins} from '../dist/journey/tunnels.js';

const origin='https://gateway.example:8443';
const origins={'shop-api':origin};

test('supervisor tunnel origins are canonical, bounded and consumed even on error',t=>{
  const name='MAXOPERF_TUNNEL_ORIGINS',saved=process.env[name];
  t.after(()=>{if(saved===undefined)delete process.env[name];else process.env[name]=saved;});
  function consume(raw){
    process.env[name]=raw;
    try{return takeTunnelOrigins();}
    finally{assert.equal(process.env[name],undefined);}
  }
  const names=n=>Object.fromEntries(Array.from({length:n},(_,i)=>['a'+String(i).padStart(2,'0'),origin]));
  const valid={...names(31),['z'.repeat(63)]:origin};
  assert.deepEqual(consume(JSON.stringify(valid)),valid);
  assert.deepEqual(parseTunnelOrigins({z:origin,a:origin}),{a:origin,z:origin});
  assert.equal(takeTunnelOrigins(),undefined);
  const large='https://'+'a'.repeat(2040);
  for(const raw of [
    '', 'PRIVATE', '[]','null','{}',JSON.stringify(names(33)),JSON.stringify({z:origin,a:origin}),
    JSON.stringify(origins)+' ', '{"a":"https://a.example","a":"https://b.example"}',
    JSON.stringify({a:large,b:large,c:large,d:large}),
    ...['__proto__','prototype','constructor','0abc','a.b','x'.repeat(64)].map(key=>JSON.stringify({[key]:origin})),
    ...[null,1,{},[origin],large+'a','http://localhost','https://*.example','https://EXAMPLE',
      'https://private@example','https://example:443',origin+'/',origin+'/path',origin+'?x',origin+'#y']
      .map(value=>JSON.stringify({shop:value})),
  ])assert.throws(()=>consume(raw),{message:'Invalid managed tunnel origins'});
});

async function fixture(t,secret=false){
  const root=await mkdtemp(resolve('.managed-tunnels-')),traffic=[];
  const server=createServer((req,res)=>{
    traffic.push([req.url,req.headers['x-origin'],req.headers['x-secret']]);
    res.end('ok');
  });
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const file=join(root,'shop.yaml'),manifestPath=join(root,'assignment.json');
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath};
  const env={TARGET:'assigned'},secrets=secret?{PASS:'sentinel'}:{};
  const project={execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[{use:'./outer.yaml'}]}}};
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}
  ]}));
  await writeFile(file,JSON.stringify(project));
  await writeFile(join(root,'outer.yaml'),JSON.stringify({steps:[{use:'./inner.yaml'}]}));
  await writeFile(join(root,'inner.yaml'),JSON.stringify({steps:[{request:{
    url:'http://127.0.0.1:'+server.address().port+'/${env.TARGET}',
    headers:{'X-Origin':'${tunnel.shop-api}',...(secret?{'X-Secret':'${secret.PASS}'}:{})}
  }}]}));
  await compileJourney(file,{signal:t.signal,env,secrets});
  const run=patch=>runJourney(file,{signal:t.signal,directory:join(root,'out'),assignment,frozen:true,
    env,secrets,tunnels:origins,...patch});
  return {file,root,assignment,traffic,project,run,env};
}

test('managed SDK snapshots static origins for nested flows with public and secret bindings',async t=>{
  const {run,traffic}=await fixture(t,true);
  let called=false;
  await assert.rejects(run({tunnels:{'shop-api':()=>{called=true;}}}),/managed tunnel origins/i);
  assert.equal(called,false);
  await assert.rejects(run({tunnels:undefined}),/Missing tunnel shop-api/);
  await assert.rejects(run({tunnels:{...origins,extra:origin}}),/Unused tunnel binding extra/);
  assert.deepEqual(traffic,[]);
  const tunnels={...origins};
  const pending=run({tunnels});
  tunnels['shop-api']='https://unreviewed.example';
  assert.equal((await pending).completed,1);
  assert.deepEqual(traffic,[['/assigned',origin,'sentinel']]);
});

test('managed origins alone forbid broker, runtime steps, debug and local overrides before traffic',async t=>{
  const {file,project,run,traffic,assignment}=await fixture(t);
  for(const patch of [
    {assignment:{...assignment,broker:{path:'unused',handshake:'a'.repeat(64)}}},
    {provider:{}},{trustTools:true},{debug:{}},{profile:'other'},{allowGenerated:true},{frozen:false}
  ])await assert.rejects(run(patch),/isolated frozen replay/);
  project.scenarios.shop.steps.push({ai:{mode:'runtime',action:'assert',instruction:'Check the cart'}});
  await writeFile(file,JSON.stringify(project));
  await assert.rejects(run(),/isolated frozen replay/);
  assert.deepEqual(traffic,[]);
});

test('only frozen managed journey CLI accepts tunnel origins',async t=>{
  const {root,file,traffic,assignment,env}=await fixture(t);
  const cli=(args,extra={})=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{
    cwd:root,timeout:30000,env:{...process.env,MAXOPERF_RUN_ID:assignment.runId,MAXOPERF_RUNNER_ID:assignment.runnerId,
      MAXOPERF_SCENARIO_MANIFEST:assignment.manifestPath,MAXOPERF_TUNNEL_ORIGINS:JSON.stringify(origins),...extra}
  });
  const frozen=['run',file,'--frozen'];
  for(const [args,extra] of [
    [['-n','load.yaml']], [['run',file]], [frozen,{MAXOPERF_RUN_ID:undefined,MAXOPERF_RUNNER_ID:undefined,MAXOPERF_SCENARIO_MANIFEST:undefined}],
    [[...frozen,'--tunnel','shop-api=PRIVATE']], [[...frozen,'--expose','shop-api=8080']],
    [[...frozen,'--env','TARGET']], [[...frozen,'--secret','PASS']], [[...frozen,'--trust-tools']],
    [[...frozen,'--runtime-provider','maxoperf']],
  ])await assert.rejects(cli(args,extra),error=>/tunnel origins/i.test(error.stderr));
  if(process.platform==='linux')await assert.rejects(cli(frozen,{
    MAXOPERF_RUNTIME_AI_HANDSHAKE:'a'.repeat(64),MAXOPERF_RUNTIME_AI_SOCKET:'/unused'
  }),/tunnel origins.*broker/i);
  assert.deepEqual(traffic,[]);
  const {stdout}=await cli([...frozen,'--json','--output',join(root,'out')],{MAXOPERF_PUBLIC_ENV:JSON.stringify(env)});
  assert.equal(JSON.parse(stdout).completed,1);
  assert.deepEqual(traffic,[['/assigned',origin,undefined]]);
});
