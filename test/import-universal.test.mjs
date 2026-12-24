// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {replayExecutors} from '../dist/executors/replay.js';

const cli=join(import.meta.dirname,'../dist/cli.js');
const loader='external-results-loader';
const epoch=1710000000000;
const locust=(label,offset,extra='')=>JSON.stringify({kind:'request',label,timestampMs:epoch+offset,
  elapsedMs:12.5,outcome:'passed',code:'200',message:extra})+'\n';
const vegeta=(offset,path='a')=>JSON.stringify({timestamp:new Date(epoch+offset).toISOString(),
  latency:8500000,code:200,error:'',url:'https://example.test/'+path,method:'GET'})+'\n';

async function fixture(t){
  const projectDir=await mkdtemp(join(tmpdir(),'universal-import-'));
  t.after(()=>rm(projectDir,{recursive:true,force:true}));
  const save=(file,data)=>writeFile(join(projectDir,file),data);
  const warnings=[];
  async function replay(file,format,options={}){
    const events=[];
    const context={signal:t.signal,async emit(row){events.push(row);}};
    const reader=await replayExecutors[loader].create({scenarioId:'checkout-1',scenarioName:'shop',projectDir,
      warning:text=>warnings.push(text),scenario:{'data-file':file,'data-format':format},...options},context);
    try{
      while(!await reader.check(context));
    }catch(error){
      error.published=events.length;
      throw error;
    }finally{
      await reader.shutdown?.(context);
      await reader.postProcess?.(context);
    }
    return events;
  }
  return {projectDir,save,replay,warnings};
}

test('a result directory is one worker per file and skips hidden files',async t=>{
  const {projectDir,save,replay}=await fixture(t);
  await mkdir(join(projectDir,'out'));
  await save('out/east.jsonl',locust('Browse',2000));
  await save('out/west.jsonl',locust('Confirm',1000));
  await save('out/.DS_Store','ignored');
  const events=await replay('out','locust-requests');
  assert.deepEqual(events.map(e=>[e.workerId,e.label]),[['west.jsonl','Confirm'],['east.jsonl','Browse']]);
});

test('a result directory requires a format and rejects links and subdirectories',async t=>{
  const {projectDir,save,replay}=await fixture(t);
  await mkdir(join(projectDir,'out'));
  await save('outside.jsonl',locust('Secret',1));
  await save('out/a.jsonl',locust('Browse',2));
  await assert.rejects(replay('out',undefined),/requires data-format/);
  await symlink(join(projectDir,'outside.jsonl'),join(projectDir,'out/b.jsonl'));
  await assert.rejects(replay('out','locust-requests'),e=>e.published===0 && /regular files/.test(e.message));
  await rm(join(projectDir,'out/b.jsonl'));
  await mkdir(join(projectDir,'out/nested'));
  await assert.rejects(replay('out','locust-requests'),/regular files/);
  await assert.rejects(replay('../out','locust-requests'),/relative|directory/);
  await symlink(join(projectDir,'out'),join(projectDir,'linked'));
  await assert.rejects(replay('linked','locust-requests'));
});

test('retried copies and partial copies count once unless duplicates are kept',async t=>{
  const {projectDir,save,replay,warnings}=await fixture(t);
  await mkdir(join(projectDir,'out'));
  const full=locust('Browse',0)+locust('Browse',0)+locust('Confirm',5);
  await save('out/a-partial.jsonl',locust('Browse',0));
  await save('out/b.jsonl',full);
  await copyFile(join(projectDir,'out/b.jsonl'),join(projectDir,'out/c-retry.jsonl'));
  // Identical samples inside one report are real and stay.
  assert.equal((await replay('out','locust-requests')).length,3);
  assert.equal(warnings.length,2);
  assert.match(warnings.join('\n'),/a-partial\.jsonl[\s\S]*c-retry\.jsonl/);
  assert.equal((await replay('out','locust-requests',{duplicates:'keep'})).length,7);
  await assert.rejects(replay('out','locust-requests',{duplicates:'maybe'}),/duplicates/);
  await save('index.json',JSON.stringify({version:1,format:'locust-requests',shards:[
    {worker:'one',file:'out/b.jsonl'},{worker:'two',file:'out/c-retry.jsonl'}]}));
  assert.equal((await replay('index.json','manifest-v1')).length,6);
  assert.equal((await replay('index.json','manifest-v1',{duplicates:'skip'})).length,3);
  // Streamed manifest inputs are compared too.
  await save('one.csv','timeStamp,elapsed,label,success\n'+epoch+',5,a,true\n');
  await copyFile(join(projectDir,'one.csv'),join(projectDir,'two.csv'));
  await save('index.json',JSON.stringify({version:1,format:'jmeter-csv',shards:[
    {worker:'one',file:'one.csv'},{worker:'two',file:'two.csv'}]}));
  assert.equal((await replay('index.json','manifest-v1',{duplicates:'skip'})).length,1);
});

