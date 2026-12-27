// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {seleniumDataRows,seleniumFeederRun} from '../dist/executors/functional/selenium-feeders.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {MINIPERF_TEST_SELENIUM_PYTEST:pytest, MINIPERF_TEST_CHROME:chrome, MINIPERF_TEST_CHROMEDRIVER:driver} = process.env;

test('local Selenium feeders partition rows and merge variables in authored order',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-selenium-data-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'first.csv'),'"name";"which"\r\n"one";"base"\r\n"two";"base"\r\n"c;three";"base"\r\n');
  await writeFile(join(dir,'next.csv'),Buffer.from('caf\xe9\t"a,one"\nblue\t"b,two"\n','latin1'));
  const opts={projectDir:dir,searchPaths:[],functionalMode:true};
  const rows=await seleniumDataRows(['first.csv',{path:'next.csv','variable-names':'which,suffix',loop:true,delimiter:'TAB',quoted:true,encoding:'iso-8859-1'}],opts);
  assert.deepEqual(rows(0,0,2),{variables:{name:'one',which:'café',suffix:'a,one'},iteration:0});
  assert.deepEqual(rows(1,0,2),{variables:{name:'two',which:'blue',suffix:'b,two'},iteration:0});
  assert.deepEqual(rows(0,1,2),{variables:{name:'c;three',which:'café',suffix:'a,one'},iteration:1});
  assert.equal(rows(1,1,2),undefined);
  await writeFile(join(dir,'empty-cell.csv'),'name\n\n""\n');
  const emptyCell=await seleniumDataRows([{path:'empty-cell.csv',delimiter:',',quoted:true}],opts);
  assert.deepEqual(emptyCell(0,0,1).variables,{name:''});
  assert.equal(emptyCell(0,1,1),undefined);
  const looping=await seleniumDataRows(['first.csv'],{...opts,functionalMode:false});
  assert.deepEqual(looping(1,1,2).variables,{name:'one',which:'base'});
  for(const bad of [{path:'no-file'}, {path:'first.csv',loop:'false'}, {path:'first.csv',delimiter:'x,y'}, {path:'first.csv',unknown:true}])
    await assert.rejects(seleniumDataRows([bad],opts));
});

// feature: workloadKeys/data-sources
test('CSV recycle and stop-thread-at-eof decide whether rows loop',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-selenium-csv-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'a.csv'),'name\none\ntwo\n');
  const opts={projectDir:dir,searchPaths:[],functionalMode:false};
  const rows=async spec=>(await seleniumDataRows([spec],opts));
  assert.equal((await rows({path:'a.csv',recycle:true}))(0,2,1).variables.name,'one');
  assert.equal((await rows({path:'a.csv','stop-thread-at-eof':true}))(0,2,1),undefined);
  assert.equal((await rows({path:'a.csv',recycle:'False'}))(0,2,1),undefined);
  assert.equal((await rows({path:'a.csv',recycle:'True'}))(0,2,1).variables.name,'one');
  await assert.rejects(rows({path:'a.csv',recycle:1}),/Invalid Selenium CSV exhaustion option/);
  await assert.rejects(rows({path:'a.csv',recycle:true,loop:false}),/Conflicting Selenium CSV loop settings/);
  assert.equal((await rows({path:'a.csv',recycle:true,loop:true}))(0,2,1).variables.name,'one');
});

// A controllable clock and children that finish at chosen times.
async function drive(t,{concurrency,finishAt,advance}) {
  const real=Date.now;let clock=10000;
  Date.now=()=>clock;
  t.after(()=>{Date.now=real;});
  const events=[];
  const ctx={signal:new AbortController().signal,emit:async event=>{events.push(event);}};
  const run=seleniumFeederRun(undefined,{projectDir:'.',searchPaths:[],functionalMode:true,...(advance&&{advance})},{concurrency,iterations:1,holdMs:0,rampMs:0},
    async row=>{
      const id=created.push(0)-1;
      return {async check(context){
        if(clock<finishAt[id]) return false;
        await context.emit({kind:'observation',sampleKind:'transaction',timestampMs:finishAt[id]-100,label:'w'+id});
        return true;
      }};
    });
  const created=[];
  await run.prepare(ctx);await run.startup(ctx);
  const times=[...new Set(finishAt)].sort((a,b)=>a-b);
  for(const time of [10500,...times]){clock=time;if(await run.check(ctx)) break;}
  await run.shutdown(ctx);
  return events;
}

// feature: executors/selenium
test('every Selenium sample carries the users present in its own second',async t=>{
  const events=await drive(t,{concurrency:3,finishAt:[11500,12000,13000]});
  assert.deepEqual(events.map(event=>[event.label,event.concurrency,event.partitionId]),[['w0',3,'users'],['w1',2,'users'],['w2',1,'users']]);
});

