// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {remoteExecutors} from '../dist/executors/remote.js';
import {uploadResources} from '../dist/executors/remote/resources.js';

const scenarioId='cart';
const ctx=(signal=new AbortController().signal)=>({signal,emit:async()=>{},reportFailure:()=>{}});

/** A bridge whose launch reply never arrives, though the worker started and recorded its PID. */
async function bridge({drop=false,pidFile='4242',rmFails=false,killStatus=0,files={},exited=false}={}) {
  const commands=[];let running=false;
  const server=createServer(async(req,res)=>{
    const u=new URL(req.url,'http://x'),parts=[];for await(const part of req)parts.push(part);
    res.setHeader('content-type','application/json');
    if(u.pathname==='/info')return res.end(JSON.stringify({rootPath:'/fixture',os:'linux'}));
    if(u.pathname==='/upload')return res.end('{}');
    if(u.pathname==='/command'){
      const c=JSON.parse(Buffer.concat(parts)),command=c.command;commands.push(command);
      if(command.startsWith('sh ')){running=true;if(drop)return res.destroy();return res.end(JSON.stringify({pid:4242}));}
      if(command.startsWith('kill ')&&killStatus){res.statusCode=killStatus;return res.end('{}');}
      if(command.startsWith('kill ')){running=false;return res.end('{}');}
      if(command.startsWith('rm -rf')&&rmFails){res.statusCode=500;return res.end('{}');}
      if(command.includes('-o args='))return res.end(JSON.stringify({output:running?`sh ${c.workingDir}/run.sh`:''}));
      if(command.startsWith('ps ')&&exited)return res.end(JSON.stringify({output:''}));
      if(command.startsWith('ps '))return res.end(JSON.stringify({output:running?'4242':''}));
      return res.end(JSON.stringify({}));
    }
    if(u.pathname==='/file'){
      if(u.searchParams.get('path').endsWith('run.pid')&&Number(u.searchParams.get('offset'))===0&&pidFile)return res.end(JSON.stringify({chunk:Buffer.from(pidFile).toString('base64')}));
      const path=u.searchParams.get('path'),hit=Object.keys(files).find(k=>path.endsWith(k));
      if(hit!==undefined){if(files[hit]===null){res.statusCode=404;return res.end('{}');}return res.end(JSON.stringify({chunk:Number(u.searchParams.get('offset'))?'':Buffer.from(files[hit]).toString('base64')}));}
      return res.end(JSON.stringify({chunk:''}));
    }
    res.statusCode=404;res.end('{}');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  return {commands,url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(r=>server.close(r))};
}
async function started(t,options,signal,id='remote-jmeter') {
  const f=await bridge(options),dir=await mkdtemp(join(tmpdir(),'remote-recovery-'));
  t.after(()=>f.close());t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'case.jmx'),'<jmeterTestPlan/>');
  const context=ctx(signal);
  const instance=remoteExecutors[id].create({scenario:{script:'case.jmx'},scenarioId,projectDir:dir,moduleSettings:{'bridge-url':f.url}},context);
  return {f,instance,context,dir};
}

test('a launch whose reply is lost is still stopped, using the PID the wrapper recorded',async t=>{
  const abort=new AbortController(),{f,instance,context}=await started(t,{drop:true},abort.signal);
  await instance.prepare(context);
  await assert.rejects(instance.startup(context));
  await instance.shutdown(ctx());
  assert.ok(f.commands.includes('kill -TERM 4242'),f.commands.join('\n'));
});

test('a lost launch whose wrapper never recorded a PID signals nothing',async t=>{
  const {f,instance,context}=await started(t,{drop:true,pidFile:''});
  await instance.prepare(context);
  await assert.rejects(instance.startup(context));
  await instance.shutdown(ctx());
  await instance.postProcess(ctx());
  assert.equal(f.commands.some(c=>c.startsWith('kill ')),false);
  assert.equal(f.commands.some(c=>c.startsWith('rm -rf')),false,'the directory of a possibly running worker must survive');
});

