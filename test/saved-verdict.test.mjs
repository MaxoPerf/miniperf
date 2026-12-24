// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {appendFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {loadInspection} from '../dist/inspect.js';
import {inferVersion,validate} from '../dist/schemas/index.js';

const cli = resolve('dist/cli.js');
const fixture = resolve('test/fixtures/terminal-scope-pty.py');
const unknown = {status:'unavailable'};
const secret = 'fixture-private-criterion-message';
const failed = {status:'failed',exit_code:3,reason:'criterion_failed',criterion:{rule:2}};
function invoke(cwd,args,code=0) {
  const cmd = spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:15000,
    env:{...process.env,MAXOPERF_RUNNER_ID:'stable-runner'}});
  assert.equal(cmd.status,code,cmd.stderr+cmd.stdout);
  return cmd.stdout;
}
async function replay(t) {
  const root = await mkdtemp(join(tmpdir(),'saved-verdict-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1710000000000,25,checkout,200,ok,true\n1710000000000,75,checkout,503,retry,false\n');
  async function produce(name,criteria,code,scoped=false) {
    const dir = join(root,name);
    const execution = [{executor:'external-results-loader','data-file':'input.jtl',scenario:'checkout'}];
    const reporting = scoped ? [] : [{module:'passfail',criteria}];
    if (scoped) execution.push({...execution[0],scenario:'second',criteria});
    await writeFile(join(root,name+'.json'),JSON.stringify({
      settings:{'artifacts-dir':dir,captureErrorBodies:false},scenarios:{checkout:{},second:{}},execution,reporting,
    }));
    invoke(root,['-n',name+'.json'],code);
    return dir;
  }
  return {root,produce};
}
const criteria = threshold => ['hits>100',{subject:'fail',condition:'>',threshold,message:secret}];

test('original exit and criterion survive read-only JSON, plain, wide and compact inspection of passing samples',async t=>{
  const {root,produce}=await replay(t);
  const dir=await produce('failed',criteria(0),3);
  const passedDir=await produce('completed',criteria(1),0);
  const before=await readdir(dir);
  const saved=JSON.parse(invoke(root,['inspect',dir,'--filter=passed']));
  assert.deepEqual(saved.run_verdict,failed);
  assert.equal(saved.filter,'passed'); assert.equal(saved.summary.count,1); assert.equal(saved.summary.p95Ms,25);
  assert.equal(inferVersion('inspect-summary',saved),'1.4.0');
  for (const version of ['1.0.0','1.1.0','1.2.0','1.3.0','1.4.0']) assert.deepEqual(validate('inspect-summary',version,saved),[]);
  const {run_verdict,...legacy} = saved;
  assert.deepEqual(validate('inspect-summary','1.3.0',legacy),[]);
  for (const bad of [{...failed,exit_code:0},{...failed,reason:secret},{...failed,message:secret},
    {...failed,criterion:{rule:0}},{status:'unavailable',exit_code:0}]) {
    assert.ok(validate('inspect-summary','1.3.0',{...saved,run_verdict:bad}).length);
  }
  assert.deepEqual(JSON.parse(invoke(root,['inspect',passedDir])).run_verdict,{status:'completed',exit_code:0,reason:'completed'});
  const plain=invoke(root,['inspect',dir,'--plain','--filter=passed']);
  assert.match(plain,/Original run FAILED · exit 3\nCriterion 2 · run criteria\nFailure criteria\n(?:.+\n)+\npassed transactions 1, known failures 0, avg \d+ ms\n/);
  const pty=spawnSync('python3',[fixture,process.execPath,cli,'inspect',dir,'--filter=passed'],{
    encoding:'utf8',timeout:20000,env:{...process.env,NO_COLOR:'1'},input:JSON.stringify({size:[140,32],actions:[
      {expect:['SAVED','Original run FAILED · exit 3','Criterion 2 · run criteria','1 sample','q exit']},
      {resize:[50,16],expect:['Original run FAILED · exit 3','Criterion 2 · run criteria','1 sample','q exit']},
      {key:'t',expect:['Steps:','0 samples','Original run FAILED · exit 3']},
      {key:'?',expect:['Keyboard','q']},
    ] ,exitKeys:'\u001bq'}),
  });
  assert.equal(pty.status,0,pty.stderr);
  assert.doesNotMatch(pty.stdout,/c controls|Open workload controls/);
  for (const text of [JSON.stringify(saved),plain,pty.stdout,await readFile(join(dir,'miniperf-verdict.json'),'utf8')]) assert.ok(!text.includes(secret));
  assert.deepEqual(await readdir(dir),before);
});

test('criterion positions identify a scoped execution and the original non-failing stop',async t=>{
  const {produce}=await replay(t);
  const scoped=await produce('scoped',criteria(0),3,true);
  const inspected=await loadInspection(scoped);
  assert.deepEqual(inspected.runVerdict,{...failed,criterion:{rule:2,execution:2}});
  assert.equal(inspected.aggregate.snapshot().count,4);
  const notice=await produce('notice',['hits>0 for 1s, stop as non-failed'],0);
  assert.deepEqual((await loadInspection(notice)).runVerdict,{status:'completed',exit_code:0,reason:'criterion_stop',criterion:{rule:1}});
});

test('missing, corrupt, swapped, changed, or per-scenario streams cannot inherit a CLI verdict',async t=>{
  const {root,produce}=await replay(t);
  const dir=await produce('failed',criteria(0),3);
  const other=await produce('completed',criteria(1),0);
  const path=join(dir,'miniperf-verdict.json');
  const bytes=await readFile(path,'utf8');
  const read=async()=> (await loadInspection(dir)).runVerdict;
  assert.equal(await readFile(join(dir,'maxoperf-kpis.ldjson'),'utf8'),await readFile(join(other,'maxoperf-kpis.ldjson'),'utf8'));
  await cp(join(other,'miniperf-verdict.json'),path); assert.deepEqual(await read(),unknown);
  for (const bad of ['{','a'.repeat(4097),JSON.stringify({...JSON.parse(bytes),message:secret})]) {
    await writeFile(path,bad); assert.deepEqual(await read(),unknown);
  }
  await rm(path); assert.deepEqual(await read(),unknown);
  if (process.platform !== 'win32') {
    await symlink(join(other,'miniperf-verdict.json'),path); assert.deepEqual(await read(),unknown); await rm(path);
  }
  await writeFile(path,bytes);
  const errors=join(dir,'maxoperf-errors.ldjson');
  const recorded=await readFile(errors,'utf8');
  await appendFile(errors,'\n'); assert.deepEqual(await read(),unknown);
  await writeFile(errors,recorded); assert.deepEqual(await read(),failed);
  await writeFile(join(dir,'miniperf-untimed.ldjson'),''); assert.deepEqual(await read(),unknown);
  await rm(join(dir,'miniperf-untimed.ldjson'));
  await appendFile(join(dir,'maxoperf-kpis.ldjson'),'\n'); assert.deepEqual(await read(),unknown);
  await rm(join(dir,'miniperf-run-id.json')); assert.deepEqual(await read(),unknown);
  assert.match(invoke(root,['inspect',dir,'--plain']),/Original run verdict unavailable/);
  const managed=join(root,'managed');
  await cp(resolve('test/fixtures/inspect-manifest'),managed,{recursive:true});
  for (const name of ['miniperf-run-id.json','miniperf-verdict.json']) await cp(join(other,name),join(managed,name));
  assert.deepEqual((await loadInspection(managed)).runVerdict,unknown);
  await rename(join(other,'miniperf-verdict.json'),join(other,'miniperf-verdict.1.json'));
  assert.deepEqual((await loadInspection(other)).runVerdict,unknown);
  const collided = join(root,'collision');
  await mkdir(collided);
  await writeFile(join(collided,'maxoperf-errors.ldjson'),'');
  await produce('collision',criteria(0),3);
  assert.ok((await readdir(collided)).includes('maxoperf-errors.1.ldjson'));
  await rm(join(collided,'maxoperf-errors.1.ldjson'));
  assert.deepEqual((await loadInspection(collided)).runVerdict,unknown);
});

test('an interrupted journey run leaves an interrupted verdict that inspect reads', {timeout:30000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'journey-interrupt-'));
  const server = createServer();
  const held = [];
  const started = Promise.withResolvers();
  t.after(async()=>{ for (const res of held) res.destroy(); server.closeAllConnections(); server.close(); await rm(dir,{recursive:true,force:true}); });
  server.on('request',(req,res)=>{ held.push(res); started.resolve(); });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const file = join(dir,'project.yaml');
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',iterations:2}],
    scenarios:{shop:{steps:[{request:{url:'http://127.0.0.1:'+server.address().port+'/hold'}}]}}}));
  const out = join(dir,'out');
  const child = spawn(process.execPath,[cli,'run',file,'--frozen','--output',out],{cwd:dir,stdio:'ignore'});
  const exited = once(child,'exit');
  await Promise.race([started.promise,exited.then(()=>assert.fail('premature exit'))]);
  child.kill('SIGINT');
  const [code] = await exited;
  assert.notEqual(code,0);
  const saved = JSON.parse(invoke(dir,['inspect',out]));
  assert.equal(saved.run_verdict.status,'interrupted');
  assert.equal(saved.run_verdict.exit_code,1);
});