// feature: executors/selenium
test('advance is told a whole second no later than the oldest running worker start',async t=>{
  const calls=[];
  await drive(t,{concurrency:2,finishAt:[11500,12000],advance:async before=>{calls.push(before);}});
  assert.ok(calls.length>=2);
  assert.ok(calls.every(value=>value%1000===0&&value<=12000));
  assert.equal(calls[0],10000);
  assert.equal(calls.at(-1),12000);
});

test('native Chrome reads a finite YAML data source once per assigned row; a missing file sends zero requests',{
  skip: !(pytest && chrome && driver) && 'requires matched Chrome and driver with Selenium pytest',timeout:180000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-selenium-data-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const visits=[],rows=[];
  let releaseFirst;
  const fourthVisited=new Promise(resolve=>{ releaseFirst=resolve; });
  let advancedWhileFirstOpen=false;
  const server=createServer(async (req,res)=>{
    if(req.url.startsWith('/visit/')) {
      visits.push(req.url);
      if(req.url==='/visit/D/four') releaseFirst(true);
      if(req.url==='/visit/A/one') {
        let timer;
        try { advancedWhileFirstOpen=await Promise.race([fourthVisited,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),50000);})]); }
        finally { clearTimeout(timer); }
      }
    }
    if(req.method==='POST') {const chunks=[];for await(const chunk of req) chunks.push(chunk);rows.push(JSON.parse(Buffer.concat(chunks).toString()));}
    res.writeHead(200,{'content-type':'text/html'}).end('<title>ok</title>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  await writeFile(join(dir,'rows.csv'),'A,one\nB,two\nC,three\nD,four\n');
  const spec = {execution:[{executor:'selenium',scenario:'data',iterations:3,concurrency:2}],
    modules:{selenium:{command:pytest,chromeBinary:chrome,driverPath:driver,headless:true,noSandbox:true}},
    settings:{'artifacts-dir':join(dir,'out'),master_publish_url:origin+'/publish',captureErrorBodies:false},
    scenarios:{data:{dataSources:[{path:'rows.csv',variableNames:'id,note',loop:false}],'generate-flow-markers':true,
      requests:[{label:'Measured',url:origin+'/visit/${id}/${note}',actions:[{type:'rawCode',param:"do_testdata_orchestration('publish', 'row', '', True)"}]}]}}};
  const config=join(dir,'run.yml');
  const {stringify}=await import('yaml');
  await writeFile(config,stringify(spec));
  await exec(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,HOME:dir},timeout:150000});
  assert.equal(advancedWhileFirstOpen,true);
  assert.ok(visits.indexOf('/visit/D/four')<visits.indexOf('/visit/C/three'));
  assert.deepEqual(visits.sort(),['/visit/A/one','/visit/B/two','/visit/C/three','/visit/D/four']);
  assert.deepEqual(rows.map(row=>row.rowIndex).sort(),[0,0,1,1]);
  assert.equal(new Set(rows.map(row=>row.sessionId)).size,4);
  const samples=(await readFile(join(dir,'out','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(samples.filter(row=>row.label==='Measured' && row.outcome==='all').reduce((n,row)=>n+row.succ,0),4);
  spec.settings['artifacts-dir']=join(dir,'invalid');
  spec.scenarios.data.dataSources=[{path:'missing.csv'}];
  await writeFile(config,stringify(spec));
  spec.execution[0].iterations=1;
  spec.execution[0].concurrency=1;
  await writeFile(config,stringify(spec));
  await exec(process.execPath,[cli,'-n',config],{cwd:dir});
  const failed=(await readFile(join(dir,'invalid','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(failed.filter(row=>row.label==='test_data' && row.outcome==='all').reduce((n,row)=>n+row.fail,0),1);
  spec.settings['artifacts-dir']=join(dir,'criterion');
  spec.reporting=[{module:'passfail',criteria:['fail>0']}];
  await writeFile(config,stringify(spec));
  await assert.rejects(exec(process.execPath,[cli,'-n',config],{cwd:dir}),error=>error.code===3);
  spec.settings.aggregator='functional-consolidator';
  spec.settings['artifacts-dir']=join(dir,'functional');
  spec.reporting.unshift({module:'final-stats','report-tests':'all','print-stacktrace':false});
  await writeFile(config,stringify(spec));
  const {stdout}=await exec(process.execPath,[cli,'-n',config],{cwd:dir});
  assert.match(stdout,/Test test_data - FAILED/);
  await writeFile(join(dir,'empty.csv'),'id,note\n');
  spec.scenarios.data.dataSources=[{path:'empty.csv',delimiter:','}];
  spec.settings.aggregator='consolidator';
  spec.settings['artifacts-dir']=join(dir,'empty');
  await writeFile(config,stringify(spec));
  await assert.rejects(exec(process.execPath,[cli,'-n',config],{cwd:dir}),error=>error.code===1);
  assert.match(await readFile(join(dir,'empty','miniperf.log'),'utf8'),/exhausted before the first/);
  assert.equal(visits.length,4);
});
