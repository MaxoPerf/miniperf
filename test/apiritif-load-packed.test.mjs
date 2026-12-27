// tier: e2e
// Apiritif load results through the real command, and through the packed package the way a runner image uses it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {redactValues} from '../dist/result-profile.js';

const pytest=process.env.MINIPERF_TEST_APIRITIF_PYTEST;
const native={skip:!pytest&&'Set MINIPERF_TEST_APIRITIF_PYTEST',timeout:180000};
const root=resolve(new URL('..',import.meta.url).pathname);
const dist=join(root,'dist/cli.js');
const secret='a b/c&d+e%f*!~';

async function server(t){
  const hits={ok:0,missing:0,echo:0};
  const http=createServer((req,res)=>{
    if(req.url==='/ok'){hits.ok++;setTimeout(()=>{res.writeHead(200);res.end('x'.repeat(1000));},40);return;}
    if(req.url==='/missing'){hits.missing++;res.writeHead(404);res.end('nope');return;}
    hits.echo++;res.writeHead(404);res.end('echo '+req.url);
  });
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  t.after(()=>{http.closeAllConnections();http.close();});
  return {hits,base:'http://127.0.0.1:'+http.address().port};
}
async function run(t,cli,config,{files={},env={}}={}){
  const dir=await mkdtemp(join(tmpdir(),'apiritif-packed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files))await writeFile(join(dir,name),text);
  await writeFile(join(dir,'run.yaml'),stringify(config));
  const result=await promisify(execFile)(process.execPath,[cli,'-n','run.yaml'],{cwd:dir,timeout:90000,maxBuffer:32<<20,
    env:{...process.env,HOME:dir,MINIPERF_RESULT_PROFILE:'',MINIPERF_REDACT_ENV:'',...env}}).catch(error=>error);
  const rows=await readFile(join(dir,'out','maxoperf-kpis.ldjson'),'utf8').then(text=>text.trim().split('\n').filter(Boolean).map(JSON.parse),()=>[]);
  const counts=new Map();
  for(const row of rows)if(row.label!=='COMBINED'&&row.outcome==='all')counts.set(row.label,(counts.get(row.label)??0)+row.succ+row.fail);
  return {dir,code:result.code??0,stdout:String(result.stdout),stderr:String(result.stderr),rows,counts};
}
const settings=extra=>({settings:{artifactsDir:'out',captureErrorBodies:false},modules:{apiritif:{command:pytest},pytest:{command:pytest}},...extra});
const timedScenario=base=>({'think-time':0.2,'data-sources':['rows.csv'],requests:[{url:base+'/ok',label:'ok-${row_id}'},{url:base+'/missing',label:'miss'}]});
const timed=base=>settings({execution:[{executor:'apiritif',scenario:'s',concurrency:3,'ramp-up':'1s','hold-for':'4s'}],scenarios:{s:timedScenario(base)}});

async function packed(t){
  const work=await mkdtemp(join(tmpdir(),'apiritif-pack-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  const made=spawnSync('npm',['pack','--ignore-scripts','--pack-destination',work,'--json'],{cwd:root,encoding:'utf8'});
  assert.equal(made.status,0,made.stderr);
  const [{filename}]=JSON.parse(made.stdout);
  const modules=join(work,'app','node_modules');
  await mkdir(join(modules,'@maxoperf'),{recursive:true});
  // The dependencies are the ones of this checkout: nothing is installed.
  for(const name of await readdir(join(root,'node_modules')))
    if(name!=='@maxoperf'&&name!=='.bin')await symlink(join(root,'node_modules',name),join(modules,name));
  await symlink(join(root,'node_modules/@maxoperf/miniperf-sdk'),join(modules,'@maxoperf/miniperf-sdk'));
  assert.equal(spawnSync('tar',['-xzf',join(work,filename),'-C',work]).status,0);
  assert.equal(spawnSync('mv',[join(work,'package'),join(modules,'@maxoperf/miniperf')]).status,0);
  return join(modules,'@maxoperf/miniperf/dist/cli.js');
}

// feature: executors/apiritif
test('without the profile a counted generated run keeps its old result: one case per iteration',native,async t=>{
  const {base}=await server(t);
  const result=await run(t,dist,settings({execution:[{executor:'apiritif',scenario:'s',concurrency:2,iterations:3}],
    scenarios:{s:{requests:[{url:base+'/ok',assert:['^x']}]}}}));
  assert.equal(result.code,0,result.stderr);
  assert.deepEqual([...result.counts],[['test_generated::test_requests',6]]);
});

// feature: executors/apiritif
test('without the profile a timed generated run finishes and reports its iterations',native,async t=>{
  const {base,hits}=await server(t);
  const result=await run(t,dist,settings({execution:[{executor:'apiritif',scenario:'s',concurrency:2,'ramp-up':'1s','hold-for':'2s'}],
    scenarios:{s:{requests:[{url:base+'/ok',label:'lookup'}]}}}));
  assert.equal(result.code,0,result.stderr);
  assert.deepEqual([...result.counts.keys()],['test_generated::test_requests']);
  assert.equal(result.counts.get('test_generated::test_requests'),hits.ok);
  assert.ok(hits.ok>=4);
});

for(const [name,cli] of [['the real command',()=>dist],['the packed package',packed]])
// feature: executors/apiritif
test(`with the platform profile a timed run reports every request through ${name}`,native,async t=>{
  const entry=await cli(t);
  const {base,hits}=await server(t);
  const result=await run(t,entry,timed(base),{files:{'rows.csv':'row_id\n1\n2\n'},env:{MINIPERF_RESULT_PROFILE:'platform'}});
  assert.equal(result.code,0,result.stderr);
  assert.ok(hits.ok>=6,'traffic '+hits.ok);
  const labels=[...result.counts.keys()];
  assert.deepEqual(labels.sort(),['miss','ok-1','ok-2']);
  assert.equal(result.counts.get('ok-1')+result.counts.get('ok-2'),hits.ok);
  assert.equal(result.counts.get('miss'),hits.missing);
  const rows=result.rows.filter(row=>row.label.startsWith('ok-')&&row.outcome==='all');
  assert.equal(rows.reduce((sum,row)=>sum+row.bytes,0),1000*hits.ok);
  const users=result.rows.filter(row=>row.label!=='COMBINED').map(row=>row.concurrency);
  assert.ok(Math.max(...users)===3&&Math.min(...users)>=1,'users '+users);
});

for(const [name,cli] of [['the real command',()=>dist],['the packed package',packed]])
// feature: executors/apiritif
test(`a secret named in MINIPERF_REDACT_ENV reaches no output or file through ${name}, and the scan sees a leak without it`,native,async t=>{
  const entry=await cli(t);
  const scan=async redact=>{
    const {base}=await server(t);
    const config=settings({execution:[{executor:'apiritif',scenario:'s',concurrency:2,'hold-for':'2s'}],
      scenarios:{s:{'data-sources':['rows.csv'],requests:[{url:base+'/echo/${MAXOPERF_RUNTIME__PROBE}',
        label:'probe-${MAXOPERF_RUNTIME__PROBE}-${row_id}',assert:['never matches']}]}}});
    const result=await run(t,entry,config,{files:{'rows.csv':'row_id\n1\n2\n'},
      env:{MINIPERF_RESULT_PROFILE:'platform',MAXOPERF_RUNTIME__PROBE:secret,MINIPERF_REDACT_ENV:redact}});
    const text=[result.stdout,result.stderr];
    for(const file of await readdir(result.dir,{recursive:true,withFileTypes:true}))
      if(file.isFile())text.push(file.name,(await readFile(join(file.parentPath,file.name))).toString('latin1'));
    const forms=redactValues({MAXOPERF_RUNTIME__PROBE:secret,MINIPERF_REDACT_ENV:'MAXOPERF_RUNTIME__PROBE'});
    assert.ok(result.rows.length>0,result.stderr);
    return forms.map((form,index)=>text.join('\n').includes(form)?index:-1).filter(index=>index>=0);
  };
  assert.deepEqual(await scan('MAXOPERF_RUNTIME__PROBE'),[]);
  assert.ok((await scan('')).length>0,'the control run must find the raw value');
});

// feature: executors/pytest
test('a failed pytest case is a result with the platform profile and ends the run with a failure without it',native,async t=>{
  const config=settings({execution:[{executor:'pytest',scenario:'s'}],scenarios:{s:{script:'test_cases.py'}}});
  const files={'test_cases.py':'def test_good():\n    assert True\n\ndef test_bad():\n    assert 1 == 2\n'};
  const on=await run(t,dist,config,{files,env:{MINIPERF_RESULT_PROFILE:'platform'}});
  assert.equal(on.code,0,on.stderr);
  assert.equal(on.counts.get('test_bad'),1);
  assert.ok(on.rows.some(row=>row.label==='test_bad'&&row.outcome.startsWith('failed_')));
  const off=await run(t,dist,config,{files});
  assert.equal(off.code,1);
  assert.equal(off.counts.get('test_cases::test_good'),1);
});
