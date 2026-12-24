// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const pack=`import {appendFileSync} from 'node:fs';
const log=line=>appendFileSync('calls',line+'\\n');
const phases=name=>Object.fromEntries(['prepare','startup','shutdown','postProcess'].map(phase=>[phase,()=>log(name+' '+phase)]));
const totals={};
export default {
  manifest:{id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',hooks:[],sampleKinds:['case'],controls:[],capabilities:[],
    configSchema:{type:'object',properties:{count:{type:'integer',minimum:1},region:{enum:['north','south']},fail:{type:'boolean'},class:{},lines:{}}}},
  contributions:{
    executors:{cases:{create:({count=1,fail,scenarioId,scenario})=>({...phases('executor'),async check(ctx){
      for(let i=0;i<count;i++)await ctx.emit({kind:'observation',timestamp:Date.now(),timestampMs:Date.now(),scenarioId,executor:'acme:cases',label:scenario.name+' '+i,sampleKind:'transaction',
        elapsedMs:10,...(fail?{outcome:'failed_assertion',error:{code:'CASE',message:'wrong total'}}:{outcome:'passed'})});
      return true;}})}},
    provisioners:{host:{create:({plan,config})=>({...phases('provisioner '+(config.modules?.['acme:host']?.region??'any')),async check(ctx){
      log('hosts '+plan.executions.length);
      await ctx.emit({kind:'observation',timestamp:Date.now(),timestampMs:Date.now(),scenarioId:'cart',executor:'acme:host',label:'hosted',sampleKind:'transaction',outcome:'passed',elapsedMs:5});
      return true;}})}},
    services:{side:{create:()=>({...phases('service'),check:()=>false})}},
    listeners:{tap:{create:()=>({onSample:s=>log('listener '+s.label)})}},
    aggregators:{sum:{create:()=>({onSample:s=>{totals[s.outcome]=(totals[s.outcome]??0)+1;},shutdown:()=>log('aggregator '+JSON.stringify(totals))})}},
    readers:{lines:{create:config=>({async check(ctx){
      log('reader '+Object.keys(config).filter(key=>key==='data-file'));
      await ctx.emit({kind:'observation',timestamp:Date.now(),label:'read',sampleKind:'transaction',outcome:'passed',elapsedMs:7});
      return true;}})}},
    reporters:{out:{onSample:s=>log('reporter '+s.label),flush(){log('flush');if(process.env.BREAK_FLUSH)throw Error('disk full');}}},
  }};`;

/** Runs the command on one configuration. Returns the exit code, the output, the plugin calls and the saved request counts. */
async function run(t,config,{args=[],env={}}={}) {
  const cwd=await mkdtemp(join(tmpdir(),'plugin-run-')),folder=join(cwd,'node_modules/acme-pack');
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(folder,{recursive:true});
  await writeFile(join(cwd,'package.json'),'{"private":true}');
  await writeFile(join(cwd,'log.txt'),'line\n');
  await writeFile(join(folder,'package.json'),JSON.stringify({name:'acme-pack',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(folder,'index.js'),pack);
  await writeFile(join(cwd,'run.json'),JSON.stringify({...config,settings:{'artifacts-dir':'out',plugins:['acme-pack'],...config.settings}}));
  const {code,text}=await new Promise(done=>execFile(process.execPath,[resolve('dist/cli.js'),'-n','run.json','--allow-unsigned-plugin',...args],
    {cwd,timeout:30000,env:{...process.env,HOME:cwd,...env}},(error,stdout,stderr)=>done({code:error?error.code:0,text:stdout+stderr})));
  const lines=async name=>(await readFile(join(cwd,name),'utf8').catch(()=>'')).split('\n').filter(Boolean);
  const saved={};
  for(const row of (await lines('out/maxoperf-kpis.ldjson')).map(line=>JSON.parse(line)))
    if(row.outcome==='all'&&row.label!=='COMBINED')saved[row.label]=(saved[row.label]??0)+row.count;
  return {code,text,saved,calls:await lines('calls')};
}
const cases=(settings={})=>[{executor:'acme:cases',scenario:'cart',...settings}];
const scenarios={cart:{name:'case'}};

// feature: pluginContributions/executors
test('an executor of a plugin runs the workload, and its failures reach the exit code',async t=>{
  const passed=await run(t,{execution:cases({count:3}),scenarios});
  assert.equal(passed.code,0,passed.text);
  assert.deepEqual(passed.saved,{'case 0':1,'case 1':1,'case 2':1});
  assert.deepEqual(passed.calls,['executor prepare','executor startup','executor shutdown','executor postProcess']);
  const failed=await run(t,{execution:cases({fail:true}),scenarios,reporting:[{module:'passfail',criteria:['fail>0%']}]});
  assert.equal(failed.code,3,failed.text);
  const refused=await run(t,{execution:cases({count:0}),scenarios});
  assert.equal(refused.code,1,refused.text);
  assert.match(refused.text,/Invalid configuration for acme:cases[^\n]*\/count must be >= 1/);
  assert.deepEqual(refused.calls,[]);
});

// feature: pluginContributions/provisioners
test('a provisioner of a plugin takes the place of the local executors',async t=>{
  const config=region=>({provisioning:'acme:host',modules:{'acme:host':{region}},execution:cases(),scenarios});
  const hosted=await run(t,config('north'));
  assert.equal(hosted.code,0,hosted.text);
  assert.deepEqual(hosted.saved,{hosted:1});
  assert.deepEqual(hosted.calls,['provisioner north prepare','provisioner north startup','hosts 1','provisioner north shutdown','provisioner north postProcess']);
  const refused=await run(t,config('west'));
  assert.equal(refused.code,1,refused.text);
  assert.match(refused.text,/Invalid configuration for acme:host[^\n]*\/region/);
  assert.deepEqual(refused.calls,[]);
  const unknown=await run(t,{...config('north'),provisioning:'acme:cluster'});
  assert.equal(unknown.code,1,unknown.text);
  assert.match(unknown.text,/acme:cluster/);
});

// feature: pluginContributions/services pluginContributions/listeners pluginContributions/aggregators pluginContributions/readers pluginContributions/reporters
test('a service, a listener, an aggregator, a reader and a reporter of a plugin take part in one run',async t=>{
  const config={settings:{aggregator:'acme:sum','sample-listeners':['acme:tap']},modules:{'acme:sum':{},'acme:tap':{}},
    execution:[{executor:'external-results-loader','data-format':'acme:lines','data-file':'log.txt'}],services:['acme:side'],reporting:['acme:out']};
  const result=await run(t,config);
  assert.equal(result.code,0,result.text);
  assert.deepEqual(result.saved,{read:1});
  for(const call of ['service prepare','service startup','reader data-file','listener read','reporter read','aggregator {"passed":1}','service shutdown','flush','service postProcess'])
    assert.equal(result.calls.filter(line=>line===call).length,1,call+': '+result.calls);
  const broken=await run(t,config,{env:{BREAK_FLUSH:'1'}});
  assert.equal(broken.code,1,broken.text);
  assert.match(broken.text,/disk full/);
  const unread=await run(t,{...config,execution:[{...config.execution[0],'data-format':'acme:rows'}]});
  assert.equal(unread.code,1,unread.text);
  assert.match(unread.text,/acme:rows/);
});
