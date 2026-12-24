// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {runJourney,planJourney} from '@maxoperf/miniperf';
import {parseProject} from '../dist/journey/project.js';
import {parsePacing,createPacer} from '../dist/journey/pacing.js';
import {checkCompatibility,validate,inferVersion,catalog} from '../dist/schemas/index.js';

const row={executor:'http',scenario:'shop',concurrency:5,rampUp:'600ms',rampWorkers:2,iterations:3,duration:'600ms'};
const input=(execution=row,steps=[{request:{url:'https://example.test'}}])=>({
  version:1,execution:[execution],scenarios:{shop:{steps}},
});
const parse=value=>parseProject(JSON.stringify(value),'demo.yaml').plans[0].pacing;
const id='journey-project',version='1.16.0';

test('independent HTTP ramps have one canonical schedule and leave previous projects unchanged',()=>{
  const {rampWorkers,rampUp,...rest}=row;
  const camel=input(),kebab=input({...rest,'ramp-workers':rampWorkers,'ramp-up':rampUp});
  for(const value of [camel,kebab]){
    assert.equal(inferVersion(id,value),version);
    assert.deepEqual(validate(id,version,value),[]);
    assert.ok(validate(id,'1.15.0',value).length);
    assert.deepEqual(parse(value),{rampWorkers:2,rampMs:600,iterations:3,durationMs:600,arrivalRate:null});
  }
  assert.equal(parse(input({...rest,rampUp})).rampWorkers,undefined);
  assert.equal(inferVersion(id,input({...rest,rampUp},[{request:{url:'https://example.test',headers:{rampWorkers:'x'}}}])),'1.3.0');
  assert.equal(parse(input({...row,duration:undefined,iterations:undefined,holdFor:'1s'})).durationMs,1600);
  assert.equal(parse(input({...row,duration:undefined})).durationMs,null);
  const old=catalog.find(e=>e.id===id&&e.version==='1.15.0').schema;
  const next=structuredClone(catalog.find(e=>e.id===id&&e.version===version).schema);
  next.$defs.execution.allOf.push({not:{required:['duration']}});
  assert.ok(checkCompatibility(old,next,'1.15.0',version,'Unsafe guard').length);
});

test('reject conflicting spellings, invalid counts and incompatible schedules during planning',()=>{
  for(const bad of [{'ramp-workers':2},{rampUp:undefined},{executor:'journey'},{executor:'browser'},
    {driver:'native'},{driver:'k6'},{arrivalRate:2},{'arrival-rate':2},{initialConcurrency:1,iterations:undefined},
    ...[0,-1,'2',2.5,null,6].map(rampWorkers=>({rampWorkers}))]){
    const value=input({...row,...bad});
    assert.throws(()=>parse(value),/rampWorkers|driver/i);
    if(bad.rampWorkers!==6)assert.ok(validate(id,version,value).length,JSON.stringify(bad));
  }
  assert.throws(()=>parse(input({...row,rampUp:0})),/rampWorkers/);
  const matrix=input();
  matrix.scenarios.shop.browsers=['firefox','chrome'];
  assert.throws(()=>parse(matrix),/rampWorkers/);
  assert.throws(()=>parse({...input(),browser:'chrome'}),/rampWorkers/);
  assert.throws(()=>parseProject(JSON.stringify(input()),'demo.yaml',undefined,['firefox']),/rampWorkers/);
  assert.throws(()=>parse(input(row,[{request:{url:'https://example.test',cookieTransfer:'both'}}])),/rampWorkers/);
  assert.throws(()=>parse(input(row,[{go:'https://example.test'}])),/rampWorkers/);
});

test('first admission survives late timers only for independent ramps and never permits a late repeat',async()=>{
  const signal=new AbortController().signal;
  const schedule={...row,rampUp:'10ms',duration:'10ms'};
  const independent=createPacer(parsePacing(schedule),5,signal);
  const normal=createPacer(parsePacing({...schedule,rampWorkers:undefined}),5,signal);
  await delay(25);
  assert.equal(await independent.admit(4,1),true);
  assert.equal(await independent.admit(4,2),false);
  assert.equal(await normal.admit(4,1),false);
  assert.equal(independent.snapshot().admitted,1);
});

