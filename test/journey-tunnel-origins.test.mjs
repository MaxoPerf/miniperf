// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createServer as httpsServer} from 'node:https';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {takeTunnelOrigins} from '../dist/journey/managed.js';
import {parseTunnelOrigins} from '../dist/journey/tunnels.js';

const origin='https://gateway.example:8443';
const origins={'shop-api':origin};
const broker={path:'/unused',handshake:'a'.repeat(64)};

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

test('SDK allows reviewed public and tunnel bindings with a broker but never local overrides or secrets',async t=>{
  const {run,traffic,assignment}=await fixture(t);
  const managed={...assignment,broker};
  const replay=patch=>run({assignment:managed,...patch});
  await assert.rejects(replay({secrets:{PASS:'sentinel'}}),/Managed secrets/);
  await assert.rejects(replay({tunnels:{'shop-api':()=>assert.fail('local factory')}}),/managed tunnel origins/i);
  await assert.rejects(replay({tunnels:{...origins,extra:origin}}),/Unused tunnel binding extra/);
  await assert.rejects(replay({tunnels:undefined}),/Missing tunnel shop-api/);
  for(const patch of [
    {provider:{}},{runtimeProvider:{}},{trustTools:true},{debug:{}},{profile:'other'},{allowGenerated:true},{frozen:false}
  ]){
    await assert.rejects(run(patch),/isolated frozen replay/);
    await assert.rejects(replay(patch),/isolated frozen replay/);
  }
  assert.deepEqual(traffic,[]);
  assert.equal((await replay({})).completed,1);
  assert.deepEqual(traffic,[['/assigned',origin,undefined]]);
});

test('managed tunnels require a broker for runtime steps and forbid secrets before any request',async t=>{
  const {file,project,run,traffic,assignment}=await fixture(t);
  project.scenarios.shop.steps.push({ai:{mode:'runtime',action:'assert',instruction:'Check the cart'}});
  await writeFile(file,JSON.stringify(project));
  await assert.rejects(run(),/managed broker for runtime AI/);
  await assert.rejects(run({runtimeProvider:{decide:()=>assert.fail('local provider')}}),/isolated frozen replay/);
  await assert.rejects(run({assignment:{...assignment,broker},secrets:{PASS:'sentinel'}}),/Managed secrets/);
  assert.deepEqual(traffic,[]);
});

// feature: cliFlags/tunnel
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
  const bindings={MAXOPERF_PUBLIC_ENV:JSON.stringify(env)};
  const brokerEnv={...bindings,MAXOPERF_RUNTIME_AI_HANDSHAKE:broker.handshake,MAXOPERF_RUNTIME_AI_SOCKET:broker.path};
  if(process.platform==='linux'){
    await assert.rejects(cli(frozen,{...brokerEnv,MAXOPERF_SECRET_FD:'3'}),/secret bindings.*broker/i);
    await assert.rejects(cli(frozen,{...brokerEnv,MAXOPERF_RUNTIME_AI_HANDSHAKE:undefined}),/NOT_AUTHORIZED/);
    for(const flags of [['--tunnel','shop-api=PRIVATE'],['--env','TARGET'],['--trust-tools'],['--runtime-provider','maxoperf']])
      await assert.rejects(cli([...frozen,...flags],brokerEnv),/isolated frozen assignment/);
  }
  assert.deepEqual(traffic,[]);
  const scenarios=process.platform==='linux'?[bindings,brokerEnv]:[bindings];
  for(const [i,extra] of scenarios.entries()){
    const {stdout}=await cli([...frozen,'--json','--output',join(root,'out-'+i)],extra);
    assert.equal(JSON.parse(stdout).completed,1);
  }
  assert.deepEqual(traffic,scenarios.map(()=>['/assigned',origin,undefined]));
});

// The managed gateway takes the write, then the tunnel drops before any reply.
test('a managed tunnel lost mid-write reports the step as uncertain and is never replayed',{
  skip:process.platform!=='linux',timeout:60000,
},async t=>{
  const root=await mkdtemp(resolve('.managed-loss-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const exec=promisify(execFile);
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout','key.pem','-out','cert.pem'],{cwd:root,timeout:20000});
  const hits=[];
  const gateway=httpsServer({key:await readFile(join(root,'key.pem')),cert:await readFile(join(root,'cert.pem'))},
    (req,res)=>{hits.push(req.method+' '+req.url);res.destroy();});
  t.after(()=>{gateway.closeAllConnections();gateway.close();});
  await new Promise(done=>gateway.listen(0,'127.0.0.1',done));
  const tunnel='https://127.0.0.1:'+gateway.address().port;
  const file=join(root,'shop.yaml'),manifestPath=join(root,'assignment.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}
  ]}));
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {request:{url:'${tunnel.shop-api}/reserve',method:'POST'}},
  ]}}}));
  await compileJourney(file,{signal:t.signal});
  const failed=await exec(process.execPath,[resolve('dist/cli.js'),'run',file,'--frozen','--json','--output',join(root,'out')],{
    cwd:root,timeout:30000,env:{...process.env,NODE_EXTRA_CA_CERTS:join(root,'cert.pem'),MAXOPERF_RUN_ID:'run-1',
      MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:manifestPath,
      MAXOPERF_TUNNEL_ORIGINS:JSON.stringify({'shop-api':tunnel})},
  }).then(()=>assert.fail('the run must fail'),error=>error);
  assert.deepEqual(hits,['POST /reserve']);
  assert.match(failed.stderr,/delivery uncertain\. Check effects before retrying/);
  // What a managed run uploads: the lost step, marked uncertain, with the same advice.
  const errors=(await readFile(join(root,'out','maxoperf-errors.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual([...new Set(errors.filter(e=>e.sample_kind==='request').map(e=>[e.scenario_ref,e.step_label,e.responseCode,e.responseMessage].join('|')))],
    ['shop|Step 1|UNCERTAIN|Journey outcome uncertain. Check effects before retrying.']);
});
