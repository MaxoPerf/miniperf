// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {replayExecutors} from '../dist/executors/replay.js';
import {readNativeReport,nativeReportFormats} from '@maxoperf/miniperf';

const guide=await readFile('site/guides/import-results.md','utf8');
const sample=guide.split("cat > samples.jsonl <<'DATA'\n")[1].split('\nDATA')[0];
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'snapshot-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'samples.jsonl');
  await writeFile(file,sample);
  const controller=new AbortController(),events=[];
  const ctx={signal:controller.signal,async emit(row){events.push(row);}};
  const create=(extra={})=>replayExecutors['external-results-loader'].create({
    scenarioId:'s',scenarioName:'shop',scenario:{'data-file':'samples.jsonl','data-format':'locust-requests'},projectDir:dir,...extra,
  });
  return {dir,file,ctx,controller,events,create};
}

test('snapshot rejects malformed trailing rows before publication and never follows symlinks',async t=>{
  const {create,file,events,ctx}=await fixture(t);
  for(const settings of [{tail:true},{'errors-file':'x'},{'data-file-pattern':'*',tail:true},{'phantom-full-log':'detail'}])
    assert.throws(()=>create(settings),/completed data-file/);
  for(const text of ['',sample+'\n{"broken":']){
    await writeFile(file,text);
    await assert.rejects(create().check(ctx));
    assert.deepEqual(events,[]);
  }
  if(process.platform!=='win32'){
    await writeFile(file,sample);
    await symlink(file,file+'.link');
    await assert.rejects(create({'data-file':file+'.link'}).check(ctx));
  }
  assert.ok(Object.isFrozen(nativeReportFormats));
  assert.throws(()=>readNativeReport('constructor',Buffer.from(sample),'s'));
});

test('native snapshots pause, keep a fixed source, yield, and obey cancellation',async t=>{
  const {create,file,events,ctx,controller}=await fixture(t);
  await writeFile(file,(sample+'\n').repeat(257));
  const reader=create();
  reader.pause();
  assert.equal(await reader.check(ctx),false);
  assert.equal(events.length,0);
  reader.resume();
  assert.equal(await reader.check(ctx),false);
  assert.equal(events.length,256);
  await writeFile(file,'replaced');
  assert.equal(await reader.check(ctx),true);
  assert.equal(events.length,257);
  assert.ok(events.every(e=>e.executor==='external-results-loader'&&e.scenarioId==='s'&&e.scenarioRef==='shop'));
  reader.shutdown();
  controller.abort();
  await assert.rejects(create().check(ctx),{name:'AbortError'});
});

test('documented Locust import works with both key styles and retains request timing',async t=>{
  const {dir}=await fixture(t);
  const yaml=guide.split('Save this as `locust.yaml`')[1].split('```yaml\n')[1].split('```')[0];
  const run=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,timeout:15000});
  for(const name of ['camel','kebab']){
    await writeFile(join(dir,'locust.yaml'),name==='camel'?yaml:yaml.replace('dataFile:','data-file:').replace('dataFormat:','data-format:'));
    await run('-n','-q','-o','settings.artifactsDir='+name,'locust.yaml');
    const {stdout}=await run('inspect',name,'--tier=request','--plain');
    assert.match(stdout,/40\s*ms/i);
    assert.match(stdout,/1 request,/);
    assert.match(stdout,/exit 0/);
  }
});

test('CLI and SDK agree on replay formats and reject unknown or mismatched format choices',async t=>{
  const {create,file,ctx,events}=await fixture(t);
  const {replayFormats}=await import('@maxoperf/miniperf');
  const formats=replayFormats();
  const run=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'inspect',...args],{timeout:15000});
  for(const flag of ['--formats','-formats'])
    assert.deepEqual(JSON.parse((await run(flag,'-json')).stdout),formats);
  const plain=(await run('--formats','--plain')).stdout;
  assert.equal(plain.match(/locust-requests/g)?.length,1);
  assert.match(plain,/manifest-v1 .*35 formats/);
  assert.match(plain,/file or files or pattern .*256 total parts/);
  const [members,aggregates]=plain.split('Aggregate manifests');
  for(const name of formats.manifest.formats)assert.ok(members.includes(name),name);
  for(const name of formats.manifest.aggregateFormats)assert.ok(aggregates.includes(name),name);
  assert.ok(plain.split('\n').every(line=>line.length<=80));
  assert.throws(()=>create({'data-format':'constructor'}),/formats/);
  await writeFile(file,'timeStamp,elapsed,label,responseCode,success\n1710000000000,40,Checkout,200,true\n');
  await assert.rejects(create({'data-format':'k6-csv'}).check(ctx),/does not match/);
  assert.equal(events.length,0);
  const reader=create({'data-format':'jmeter-csv'});
  while(!await reader.check(ctx)){}
  assert.equal(events.length,1);
});