test('the remote run directory is removed once the process is gone',async t=>{
  const {f,instance,context}=await started(t,{});
  await instance.prepare(context);
  await instance.startup(context);
  await instance.shutdown(ctx());
  await instance.postProcess(ctx());
  const removal=f.commands.find(c=>c.startsWith('rm -rf'));
  assert.match(removal,/^rm -rf -- '\/fixture\/miniperf-[0-9a-f-]{36}'$/);
});

test('a directory that could not be removed is reported, not ignored',async t=>{
  const {instance,context}=await started(t,{rmFails:true});
  const warnings=[];const listener=w=>warnings.push(w.message);process.on('warning',listener);t.after(()=>process.off('warning',listener));
  await instance.prepare(context);
  await instance.startup(context);
  await instance.shutdown(ctx());
  await instance.postProcess(ctx());
  await new Promise(r=>setImmediate(r));
  assert.ok(warnings.some(w=>/remote run directory/.test(w)),warnings.join('|'));
});

test('a remote directory is not removed while the process may still run',async t=>{
  const {f,instance,context}=await started(t,{});
  await instance.prepare(context);
  await instance.startup(context);
  // shutdown never completed (for example it threw), so the worker may be alive
  await instance.postProcess(ctx());
  assert.equal(f.commands.some(c=>c.startsWith('rm -rf')),false);
});

for(const [name,script] of [['a relative path outside the project','../outside.jmx'],['an absolute path','ABS']]) test('remote script confinement rejects '+name,async t=>{
  const root=await mkdtemp(join(tmpdir(),'remote-confine-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'project'));await writeFile(join(root,'outside.jmx'),'x');
  const path=script==='ABS'?join(root,'outside.jmx'):join(root,'project',script);
  await assert.rejects(uploadResources(join(root,'project'),path,[],'remote-jmeter',new AbortController().signal,async()=>{},async()=>{}),/script outside project/);
});

test('a failed remote stop (auth failure) warns with the host and run directory and never throws or leaks the token',async t=>{
  const {f,instance,context}=await started(t,{killStatus:401});
  const warnings=[];const listener=w=>warnings.push(w.message);process.on('warning',listener);t.after(()=>process.off('warning',listener));
  await instance.prepare(context);
  await instance.startup(context);
  await instance.shutdown(ctx());
  await instance.postProcess(ctx());
  await new Promise(r=>setImmediate(r));
  const text=warnings.join('|');
  assert.match(text,/Could not stop the remote process \(pid 4242\) on http:\/\/127\.0\.0\.1:\d+.*\/fixture\/miniperf-[0-9a-f-]{36}/);
  assert.equal(f.commands.some(c=>c.startsWith('rm -rf')),false,'a possibly running worker keeps its directory');
});

test('a worker that exits without a report surfaces its own output instead of a 404',async t=>{
  const {instance,context}=await started(t,{exited:true,files:{'exit.status':'1','report.xml':null,'worker.log':'npx canceled due to missing packages'}},undefined,'remote-pytest');
  await instance.prepare(context);
  await instance.startup(context);
  await assert.rejects(instance.check(context),/exited 1 without a result report: npx canceled due to missing packages/);
});

test('transport failures name the operation and the bridge host, not its credentials',async()=>{
  const {Bridge}=await import('../dist/executors/remote/bridge.js');
  const refused=await new Promise(r=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  await assert.rejects(new Bridge(`http://127.0.0.1:${refused}/base`,'secret-token').call('/info'),e=>{
    assert.match(e.message,new RegExp(`^Bridge /info at http://127\\.0\\.0\\.1:${refused} failed: `));
    assert.doesNotMatch(e.message,/secret-token|\/base/);return true;});
});

for (const [name, files, expected] of [
  ['a JMeter worker that writes no result shows its own output', {'kpi.jtl': null, 'exit.status': '127', 'worker.log': 'jmeter: not found'}, /remote-jmeter result is missing or empty \(exit 127\): jmeter: not found/],
  ['a worker that ends without an exit status shows its own output', {'kpi.jtl': null, 'exit.status': null, 'worker.log': 'Killed'}, /remote-jmeter worker ended without an exit status: Killed/],
]) test(name, async t => {
  const {instance,context}=await started(t,{exited:true,files});
  await instance.prepare(context);
  await instance.startup(context);
  await assert.rejects(instance.check(context),expected);
});
