// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';

const exec = promisify(execFile);
const cli = join(import.meta.dirname,'../dist/cli.js');
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(),'unpacker-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = join(root,'project'), artifacts = join(root,'artifacts');
  await mkdir(project); await mkdir(artifacts);
  async function run(config) {
    const file = join(project,'run.json');
    await writeFile(file,JSON.stringify({...config,settings:{...config.settings,'artifacts-dir':artifacts}}));
    return exec(process.execPath,[cli,'-n',file],{cwd:root,timeout:20000});
  }
  return {root,project,artifacts,run};
}
function zip(file, entries) {
  execFileSync('python3',['-c',`import json,sys,zipfile
with zipfile.ZipFile(sys.argv[1],'w') as archive:
 for name, text, mode in json.loads(sys.argv[2]):
  member = zipfile.ZipInfo(name)
  member.external_attr = mode << 16
  archive.writestr(member,text)
`,file,JSON.stringify(entries)]);
}
test('CLI searches project files, invokes a class alias, rewrites exact references and consumes extracted results',async t=>{
  const {project,artifacts,run} = await setup(t);
  const csv = 'timeStamp,elapsed,label,responseCode,success\n1700000000000,20,one,200,true\n';
  zip(join(project,'samples.jtl.zip'),[['samples.jtl',csv,0o100600],['./suite/nested/data.txt','original',0o100600]]);
  const {stdout} = await run({modules:{expand:{class:'vendor.modules.services.Unpacker'}},settings:{refs:['samples.jtl.zip',{exact:'samples.jtl.zip',partial:'prefix samples.jtl.zip'}]},
    services:[{module:'expand',files:['samples.jtl.zip']}],execution:[{executor:'external-results-loader','data-file':'samples.jtl.zip'}]});
  assert.match(stdout,/Completed .*1 samples/);
  assert.equal(await readFile(join(artifacts,'suite/nested/data.txt'),'utf8'),'original');
  const config = JSON.parse(await readFile(join(artifacts,'effective.json'),'utf8'));
  assert.deepEqual(config.settings.refs,['samples.jtl',{exact:'samples.jtl',partial:'prefix samples.jtl.zip'}]);
  assert.equal(config.execution[0]['data-file'],'samples.jtl');
});
test('CLI stages multiple ZIPs as one operation and preserves existing artifact files and destination links',async t=>{
  const {root,project,artifacts,run} = await setup(t);
  const valid=join(project,'first.zip'), other=join(project,'bad.zip');
  zip(valid,[['valid','first',0o100600]]);
  const config={services:[{module:'unpacker',files:['first.zip','bad.zip']}]};
  const failed = async () => {
    await assert.rejects(run(config),e=>e.code===1 && /ZIP/i.test(e.stdout+e.stderr));
    await assert.rejects(stat(join(artifacts,'valid')),{code:'ENOENT'});
    assert.equal((await readdir(artifacts)).some(s=>s.startsWith('.unpacker-')),false);
  };
  await failed();
  await writeFile(other,'not a zip');
  await failed();
  for (const [member,data,mode] of [['../outside','x',0o100600],['link','outside',0o120777]]) {
    zip(other,[[member,data,mode]]);
    await failed();
  }
  const outside=join(root,'external');
  await mkdir(outside); await symlink(outside,join(artifacts,'redirect'),'dir');
  zip(other,[['redirect/file','x',0o100600]]);
  await failed(); assert.deepEqual(await readdir(outside),[]);
  await writeFile(join(artifacts,'existing'),'keep');
  zip(other,[['existing','changed',0o100600]]);
  await failed(); assert.equal(await readFile(join(artifacts,'existing'),'utf8'),'keep');
  zip(other,[['input','CHECKSUM',0o100600]]);
  const corrupted = await readFile(other);
  corrupted[corrupted.indexOf('CHECKSUM')] ^= 1;
  await writeFile(other,corrupted); await failed();
});
test('local HTTP ZIPs stream before execution and a failed download leaves no partial output',async t=>{
  const {project,artifacts,run} = await setup(t);
  const path = join(project,'local.zip'); zip(path,[['payload','ready',0o100600]]);
  const bytes = await readFile(path);
  const server = createServer((req,res)=>{if(req.url==='/ok.zip'){res.setHeader('content-disposition','attachment; filename="resource.zip"');res.end(bytes);}else {res.writeHead(404);res.end();}});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>server.close());
  const url = 'http://127.0.0.1:'+server.address().port;
  await assert.rejects(run({services:[{module:'unpacker',files:[url+'/ok.zip',url+'/miss.zip']}]}), e=>e.code===1 && /HTTP 404/.test(e.stdout+e.stderr));
  await assert.rejects(stat(join(artifacts,'payload')),{code:'ENOENT'});
  await assert.rejects(stat(join(artifacts,'resource.zip')),{code:'ENOENT'});
  await run({services:[{module:'unpacker','run-at':'cloud',files:['missing.zip']},{module:'unpacker',files:[url+'/ok.zip']}]});
  assert.equal(await readFile(join(artifacts,'payload'),'utf8'),'ready');
  assert.deepEqual(await readFile(join(artifacts,'resource.zip')),bytes);
});

