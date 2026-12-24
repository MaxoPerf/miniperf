// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {JtlLabelOrder,omittedReplayConnect} from '../dist/executors/jtl-label-order.js';
import {replayGauge} from '../dist/replay-concurrency.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
test('CSV JTL label choice follows report seconds, then file order within a second',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-label-order-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const header='timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect';
  for(const [name,rows,label] of [
    ['reverse',[[2020,'cart-2'],[51,'cart-1']],'cart-1'],
    ['forward',[[51,'cart-1'],[2020,'cart-2']],'cart-1'],
    ['same-second',[[220,'cart-2'],[51,'cart-1']],'cart-2'],
  ]){
    const jtl=rows.map(([t,l])=>[1700000000000+t,10,l,'200','OK','worker',true,1,1,1,0,0].join(','));
    await writeFile(join(dir,'input.jtl'),[header,...jtl,''].join('\n'));
    const config={settings:{'artifacts-dir':name},modules:{consolidator:{'generalize-labels':1}},
      execution:[{executor:'external-results-loader','data-file':'input.jtl'}]};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:20000});
    const kpis=(await readFile(join(dir,name,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    const named=kpis.filter(row=>row.outcome==='all' && row.label!=='COMBINED');
    assert.deepEqual([...new Set(named.map(row=>row.label))],[label]);
    assert.equal(named.reduce((n,r)=>n+r.count,0),2);
  }
});

test('one existing CSV file can cross the reader byte budget before its last row',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-jtl-size-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const header='timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect';
  const base=1700000000000;
  const row=(delta,label,message='OK')=>[base+delta,10,label,200,message,'worker',true,1,1,1,0,0].join(',');
  const filler=row(31,'ignore filler','x'.repeat(64000));
  for(const [chunks,label,seconds] of [[16,'cart-1',[0,2,4,8]],[17,'cart-2',[2,4,5,8]]]){
    const body=[header,row(2020,'cart-2'),row(4020,'cart-4'),row(8020,'cart-8'),...Array(chunks).fill(filler),row(51,'cart-1'),''].join('\n');
    assert.equal(Buffer.byteLength(body)>=1024*1024,chunks===17);
    await writeFile(join(dir,'input.jtl'),body);
    const config={settings:{'artifacts-dir':String(chunks)},modules:{consolidator:{'generalize-labels':1}},
      execution:[{executor:'external-results-loader','data-file':'input.jtl'}]};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:20000});
    const result=(await readFile(join(dir,String(chunks),'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    assert.deepEqual(result.filter(r=>r.label!=='COMBINED' && r.outcome==='all').map(r=>[r.timestamp-base/1000,r.label,r.count]),
      seconds.map(second=>[second,label,1]));
  }
});

test('spilled seconds retain source order, connect availability and independent raw values',async t=>{
  const queue=new JtlLabelOrder(1);t.after(()=>queue.close());
  const sample=(n,label)=>{
    const event={kind:'observation',timestamp:n,elapsedMs:10,label,[replayGauge]:{source:'reader',value:2}};
    omittedReplayConnect.add(event);return event;
  };
  const late=sample(2010,'late');
  await queue.add(2,late);late.label='raw consumer changed it';
  await queue.add(1,sample(1990,'first'));await queue.add(1,sample(1100,'second'));
  const got=[];const read=async event=>got.push([event.label,event.timestamp,omittedReplayConnect.has(event),event[replayGauge]?.value]);
  await queue.release(2,read);
  assert.deepEqual(got,[['first',1990,true,2],['second',1100,true,2]]);
  await queue.release(3,read); assert.deepEqual(got.at(-1),['late',2010,true,2]);
  await queue.close();
});

test('a later append cannot change the label of an already published report second',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-label-flush-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const header='timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect\n';
  const base=1700000000000;
  const row=(delta,label)=>[base+delta,10,label,200,'OK','worker',true,1,1,1,0,0].join(',')+'\n';
  const input=join(dir,'input.jtl'), file=join(dir,'out','maxoperf-kpis.ldjson');
  await writeFile(input,header+row(2020,'cart-2')+row(4020,'cart-4')+row(8020,'cart-8'));
  const config={settings:{'artifacts-dir':'out','check-interval':'100ms'},
    modules:{consolidator:{'generalize-labels':1,'min-buffer-len':1,'max-buffer-len':1}},
    execution:[{executor:'external-results-loader','data-file':'input.jtl',tail:true,'results-timeout':'1500ms'}]};
  await writeFile(join(dir,'run.json'),JSON.stringify(config));
  const child=promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:20000});
  t.after(()=>child.child.kill());
  child.catch(()=>{});
  async function rows(){
    let data;
    try{data=await readFile(file,'utf8');}catch(e){if(e.code==='ENOENT') return [];throw e;}
    return data.split('\n').slice(0,-1).map(s=>JSON.parse(s)).filter(r=>r.outcome==='all' && r.label!=='COMBINED')
      .map(r=>[r.timestamp-base/1000,r.label,r.count]);
  }
  let live=[];
  for(const end=Date.now()+10000;Date.now()<end && !live.length;){
    live=await rows();
    if(!live.length) await Promise.race([child.then(()=>{throw Error('Reader exited before its first interval');}),delay(25)]);
  }
  assert.deepEqual(live,[[2,'cart-2',1]]);
  await appendFile(input,row(51,'cart-1'));
  await child;
  assert.deepEqual(await rows(),[[2,'cart-2',1],[4,'cart-2',1],[5,'cart-2',1],[8,'cart-2',1]]);
});
