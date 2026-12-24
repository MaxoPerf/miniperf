// tier: e2e
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { XMLParser } from 'fast-xml-parser';
import { readJUnitCases } from '../dist/executors/functional/readers.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/wdio-typed',import.meta.url));
const env = process.env;
const run = promisify(execFile);
const tools = [env.MINIPERF_TEST_WDIO,env.MINIPERF_TEST_WDIO_NODE_MODULES,env.MINIPERF_TEST_CHROME,env.MINIPERF_TEST_CHROMEDRIVER];
const json = (file,obj) => writeFile(file,JSON.stringify(obj,null,2)+'\n');
async function cliRun(args,options) {
  try {return {code:0,...await run(process.execPath,[cli,...args],options)};}
  catch (error) {if (typeof error.code!=='number') throw error; return error;}
}

test('JUnit cases require a matching native WDIO attempt or an explicit failure type', () => {
  const prop = (k,v) => '<property name="miniperf.'+k+'-attempt" value="'+v+'"/>';
  const cases = [[], [prop('case','unfinished'),prop('assertion','wrong')], [prop('case','a'),prop('case','a'),prop('assertion','a')],
    [prop('case','a'),prop('assertion','a')]].map((props,i) =>
    '<testcase name="duplicate" time="0.00'+i+'"><properties>'+props.join('')+'</properties><failure message="looks like AssertionError"/></testcase>');
  cases.push('<testcase name="typed" time="0.1"><failure type="AssertionError"/></testcase>');
  const report='<testsuite>'+cases.join('')+'</testsuite>';
  assert.deepEqual(readJUnitCases(report,new Map()).map(x=>[x.elapsedMs,x.failureKind]),[[0,'unknown'],[1,'unknown'],[2,'unknown'],[3,'assertion'],[100,'assertion']]);
  assert.equal(readJUnitCases(report)[0].failureKind,'assertion');
  const seen=new Map();
  const first=readJUnitCases(report,seen), copy=readJUnitCases(report,seen);
  assert.equal(first[3].failureKind,'unknown');
  assert.equal(copy[3].failureKind,'unknown');
});

