import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

const cli=resolve('dist/cli.js');
const run=promisify(execFile);
const columns='timeStamp,label,responseCode,elapsed,bytes,Latency,Connect,allThreads,grpThreads,Hostname,success,responseMessage';
const input=(name,scenario)=>({executor:'external-results-loader','data-file':name,scenario:{'data-file':name},'scenario-id':scenario});
test('CLI replays JTL JVM gauges across hosts, input files, labels and seconds into a real reporter',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jtl-gauges-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const peer=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const path=req.url.split('?')[0];const body=chunks.length?JSON.parse(Buffer.concat(chunks)):{};
    calls.push({path,body});
    const result=path==='/api/v4/sessions'?{result:{session:{id:3,testId:7,userId:2},master:{id:9},signature:'fixture'}}:
      path==='/submit.php'?{response_code:200}:{result:true};
    res.end(JSON.stringify(result));
  });peer.listen(0,'127.0.0.1');await once(peer,'listening');t.after(()=>new Promise(r=>peer.close(r)));
  const address='http://127.0.0.1:'+peer.address().port;
  const config={settings:{'artifacts-dir':'out'},modules:{blazemeter:{address,'data-address':address}},
    reporting:[{module:'blazemeter'}],execution:[input('first.jtl','a'),input('second.jtl','b')]};
  const go=async()=>{await writeFile(join(dir,'run.json'),JSON.stringify(config));return run(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:18000});};
  // Later readings replace the earlier absolute gauge on a JVM; grpThreads is unrelated.
  await writeFile(join(dir,'first.jtl'),columns+'\n'+[
    '1700000000100,read,200,100,10,5,0,9,71,west,true,OK',
    '1700000000300,cart,503,300,30,15,0,2,71,west,false,Unavailable',
    '1700000000200,read,200,100,10,5,0,4,71,east,true,OK',
    '1700000001100,cart,200,100,10,5,0,0,71,west,true,OK'].join('\n')+'\n');
  await writeFile(join(dir,'second.jtl'),columns+'\n1700000000100,read,200,100,10,5,0,3,71,west,true,OK\n');
  await go();assert.deepEqual(calls.map(c=>c.path),['/api/v4/sessions','/submit.php','/api/v4/sessions/3/terminate-external']);
  const all=calls[1].body.labels.find(x=>x.name==='ALL');
  assert.deepEqual(all.intervals.map(x=>[x.ts,x.n,x.na,x.failed]),[[1700000000,4,9,1],[1700000001,1,0,0]]);
  assert.equal(all.summary.failed,1);assert.equal(all.summary.hits,5);
  const kpi=(await readdir(join(dir,'out'))).find(x=>x.startsWith('maxoperf-kpi') && x.endsWith('.ldjson'));
  const rows=(await readFile(join(dir,'out',kpi),'utf8')).trim().split('\n').map(JSON.parse);
  const combined=rows.filter(x=>x.timestamp===1700000000 && x.label==='COMBINED');
  assert.equal(summarizeKpiRows(combined).concurrency,9);
  assert.equal(combined.filter(r=>r.outcome==='all').flatMap(r=>r.concurrency_partitions).length,3);
  assert.equal(calls[1].body.labels.find(x=>x.name==='cart').intervals[0].na,2);
  config.execution=[input('first.jtl','a')];
  for(const [name,header,line] of [
    ['absent',columns.replace('allThreads,',''),'1700000000000,cart,503,100,10,5,0,71,west,false,down'],
    ['missing',columns,'1700000000000,cart,503,100,10,5,0,,71,west,false,down'],
    ['unknown-host',columns,'1700000000000,cart,503,100,10,5,0,2,71,,false,down'],
    ['unknown-verdict',columns,'1700000000000,cart,503,100,10,5,0,2,71,west,,down'],
    ['malformed',columns,'1700000000000,cart,503,100,10,5,0,-1,71,west,false,down']]){
    config.settings['artifacts-dir']=name;
    await writeFile(join(dir,'first.jtl'),header+'\n'+line+'\n');
    await assert.rejects(go(),error=>error.code===1 && /complete interval metrics|known sample verdicts|Invalid JMeter allThreads/.test(error.stdout+error.stderr));
  }
  assert.equal(calls.length,3);
});

test('native JMeter CLI and a second CLI replay of its ordinary CSV send the same measured provider intervals',
  {skip:!process.env.MINIPERF_JMETER_PATH,timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jtl-native-reporter-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const reports=[];let hits=0;
  const peer=createServer(async(req,res)=>{
    if(req.url.startsWith('/work/')){hits++;res.writeHead(req.url.endsWith('503')?503:200);res.end('native');return;}
    const bytes=[];for await(const chunk of req)bytes.push(chunk);
    if(req.url.startsWith('/submit.php')){reports.push(JSON.parse(Buffer.concat(bytes)));res.end('{"response_code":200}');return;}
    if(req.url==='/api/v4/sessions'){res.end('{"result":{"session":{"id":3,"testId":7,"userId":2},"master":{"id":9},"signature":"fixture"}}');return;}
    if(req.url==='/api/v4/sessions/3/terminate-external'){res.end('{"result":true}');return;}
    res.writeHead(404).end();
  });peer.listen(0,'127.0.0.1');await once(peer,'listening');t.after(()=>new Promise(r=>peer.close(r)));
  const address='http://127.0.0.1:'+peer.address().port;
  const config={settings:{'artifacts-dir':'native',captureErrorBodies:false},modules:{blazemeter:{address,'data-address':address}},
    reporting:[{module:'blazemeter'}],execution:[{executor:'jmeter',concurrency:1,iterations:1,scenario:{
      requests:[200,503].map(code=>({label:'probe',url:address+'/work/'+code}))}}]};
  const go=async()=>{await writeFile(join(dir,'run.json'),JSON.stringify(config));await run(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:30000});};
  await go();
  const nativeDir=join(dir,'native'),sampleDir=(await readdir(nativeDir)).find(x=>x.startsWith('jmeter-'));
  const jtl=join(nativeDir,sampleDir,'samples.jtl');assert.match(await readFile(jtl,'utf8'),/^timeStamp,.*allThreads/m);
  config.execution=[input(jtl,'replay')];config.settings['artifacts-dir']='replay';await go();
  assert.equal(hits,2);assert.equal(reports.length,2);
  const projection=r=>r.labels.map(l=>({name:l.name,hits:l.summary.hits,failed:l.summary.failed,intervals:l.intervals.map(i=>
    [i.ts,i.n,i.na,i.failed,i.t.sum,i.lt.sum,i.by.sum,i.hstRt,i.rc.map(x=>[x.rc,x.n])])}));
  assert.deepEqual(projection(reports[1]),projection(reports[0]));
  for(const label of reports[0].labels) for(const interval of label.intervals) assert.match(interval.hstRt,/^HISTFA/);
  assert.equal(reports[1].labels.find(l=>l.name==='ALL').summary.failed,1);
});
