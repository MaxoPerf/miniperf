// tier: unit
import assert from 'node:assert/strict';
import {lutimes,mkdir,mkdtemp,readdir,readFile,rm,stat,symlink,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {replayExecutors} from '../dist/executors/replay.js';
import {replayFormats} from '../dist/executors/import-snapshot.js';
import {EventSpool} from '../dist/executors/import-spool.js';
import {countsUnmeasuredReplayConnect} from '../dist/executors/replay.js';
import {omittedReplayConnect,jtlDelivery} from '../dist/executors/jtl-label-order.js';
import {replayGauge} from '../dist/replay-concurrency.js';
import {jtlReportSecond} from '../dist/executors/jtl-consolidation.js';

const epoch=1710000000000;
const loader='external-results-loader';
const line=(label,at)=>JSON.stringify({kind:'request',label,timestampMs:epoch+at,elapsedMs:12.5,outcome:'passed',code:'200',message:'',users:2,status:200});
let spillBase=tmpdir();
const spillDirs=async(base=spillBase)=>(await readdir(base).catch(()=>[])).filter(name=>name.startsWith('miniperf-manifest-'));

// Scaled-down limits stand in for the production 100,000 / 10,000,000 events, so no native engine or big file is needed.
const original={m:process.env.MINIPERF_MANIFEST_MEMORY_EVENTS,t:process.env.MINIPERF_MANIFEST_MAX_EVENTS};
function limits(t,memory,total){
  process.env.MINIPERF_MANIFEST_MEMORY_EVENTS=String(memory);
  process.env.MINIPERF_MANIFEST_MAX_EVENTS=String(total);
  t.after(()=>{ // every call restores the module-start values, so repeated calls cannot leak
    for(const [key,value] of [['MINIPERF_MANIFEST_MEMORY_EVENTS',original.m],['MINIPERF_MANIFEST_MAX_EVENTS',original.t]])
      value===undefined?delete process.env[key]:process.env[key]=value;
  });
}

// Three workers with interleaved clocks, many equal timestamps and a per-tenant label prefix.
async function spillTo(t){
  const base=await mkdtemp(join(tmpdir(),'spill-base-'));
  const saved=process.env.MINIPERF_SPILL_DIR;
  process.env.MINIPERF_SPILL_DIR=base;
  spillBase=base;
  t.after(async()=>{
    saved===undefined?delete process.env.MINIPERF_SPILL_DIR:process.env.MINIPERF_SPILL_DIR=saved;
    spillBase=tmpdir();
    await rm(base,{recursive:true,force:true});
  });
  return base;
}

async function project(t,prefix,perWorker){
  const dir=await mkdtemp(join(tmpdir(),'manifest-spill-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'results'));
  const workers=['a','b','c'];
  for(const [index,worker] of workers.entries()){
    const rows=[];
    for(let i=0;i<perWorker;i++)rows.push(line(prefix+worker+i,((i*7+index*3)%50)*100));
    await writeFile(join(dir,'results',worker+'.jsonl'),rows.join('\n'));
  }
  await writeFile(join(dir,'results','index.json'),JSON.stringify({version:1,format:'locust-requests',
    shards:workers.map((worker,index)=>({worker,file:worker+'.jsonl',offsetMs:index*100}))}));
  return dir;
}

async function replay(t,projectDir,observe){
  const events=[];
  const context={signal:t.signal,async emit(row){events.push(row);}};
  const reader=await replayExecutors[loader].create({scenarioId:'spill-1',scenarioName:'shop',projectDir,
    scenario:{'data-file':'results/index.json','data-format':'manifest-v1'}},context);
  try{
    await reader.prepare?.(context);
    await reader.startup?.(context);
    let first=true;
    while(!await reader.check(context)){
      if(first&&observe){first=false;await observe();}
      context.signal.throwIfAborted();
    }
  }finally{
    await reader.shutdown?.(context);
    await reader.postProcess?.(context);
  }
  return events;
}
const project1=(row)=>[row.workerId,row.label,row.timestamp];

test('a manifest over the in-memory limit merges through disk in the same order as in memory',async t=>{
  const dir=await project(t,'t-',1000);
  limits(t,1_000_000,1_000_000);
  const reference=(await replay(t,dir)).map(project1);
  assert.equal(reference.length,3000);
  assert.ok(reference.every((row,i)=>i===0||reference[i-1][2]<=row[2]),'reference is sorted');
  limits(t,250,10_000);
  await spillTo(t);
  const before=await spillDirs();
  const merged=(await replay(t,dir)).map(project1);
  assert.deepEqual(merged,reference,'disk merge equals in-memory sort, ties in arrival order');
  assert.deepEqual(await spillDirs(),before,'run files are removed after the import');
});

test('the total limit still rejects before any event is published and leaves nothing on disk',async t=>{
  const dir=await project(t,'t-',1000);
  limits(t,250,2_999);
  await spillTo(t);
  const before=await spillDirs();
  await assert.rejects(()=>replay(t,dir),/Manifest exceeds 2,999 events/);
  assert.deepEqual(await spillDirs(),before);
});

test('the in-memory limit is the ceiling for aggregate readers, which cannot spill',()=>{
  const spool=new EventSpool(5,500);
  assert.equal(spool.limit,500);
  spool.spillable=false;
  assert.equal(spool.limit,5);
});

test('discovery reports both limits and a bad value is rejected',async t=>{
  limits(t,100_000,10_000_000);
  const {manifest}=replayFormats();
  assert.equal(manifest.maxEvents,10_000_000);
  assert.equal(manifest.memoryEvents,100_000);
  process.env.MINIPERF_MANIFEST_MEMORY_EVENTS='0';
  assert.throws(()=>replayFormats(),/MINIPERF_MANIFEST_MEMORY_EVENTS must be a positive integer/);
});

test('spilled events keep their private criteria metadata',async t=>{
  const spool=new EventSpool(2,100);
  t.after(()=>spool.cleanup());
  const made=(timestamp,omitted)=>{
    const event={kind:'observation',timestamp,label:'x'+timestamp};
    if(omitted)omittedReplayConnect.add(event);
    event[jtlReportSecond]=Math.floor(timestamp/1000);
    event[jtlDelivery]='raw';
    event[replayGauge]={timestamp_ms:timestamp,vus:timestamp/500};
    return event;
  };
  for(const [at,omitted] of [[3000,true],[1000,false],[2000,true],[500,false],[2500,false]])await spool.push(made(at,omitted));
  const pass=(await spool.finish())();
  const seen=[];
  for await(const event of {[Symbol.asyncIterator]:()=>pass})seen.push([event.timestamp,countsUnmeasuredReplayConnect(event),event[jtlReportSecond],event[jtlDelivery],event[replayGauge]]);
  const gauge=at=>({timestamp_ms:at,vus:at/500});
  assert.deepEqual(seen,[[500,false,0,'raw',gauge(500)],[1000,false,1,'raw',gauge(1000)],[2000,true,2,'raw',gauge(2000)],[2500,false,2,'raw',gauge(2500)],[3000,true,3,'raw',gauge(3000)]]);
});

test('tenant isolation: concurrent imports spill to distinct private directories and never see each other',async t=>{
  const [one,two]=await Promise.all([project(t,'tenant-one-',600),project(t,'tenant-two-',900)]);
  limits(t,100,10_000);
  const base=await spillTo(t);
  const before=await spillDirs();
  const modes=[];
  const observe=async()=>{
    const during=(await spillDirs()).filter(name=>!before.includes(name));
    for(const name of during){
      const path=join(base,name);
      try{ // the other import may finish and clean up between listing and stat
        modes.push((await stat(path)).mode&0o777);
        for(const file of await readdir(path))modes.push((await stat(join(path,file))).mode&0o777);
      }catch(error){if(error.code!=='ENOENT')throw error;}
    }
    return during;
  };
  const dirsSeen=new Set();
  const watch=async()=>{for(const name of await observe())dirsSeen.add(name);};
  const [a,b]=await Promise.all([replay(t,one,watch),replay(t,two,watch)]);
  assert.equal(a.length,1800);
  assert.equal(b.length,2700);
  assert.ok(a.every(row=>row.label.startsWith('tenant-one-')),'first import holds only its own events');
  assert.ok(b.every(row=>row.label.startsWith('tenant-two-')),'second import holds only its own events');
  assert.ok(dirsSeen.size>=2,'each import used its own spill directory');
  assert.ok(modes.length>0&&modes.every(mode=>(mode&0o077)===0),'spill directories and files are owner-only: '+modes.map(m=>m.toString(8)));
  assert.deepEqual(await spillDirs(),before);
});

test('spill location: MINIPERF_SPILL_DIR wins and the default is the project directory, not the OS temp directory',async t=>{
  limits(t,250,10_000);
  const dir=await project(t,'loc-',300);
  const inside=async(base)=>{
    let found;
    await replay(t,dir,async()=>{found=(await spillDirs(base)).length;});
    return found;
  };
  const base=await spillTo(t);
  assert.ok(await inside(base)>0,'runs are under MINIPERF_SPILL_DIR');
  assert.notEqual(base,tmpdir());
  delete process.env.MINIPERF_SPILL_DIR;
  const projectBase=join(dir,'.miniperf','tmp');
  assert.ok(await inside(projectBase)>0,'default is <project>/.miniperf/tmp');
  assert.equal((await stat(projectBase)).mode&0o077,0,'default base is owner-only');
  assert.notEqual(projectBase,tmpdir());
  assert.deepEqual(await spillDirs(projectBase),[]);
});

test('the formats page states 10,000,000 only for rows that spill, 100,000 for aggregate and single-file rows',async()=>{
  const {page}=await import('../scripts/import-formats.mjs');
  const rows=Object.fromEntries((await page()).split('\n').filter(l=>l.startsWith('| `')).map(l=>[l.split('`')[1],l]));
  assert.doesNotMatch(rows['miniperf-report'],/10,000,000/,'aggregate readers cannot spill');
  assert.match(rows['miniperf-report'],/100,000 events/);
  for(const format of ['junit-xml','gatling-binary','trx','newman-json']){
    assert.match(rows[format],/100,000 events per file; 10,000,000 events in a manifest/,format);
  }
  assert.match(rows['jmeter-csv'],/10,000,000 events in a manifest/);
  const text=await page();
  assert.match(text,/100,000 events in memory \(`MINIPERF_MANIFEST_MEMORY_EVENTS`\) and allow up to 10,000,000 in total \(`MINIPERF_MANIFEST_MAX_EVENTS`\)/);
});

test('crash leftovers: an old own spill directory is swept; a fresh one and a foreign name are kept',async t=>{
  limits(t,250,10_000);
  const base=await spillTo(t);
  const old=join(base,'miniperf-manifest-old'),fresh=join(base,'miniperf-manifest-fresh'),foreign=join(base,'other-old');
  for(const d of [old,fresh,foreign])await mkdir(d);
  const past=new Date(Date.now()-25*3600*1000);
  await utimes(old,past,past);await utimes(foreign,past,past);
  await replay(t,await project(t,'sw-',300));
  const left=await readdir(base);
  assert.ok(!left.includes('miniperf-manifest-old'),'old spill dir swept');
  assert.ok(left.includes('miniperf-manifest-fresh'),'fresh dir kept');
  assert.ok(left.includes('other-old'),'foreign name kept');
});

test('the default project spill directory is git-ignored without replacing an existing file',async t=>{
  limits(t,250,10_000);
  delete process.env.MINIPERF_SPILL_DIR;
  const dir=await project(t,'gi-',300);
  await replay(t,dir);
  assert.equal(await readFile(join(dir,'.miniperf','.gitignore'),'utf8'),'*\n');
  await writeFile(join(dir,'.miniperf','.gitignore'),'mine\n');
  await replay(t,dir);
  assert.equal(await readFile(join(dir,'.miniperf','.gitignore'),'utf8'),'mine\n');
});

test('crash leftovers: an old symlink with the spill prefix is never followed or removed',{skip:process.platform==='win32'},async t=>{
  limits(t,250,10_000);
  const base=await spillTo(t);
  const outside=await mkdtemp(join(tmpdir(),'sweep-outside-'));
  t.after(()=>rm(outside,{recursive:true,force:true}));
  await writeFile(join(outside,'keep'),'x');
  const link=join(base,'miniperf-manifest-link');
  await symlink(outside,link);
  const past=new Date(Date.now()-25*3600*1000);
  await utimes(outside,past,past);await lutimes(link,past,past);
  await replay(t,await project(t,'sl-',300));
  assert.ok((await readdir(base)).includes('miniperf-manifest-link'),'symlink kept');
  assert.equal(await readFile(join(outside,'keep'),'utf8'),'x');
});

test('a long import keeps its spill directory fresh so the 24 h sweep never removes it',async t=>{
  const base=await spillTo(t);
  const spool=new EventSpool(2,100,undefined);
  t.after(()=>spool.cleanup());
  const ev=n=>({timestamp:n,label:'l',success:true,elapsed:1,responseCode:'200'});
  for(let n=0;n<5;n++)await spool.push(ev(n));
  const [name]=(await readdir(base)).filter(d=>d.startsWith('miniperf-manifest-'));
  assert.ok(name,'spill directory exists');
  const dir=join(base,name),past=new Date(Date.now()-25*3600*1000);
  await utimes(dir,past,past);
  const pass=await spool.finish();
  const it=pass();
  await it.next();
  assert.ok(Date.now()-(await stat(dir)).mtimeMs<3600*1000,'merge refreshed the directory mtime');
  await (await import('../dist/executors/import-spool.js')).sweepStale(base);
  assert.ok((await readdir(base)).includes(name),'active import survives a sweep by a concurrent import');
  await it.return?.();
});
