// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {createBuiltinService} from '../dist/services.js';

const context={signal:new AbortController().signal};
const point=(target,values)=>({target,datapoints:values.map((v,i)=>[v,946684800+i])});
async function fixture(t, handler) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-graphite-'));
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    const closed=once(server,'close');
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(dir,{recursive:true,force:true});
  });
  return {dir,address:`127.0.0.1:${server.address().port}/graphite`};
}
test('Graphite uses repeated render targets, caches poll-time samples and logs sparse and expanded series by name',async t=>{
  const paths=[], samples=[];
  const expr='aliasByNode(workers.*.load, 1)';
  const {dir,address}=await fixture(t,(req,res)=>{
    paths.push([req.method,new URL(req.url,'http://fixture')]);
    res.end(JSON.stringify([point('empty',[null]),point('queue',[4,-2,null]),point('worker,one',[0]),point('worker-two',[])]));
  });
  const graphite={address,label:'local-graph',metrics:['queue','empty',expr],logging:true};
  const svc=createBuiltinService('monitoring',{graphite:[graphite],local:[{metrics:['disk-space']}]},{artifactsDir:dir,onMonitoring:s=>samples.push(s)});
  await svc.prepare(context); await svc.startup?.(context);
  assert.equal(paths.length,0);
  const started=Date.now()/1000;
  await svc.check(context); await svc.check(context); await svc.shutdown(context);
  assert.equal(paths.length,1);
  const [[method,url]]=paths;
  assert.equal(method,'GET');assert.equal(url.pathname,'/graphite/render');
  assert.deepEqual([...url.searchParams],[['target','queue'],['target','empty'],['target',expr],['from','-5000s'],['until','-0s'],['format','json']]);
  assert(samples.some(s=>s.metric==='disk-space'));
  const external=samples.filter(s=>s.source==='local-graph');
  assert.deepEqual(external.map(s=>[s.metric,s.value,s.unit]),[['queue',-2,'unspecified'],['worker,one',0,'unspecified'],['queue',-2,'unspecified'],['worker,one',0,'unspecified']]);
  assert(external.every(s=>s.ts===external[0].ts && s.ts>=started && s.ts<=Date.now()/1000));
  const ts=external[0].ts;
  assert.deepEqual((await readFile(join(dir,'Graphite_logs_local-graph.csv'),'utf8')).trimEnd().split(/\r?\n/),['ts,queue,empty,"'+expr+'"',ts+',-2,,']);
  assert.deepEqual((await readFile(join(dir,'Graphite_series_local-graph.csv'),'utf8')).trimEnd().split(/\r?\n/),['ts,target,value',ts+',"worker,one",0']);
});

test('failed render clears the cache, retries at next poll and omits malformed or all-null measurements',async t=>{
  const warnings=[],samples=[];let calls=0;
  const {dir,address}=await fixture(t,(_req,res)=>{
    calls++;
    if(calls===2) return res.end('unexpected private response');
    if(calls===3){res.writeHead(503);return res.end('private failure diagnostics');}
    const data=calls===4?[{datapoints:[]}]:[point('zero',[0]),point('all-null',[null])];
    res.end(JSON.stringify(data));
  });
  const svc=createBuiltinService('monitoring',{graphite:[{address,metrics:['zero','all-null'],interval:'0s'}]},{artifactsDir:dir,onMonitoring:s=>samples.push(s),warning:w=>warnings.push(w)});
  await svc.prepare(context);
  for(let i=0;i<5;i++) await svc.check(context);
  await svc.shutdown(context);
  assert.equal(calls,5);assert.equal(warnings.length,3);assert(!warnings.join(' ').includes('private'));
  assert.deepEqual(samples.map(s=>[s.source,s.metric,s.value]),Array.from({length:2},()=>[address.replaceAll('/','').replaceAll(':','_'),'zero',0]));
  assert.deepEqual(await readdir(dir),[]);
});

test('shutdown aborts a stalled render body and releases its socket', {timeout:5000}, async t=>{
  const arrived=Promise.withResolvers(),disconnected=Promise.withResolvers(),samples=[],warnings=[];
  const {dir,address}=await fixture(t,(_req,res)=>{
    res.on('close',()=>disconnected.resolve());res.write('[');arrived.resolve();
  });
  const svc=createBuiltinService('monitoring',{graphite:[{address,metrics:['cpu'],timeout:'60s'}]},{artifactsDir:dir,onMonitoring:s=>samples.push(s),warning:w=>warnings.push(w)});
  await svc.prepare(context);
  const pending=svc.check(context);
  await arrived.promise;
  await svc.shutdown(context);
  await pending;await disconnected.promise;
  assert.deepEqual(samples,[]);assert.deepEqual(warnings,[]);
});