test('aggregate entry and byte limits apply before the next ZIP member is created',async t=>{
  const {extractArchive} = await import('../dist/tools.js');
  const {project,artifacts} = await setup(t);
  const input = join(project,'small.zip'); zip(input,[['next','one',0o100600]]);
  for (const budget of [{count:100000,size:0},{count:0,size:2*1024**3}]) {
    await assert.rejects(extractArchive(input,artifacts,'zip',undefined,budget,false),/extraction limit/);
    assert.deepEqual(await readdir(artifacts),[]);
  }
});

test('cancellation during an unfinished ZIP download removes the staging directory',async t=>{
  const {createUnpackerService} = await import('../dist/services/unpacker.js');
  const {project,artifacts} = await setup(t);
  const server = createServer((_req,res)=>{res.writeHead(200);res.write('partial');});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const controller = new AbortController();
  const url = 'http://127.0.0.1:'+server.address().port+'/pending.zip';
  const request = once(server,'request');
  const prepared = createUnpackerService({files:[url]},{projectDir:project,artifactsDir:artifacts}).prepare({signal:controller.signal});
  await request; controller.abort();
  await assert.rejects(prepared,/abort/i);
  assert.deepEqual(await readdir(artifacts),[]);
});

// feature: modules/unpacker
test('earlier prepare hooks can supply a ZIP and later hooks receive its rewritten reference',async t=>{
  const {project,artifacts,run} = await setup(t);
  zip(join(project,'staged.zip'),[['generated/ready','payload ready',0o100600]]);
  await writeFile(join(project,'produce.cjs'),"require('node:fs').copyFileSync('staged.zip','generated.zip');");
  await writeFile(join(project,'observe.cjs'),"console.log(require('node:fs').readFileSync(require('node:path').join(process.env.ROOT,process.env.RESOURCE,'ready'),'utf8'));");
  const {stdout} = await run({services:[
    {module:'shellexec',prepare:'node produce.cjs'},
    {module:'unpacker',files:['generated.zip']},
    {module:'shellexec',prepare:{command:'node observe.cjs',env:{ROOT:artifacts,RESOURCE:'generated.zip'}}},
  ]});
  assert.match(stdout,/payload ready/);
});

test('the native offline switch refuses a ZIP URL before any request',async t=>{
  const {createUnpackerService} = await import('../dist/services/unpacker.js');
  const {project,artifacts} = await setup(t);
  let requests = 0;
  const server = createServer((_req,res)=>{requests++;res.end();});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const original = process.env.MINIPERF_DISABLE_DOWNLOADS;
  t.after(()=>{server.close();if(original===undefined)delete process.env.MINIPERF_DISABLE_DOWNLOADS;else process.env.MINIPERF_DISABLE_DOWNLOADS=original;});
  process.env.MINIPERF_DISABLE_DOWNLOADS='1';
  const url = 'http://127.0.0.1:'+server.address().port+'/x.zip';
  await assert.rejects(createUnpackerService({files:[url]},{projectDir:project,artifactsDir:artifacts}).prepare({signal:new AbortController().signal}),/MINIPERF_DISABLE_DOWNLOADS/);
  assert.equal(requests,0);
});