// feature: executors/wdio
test('native Chrome WDIO retains case duration and isolates typed failures for duplicate titles', {skip:!tools.every(Boolean),timeout:150000},async t => {
  const root=await mkdtemp(join(tmpdir(),'wdio-outcomes-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await cp(fixtures,join(root,'authored'),{recursive:true});
  await writeFile(join(root,'authored','config.mts'),"import {config as authored} from './wdio.conf.mjs'; export const config = authored satisfies Record<string, unknown>;");
  await symlink(env.MINIPERF_TEST_WDIO_NODE_MODULES,join(root,'node_modules'),'dir');
  const portServer=createServer();portServer.listen(0,'127.0.0.1');await once(portServer,'listening');
  const port=portServer.address().port;await new Promise(resolve=>portServer.close(resolve));
  const driver=spawn(env.MINIPERF_TEST_CHROMEDRIVER,['--port='+port],{stdio:'ignore'});
  const closed=once(driver,'exit');
  t.after(async()=>{if(driver.exitCode===null && driver.signalCode===null) driver.kill(); await closed;});
  let ready=false;
  for(let i=0;i<100 && !ready;i++) {
    try {ready=(await fetch('http://127.0.0.1:'+port+'/status')).ok;} catch {}
    if(!ready) await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(ready);
  const hits=[];
  const durations={'/pass':55,'/node':160,'/matcher':210,'/other':260};
  const server=createServer((req,res)=>{
    if(!Object.hasOwn(durations,req.url)){res.writeHead(404).end();return;}
    hits.push(req.url);setTimeout(()=>res.end('<title>'+req.url.slice(1)+'</title>'),durations[req.url]);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  for(const mode of ['complete','mixed']) {
    hits.length=0;
    const dest=join(root,mode);await mkdir(dest);
    const artifacts=join(dest,'out'), config=join(dest,'run.json');
    await json(config,{settings:{'artifacts-dir':artifacts},execution:[{executor:'wdio',scenario:{script:mode==='complete'?'../authored/wdio.conf.mjs':'../authored/config.mts'}}],modules:{wdio:{command:env.MINIPERF_TEST_WDIO}}});
    const options={cwd:dest,env:{...env,HOME:dest,CASE_DRIVER_PORT:String(port),CASE_OUTPUT:dest,CASE_GROUP:mode,CASE_ORIGIN:'http://127.0.0.1:'+server.address().port}};
    const result=await cliRun(['-n',config],options);
    const transcript=result.stdout+result.stderr;
    assert.equal(result.code,1,transcript);
    const paths=mode==='mixed'?['/pass','/node','/matcher','/other']:['/pass','/node','/matcher'];
    assert.deepEqual(hits,paths,transcript);
    const captured=await readFile(join(dest,'cases.xml'),'utf8');
    const events=(await readFile(join(dest,'authored.ndjson'),'utf8')).trim().split('\n').map(JSON.parse);
    const completed=events.filter(e=>e.hook==='afterTest');
    assert.equal(events.filter(e=>e.hook==='beforeTest').length,paths.length);
    assert.deepEqual(completed.map(e=>e.errorClass),[undefined,'AssertionError','JestAssertionError',...(mode==='mixed'?['Error']:[])]);
    assert.equal(new Set(events.filter(e=>e.event==='test:start').map(e=>e.uid)).size,paths.length);
    const suite=new XMLParser({ignoreAttributes:false,attributeNamePrefix:'@'}).parse(captured).testsuites.testsuite;
    const nativeIds=suite.testcase.map(x=>x.properties.property.find(p=>p['@name']==='authored.case')?.['@value']);
    assert.equal(new Set(nativeIds).size,paths.length);
    assert.deepEqual(nativeIds,completed.map(e=>e.nativeId));
    const native=suite.testcase.map(x=>Math.round(Number(x['@time'])*1000));
    assert.ok(suite.testcase.every(x=>x['@classname']==='authored' && x['@name']==='same title'));
    const expected=['passed','assertion','assertion',...(mode==='mixed'?['unknown']:[])];
    assert.deepEqual(readJUnitCases(captured,new Map()).map(x=>x.failureKind??x.status),expected);
    const views={};
    for(const filter of ['all','passed','failed_assertion']) {
      const selected=await cliRun(['inspect',artifacts,'--tier=transaction','--filter='+filter],options);
      assert.equal(selected.code,0,selected.stderr);
      const summary=JSON.parse(selected.stdout).summary;views[filter]=summary;
      if (mode==='mixed' && filter==='failed_assertion') {
        assert.equal(summary.selectionUnavailable,true);assert.equal(summary.p95Ms,null);continue;
      }
      const values=filter==='all'?native:filter==='passed'?native.slice(0,1):native.slice(1);
      assert.equal(summary.count,values.length);
      const histogram={};
      for(const ms of values) {
        const width=2**Math.max(0,Math.floor(Math.log2(ms))-10);
        const upper=ms-ms%width+width-1;
        histogram[upper]=(histogram[upper]??0)+1;
      }
      assert.deepEqual(summary.rtHist,histogram);
      assert.equal(summary.p95Ms,Math.max(...Object.keys(histogram).map(Number)));
    }
    const failures=paths.length-1,criteria={};
    for(const bound of [failures-1,failures]){
      const replay=join(dest,'replay-'+bound+'.json');
      await json(replay,{settings:{'artifacts-dir':join(dest,'replay-'+bound)},execution:[{executor:'external-results-loader','data-file':join(artifacts,'maxoperf-kpis.ldjson')}],
        reporting:[{module:'passfail',criteria:[{tier:'transaction',subject:'fail',condition:'>',threshold:bound,stop:false,message:'native failure bound'}]}]});
      const replayed=await cliRun(['-n',replay],options);
      assert.equal(replayed.code,bound===failures?0:3,replayed.stdout+replayed.stderr);
      criteria[bound]=replayed.code;
    }
    if(env.MINIPERF_WDIO_RECEIPT){
      const receipt=join(env.MINIPERF_WDIO_RECEIPT,mode);await mkdir(receipt,{recursive:true});
      await cp(join(dest,'cases.xml'),join(receipt,'cases.xml'));
      await cp(join(dest,'authored.ndjson'),join(receipt,'authored.ndjson'));
      await cp(join(artifacts,'maxoperf-kpis.ldjson'),join(receipt,'kpis.ldjson'));
      await json(join(receipt,'comparison.json'),{paths,nativeDurationsMs:native,expected,views,criteria,liveExit:result.code});
    }
  }
});