test('a pause through expiry, drain or abort wins over the first pass',async()=>{
  for(const action of ['pause','drain','abort']){
    const parent=new AbortController(),drain=new AbortController();
    const pacer=createPacer(parsePacing({...row,rampUp:'100ms',duration:'100ms'}),5,parent.signal,drain.signal);
    if(action==='pause')assert.equal(pacer.control.apply({kind:'pause'},parent.signal).status,'applied');
    const pending=pacer.admit(4,1);
    if(action==='abort'){
      parent.abort();
      await assert.rejects(pending,{name:'AbortError'});
    }else{
      if(action==='drain')drain.abort();
      assert.equal(await pending,false);
    }
    assert.equal(pacer.snapshot().admitted,0);
    pacer.dispose();
  }
});

test('uneven worker groups have independent starts and the same ramp offsets in local and striped execution',async t=>{
  // Freeze the pacer clock to inspect eligibility at exact sub-second boundaries.
  // Abort blocked waits immediately instead of relying on the host timer precision.
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const settings=parsePacing({...row,rampUp:'6s',duration:'6s'});
  for(const [globalIndex,offset] of [0,0,2000,3000,4000].entries()){
    const first=globalIndex%2;
    for(const striped of [false,true]){
      now=0;
      const drain=new AbortController();
      const p=createPacer(settings,striped?Math.ceil((5-first)/2):5,t.signal,drain.signal,
        striped?{first,stride:2,total:5,start:0}:undefined);
      const index=striped?Math.floor(globalIndex/2):globalIndex;
      if(offset){
        now=offset-1000;
        const early=p.admit(index,1);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(p.snapshot().waiting,1);
        now=offset;
        drain.abort();
        assert.equal(await early,false);
      }
      now=0;
      const fresh=createPacer(settings,striped?Math.ceil((5-first)/2):5,t.signal,undefined,
        striped?{first,stride:2,total:5,start:0}:undefined);
      now=offset;
      const ready=fresh.admit(index,1);
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(fresh.snapshot().admitted,1);
      assert.equal(await ready,true);
      assert.equal(await fresh.admit(index,2),true);
      assert.equal(await fresh.admit(index,3),true);
      assert.equal(await fresh.admit(index,4),false);
    }
  }
});

test('local and frozen HTTP workers run the same first passes and reject placement changes before traffic',{timeout:20000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ramped-journey-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    setTimeout(()=>res.end('ok'),350);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(dir,'miniperf.yaml'),manifestPath=join(dir,'manifest.json');
  const url='http://127.0.0.1:'+server.address().port+'/'+'$'+'{user.id}';
  await writeFile(file,JSON.stringify(input({...row,rampUp:'300ms',duration:'300ms'},[{request:{url}}])));
  const [planned]=planJourney(file);
  assert.equal(planned.rampWorkers,2);
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,signal:t.signal});
  assert.match((await cli('plan')).stdout,/2 workers/);
  const archive=join(dir,'frozen.json');
  const {revision}=JSON.parse((await cli('project','pack','--json')).stdout);
  await cli('project','pack','--output',archive,'--revision',revision);
  const report=JSON.parse((await cli('project','inspect',archive,'--frozen','--json')).stdout);
  assert.equal(report.plan.executions[0].rampWorkers,2);
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{
    executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000',
  }]}));
  const options={signal:t.signal,frozen:true,directory:join(dir,'local')};
  const assignment={manifestPath,runId:'run-1',runnerId:'worker-1'};
  for(const partition of [undefined,{index:0,count:3}])
    await assert.rejects(runJourney(file,{...options,assignment:{...assignment,partition,releasedAtUnixMs:Date.now()}}),/rampWorkers/);
  await assert.rejects(runJourney(file,{...options,assignment:{...assignment,partition:{index:0,count:2},
    releasedAtUnixMs:Date.now()-1000}}),/release window/);
  assert.deepEqual(hits,[]);
  assert.equal((await runJourney(file,options)).completed,5);
  assert.deepEqual(hits.splice(0).sort(),['/1','/2','/3','/4','/5']);
  const releasedAtUnixMs=Date.now()+150;
  const reports=await Promise.all([0,1].map(index=>runJourney(file,{
    ...options,directory:join(dir,'part'+index),
    assignment:{...assignment,runnerId:'worker-'+index,partition:{index,count:2},releasedAtUnixMs},
  })));
  assert.deepEqual(reports.map(r=>r.completed),[3,2]);
  assert.deepEqual(hits.sort(),['/1','/2','/3','/4','/5']);
});
