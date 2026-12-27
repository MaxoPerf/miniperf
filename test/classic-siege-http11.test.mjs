// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';

async function setup(t) {
  const dir=await mkdtemp(join(process.env.MINIPERF_QUAL_TMP??tmpdir(),'siege-http11-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const ctx={signal:t.signal,emit:async()=>{},reportFailure:()=>{}};
  const prepare=async (load={},path='siege',url='http://example.test/')=>{
    const task=classicExecutors.siege.create({scenarioId:'s',projectDir:dir,artifactsDir:dir,iterations:1,...load,
      moduleSettings:{path},scenario:{requests:[url]}},ctx);
    await task.prepare(ctx);
    return task;
  };
  return {dir,ctx,prepare};
}
const rc=async dir=>{
  const run=(await readdir(dir)).find(name=>name.startsWith('siege-'));
  return readFile(join(dir,run,'siegerc'),'utf8');
};

// feature: executors/siege
test('the generated Siege settings ask for HTTP/1.1',async t=>{
  const {dir,prepare}=await setup(t);
  await prepare();
  const text=await rc(dir);
  assert.match(text,/^protocol = HTTP\/1\.1$/m);
  assert.match(text,/^csv = true$/m);
});

// feature: executors/siege
test('a user settings file keeps priority over the generated one',async t=>{
  const {dir,prepare}=await setup(t);
  await writeFile(join(dir,'own.rc'),'protocol = HTTP/1.0\n');
  await prepare({'rc-file':'own.rc'});
  const run=(await readdir(dir)).find(name=>name.startsWith('siege-'));
  assert.equal((await readdir(join(dir,run))).includes('siegerc'),false);
});

// feature: executors/siege
test('actual Siege sends HTTP/1.1 requests',{skip:!process.env.MINIPERF_SIEGE_PATH,timeout:60000},async t=>{
  const versions=[];
  const server=createServer((req,res)=>{versions.push(req.httpVersion);res.writeHead(200,{'Content-Length':'2'});res.end('ok');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
  const {prepare,ctx}=await setup(t);
  const task=await prepare({},process.env.MINIPERF_SIEGE_PATH,`http://127.0.0.1:${server.address().port}/`);
  await task.startup(ctx);
  try{while(!await task.check(ctx))await new Promise(r=>setTimeout(r,25));}finally{await task.shutdown();}
  assert.ok(versions.length>0);
  assert.ok(versions.every(v=>v==='1.1'));
});