const filler='x'.repeat(60000);
const bigLocust=()=>Array.from({length:300},(_,i)=>locust('Browse',i,filler)).join('');

test('line formats above 16 MiB stream in file order',async t=>{
  const {save,replay}=await fixture(t);
  const data=bigLocust();
  assert.ok(Buffer.byteLength(data)>16*1024*1024);
  await save('big.jsonl',data);
  const events=await replay('big.jsonl','locust-requests');
  assert.equal(events.length,300);
  assert.equal(events[299].timestamp,epoch+299);
  await save('big.jsonl',data+'{"broken"\n');
  await assert.rejects(replay('big.jsonl','locust-requests'),e=>e.published===0 && /line/.test(e.message));
  await save('big.json',(' '.repeat(60000)+'\n').repeat(300)+vegeta(1)+vegeta(2).trim());
  assert.equal((await replay('big.json','vegeta-json')).length,2);
  await save('big.log','Test, Start time (ms since Epoch), Test time, Errors\n'+
    Array.from({length:300},()=>'1, '+epoch+', 5, 0'+' '.repeat(60000)+'\n').join(''));
  assert.equal((await replay('big.log','grinder-log')).length,300);
});

async function plugin(projectDir,body){
  const pkg=join(projectDir,'node_modules','reader-plugin');
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'reader-plugin',version:'1.0.0',type:'module',main:'entry.js'}));
  await writeFile(join(pkg,'entry.js'),`
    import {createReadStream} from 'node:fs';
    import {createInterface} from 'node:readline';
    const reader={create(config){return {async check(ctx){
      for await(const line of createInterface({input:createReadStream(config['data-file'])})){${body}}
      return true;
    }}}};
    export default {manifest:{id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
      hooks:[],sampleKinds:['observation'],controls:[],capabilities:[]},contributions:{readers:{csv:reader}}};
  `);
}

async function run(projectDir,format){
  await writeFile(join(projectDir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'results',plugins:['reader-plugin'],pluginTrust:{allowUnsigned:true}},
    execution:[{executor:loader,'data-file':'custom.txt','data-format':format,scenario:{}}]}));
  return promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:projectDir,timeout:20000});
}

// feature: pluginContributions/readers
test('an installed reader plugin imports its own format with host-owned identity',async t=>{
  const {projectDir,save}=await fixture(t);
  await save('custom.txt','Browse 5\nConfirm 7\n');
  await plugin(projectDir,`const [label,ms]=line.split(' ');
    await ctx.emit({kind:'observation',timestamp:${epoch},label,elapsedMs:Number(ms),outcome:'passed',executor:'spoofed'});`);
  const {stdout,stderr}=await run(projectDir,'acme:csv');
  assert.match(stdout+stderr,/Completed · 2 samples/);
  const kpis=await readFile(join(projectDir,'results/maxoperf-kpis.ldjson'),'utf8');
  assert.match(kpis,/"label":"Confirm"/);
  assert.doesNotMatch(kpis,/spoofed/);
  await assert.rejects(run(projectDir,'acme:absent'),e=>/No reader registered/.test(e.stdout+e.stderr));
});

test('a reader plugin cannot publish malformed or empty results',async t=>{
  const {projectDir,save}=await fixture(t);
  await save('custom.txt','Browse 5\n');
  await plugin(projectDir,`await ctx.emit({kind:'observation',timestamp:NaN,label:'a',elapsedMs:1,outcome:'passed'});`);
  await assert.rejects(run(projectDir,'acme:csv'),e=>e.code===1 && /invalid observation/i.test(e.stdout+e.stderr));
  await plugin(projectDir,'');
  await assert.rejects(run(projectDir,'acme:csv'),e=>e.code===1 && /no measurements/i.test(e.stdout+e.stderr));
});

test('the CLI imports a result directory and reports skipped retries',async t=>{
  const {projectDir,save}=await fixture(t);
  await mkdir(join(projectDir,'out'));
  await save('out/a.jsonl',locust('Browse',1000));
  await save('out/b.jsonl',locust('Browse',1000));
  await save('run.yaml',`settings: {artifactsDir: merged}
execution:
  - executor: ${loader}
    dataFormat: locust-requests
    dataFile: out
`);
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[cli,'-n','run.yaml'],{cwd:projectDir,timeout:20000});
  assert.match(stdout+stderr,/Skipped worker b\.jsonl/);
  assert.match(stdout+stderr,/Completed · 1 samples/);
});