test('normal YAML CLI polls multiple Graphite sources while a replay workload runs', {timeout:15000},async t=>{
  const seen=[];
  const {dir,address}=await fixture(t,(req,res)=>{
    const params=new URL(req.url,'http://fixture').searchParams;
    seen.push(Object.fromEntries(params));
    res.end(JSON.stringify([point(params.get('target'),[7,null])]));
  });
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n');
  const config={settings:{'artifacts-dir':join(dir,'out'),'check-interval':'50ms'},execution:[{executor:'external-results-loader','data-file':'input.jtl',delay:'1s'}],
    services:[{module:'monitoring',graphite:['first','second'].map((m,i)=>({label:m,address:'http://'+address,metrics:[m],logging:true,...(i?{interval:'3s',from:'90.9s',until:2}:{})}))}],reporting:['final-stats']};
  const path=join(dir,'test.yml');await writeFile(path,stringify(config));
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n',path],{cwd:dir,timeout:10000});
  assert.match(stdout+stderr,/Samples count: 1/);
  assert.deepEqual(seen,[{target:'first',from:'-5000s',until:'-0s',format:'json'},{target:'second',from:'-90s',until:'-2s',format:'json'}]);
  for(const name of ['first','second']){
    const csv=await readFile(join(dir,'out','Graphite_logs_'+name+'.csv'),'utf8');
    assert.match(csv,new RegExp('^ts,'+name+'\\r?\\n[\\d.]+,7\\r?\\n$'));
  }
});

test('render timeout closes a stalled body, then the next eligible poll recovers and caches the result', {timeout:6000},async t=>{
  const closed=Promise.withResolvers(),samples=[],warnings=[];
  let calls=0;
  const {dir,address}=await fixture(t,(_req,res)=>{
    if (++calls===1) {
      res.on('close',()=>closed.resolve());
      res.write('[');
    } else res.end(JSON.stringify([point('cpu',[3,1,null])]));
  });
  const svc=createBuiltinService('monitoring',{graphite:[{address,metrics:['cpu'],timeout:'1s',interval:'1s'}]},
    {artifactsDir:dir,onMonitoring:s=>samples.push(s),warning:w=>warnings.push(w)});
  await svc.prepare(context);
  try {
    await svc.check(context);await closed.promise;
    assert.equal(warnings.length,1);assert.deepEqual(samples,[]);
    await svc.check(context);await svc.check(context);
    assert.equal(calls,2);assert.deepEqual(samples.map(s=>s.value),[1,1]);
    assert.equal(samples[0].ts,samples[1].ts);
  } finally { await svc.shutdown(context); }
});

test('the final flush takes a new local and Graphite reading inside the poll interval',async t=>{
  let value=0;
  const {dir,address}=await fixture(t,(_req,res)=>res.end(JSON.stringify([point('queue',[++value])])));
  const samples=[];
  const svc=createBuiltinService('monitoring',{graphite:[{address,label:'g',metrics:['queue'],interval:'1h'}],local:[{metrics:['mem'],interval:'1h'}]},{artifactsDir:dir,onMonitoring:s=>samples.push(s)});
  await svc.prepare(context); await svc.startup?.(context);
  await svc.check(context);
  await new Promise(resolve=>setTimeout(resolve,150));
  await svc.flush(context.signal);
  await svc.shutdown(context);
  assert.deepEqual(samples.filter(s=>s.source==='g').map(s=>s.value),[1,2]);
  assert.equal(samples.filter(s=>s.metric==='mem').length,2);
});

test('a Graphite series without a final reading is a gap, not its reading from before the work ended',async t=>{
  for(const final of [
    res=>{res.writeHead(503);res.end();},
    res=>res.end(JSON.stringify([point('queue',[null])])),
    res=>res.end('[]'),
  ]){
    let calls=0;const gaps=[];
    const {dir,address}=await fixture(t,(_req,res)=>calls++?final(res):res.end(JSON.stringify([point('queue',[1])])));
    const svc=createBuiltinService('monitoring',{graphite:[{address,label:'g',metrics:['queue']}]},
      {artifactsDir:dir,onMonitoring:()=>{},onMonitoringGap:(source,metric,reason)=>gaps.push([source,metric,reason])});
    await svc.prepare(context);await svc.check(context);
    await svc.flush(context.signal);await svc.shutdown(context);
    assert.deepEqual(gaps,[['g','queue','missing']]);
  }
});
