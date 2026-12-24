// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const cli=process.env.MINIPERF_CONTROL_CLI??fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {compileJourney,editJourney,planJourney}=await import(new URL('./index.js',pathToFileURL(cli)));
const {apiNativePlan}=await import(new URL('./journey/api-native-plan.js',pathToFileURL(cli)));
const command=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{timeout:100000});
const drivers=['k6','jmeter','locust','gatling'];
const selected=process.env.MINIPERF_CONTROL_DRIVERS?.split(',');
const moduleSource="export async function record({url}) { const result=await fetch(url); if(!result.ok)throw Error('Hook failed'); }";
const inline="let input='';for await(const chunk of process.stdin)input+=chunk;const {url}=JSON.parse(input).arguments;if(!(await fetch(url)).ok)throw Error('Hook failed');console.log(JSON.stringify({schemaVersion:1,result:true}));";
function project(origin,driver){
  const event=(tool,name)=>[{call:tool+'.record',with:{url:origin+'/event/'+name}}];
  const request=id=>({id,request:{url:origin+'/'+id,status:202}});
  return {version:1,execution:[{executor:'http',driver,scenario:'shop',concurrency:2,iterations:1,'ramp-up':'4s'}],
    tools:{audit:'./audit.mjs',inline:{command:'node',args:['-e','(async()=>{'+inline+'})()']}},
    hooks:{beforeRun:event('inline','run'),afterRun:event('audit','done')},
    scenarios:{shop:{steps:[request('order'),{if:{ai:'Ready?'},hooks:{
      before:event('audit','before-${user.id}'),after:event('audit','after-${user.id}')},
      then:[request('ship')],else:[request('hold')]}]}}};
}

test('native hook validation checks every declaration without loading code',()=>{
  const yaml=project('http://127.0.0.1:1234','k6');
  delete yaml.execution[0].driver;
  const parse=()=>apiNativePlan(JSON.stringify(yaml));
  assert.equal(parse().hooks.visits.size,1);
  yaml.hooks.beforeRequest=yaml.hooks.beforeRun;
  assert.throws(parse,/beforeRequest/);
  delete yaml.hooks.beforeRequest;
  const step=yaml.scenarios.shop.steps[1];
  step.hooks.before[0].save='result';
  assert.throws(parse,/save/);
  delete step.hooks.before[0].save;
  step.hooks.before[0].call='missing.record';
  assert.throws(parse,/undeclared/);
  step.hooks.before[0].call='audit.record';
  yaml.tools.audit={module:'./audit.mjs',functions:{another:{}}};
  assert.throws(parse,/reviewed local module/);
  yaml.tools.audit='./audit.mjs';
  step.then[0].hooks=step.hooks;
  assert.throws(parse,/hooks/);
});

test('offline planning refuses native schedules that the driver cannot express',async t=>{
  const root=await mkdtemp(join(tmpdir(),'ramp-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  for(const [driver,ramp,error] of [['gatling','0.5ms',/whole milliseconds/],['jmeter','1.5s',/whole seconds/],
    ['k6','2h',/one hour/],['locust','2h',/one hour/]]){
    const doc=project('http://127.0.0.1:1234',driver);
    delete doc.hooks;
    delete doc.tools;
    delete doc.scenarios.shop.steps[1].hooks;
    doc.execution[0]['ramp-up']=ramp;
    await writeFile(file,stringify(doc));
    assert.throws(()=>planJourney(file),error);
  }
});

for(const driver of drivers.filter(driver=>!selected||selected.includes(driver))){
  const binary=process.env['MINIPERF_'+driver.toUpperCase()+'_PATH'];
  test(driver+' preserves reviewed hooks, source edits and ramp',{skip:!selected&&!binary&&'Requires '+driver,timeout:160000},async t=>{
    const seen=[],timestamps=[],observations=[];
    const server=createServer(async(req,res)=>{
      if(req.url==='/v1/chat/completions'){
        let input='';
        for await(const chunk of req)input+=chunk;
        const {instruction,evidence}=JSON.parse(JSON.parse(input).messages.at(-1).content);
        observations.push(instruction);
        res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{finish_reason:'stop',
          message:{content:JSON.stringify({decision:{schemaVersion:3,kind:'decision',value:false,observationId:evidence.observationId}})}}]}));
        return;
      }
      seen.push(req.url);
      if(req.url==='/order')timestamps.push(performance.now());
      res.writeHead(202,{'content-type':'text/plain'}).end('Awaiting review');
    }).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin='http://127.0.0.1:'+server.address().port;
    const root=await mkdtemp(join(tmpdir(),'hook-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const file=join(root,'shop.yaml'),module=join(root,'audit.mjs'),output=join(root,'export');
    await writeFile(module,moduleSource);
    const yaml=stringify(project(origin,driver));
    const patch=editJourney(yaml,[{path:['scenarios','shop','steps',1,'else',0,'request','url'],value:origin+'/reviewed'}]);
    await writeFile(file,patch);
    await compileJourney(file,{signal:t.signal});
    await command('compile',file,'--executor',driver,'--frozen','--output',output);
    const serve=(...flags)=>command('runtime','serve',file,'--frozen','--allow-generated','--export',output,
      '--runtime-provider','local','--runtime-model','fixture','--runtime-endpoint',origin+'/v1','--json',...flags);
    await assert.rejects(serve(),/trust-tools/);
    await writeFile(module,moduleSource+'\n');
    await assert.rejects(serve('--trust-tools'),/stale|changed|differs/i);
    await writeFile(module,moduleSource);
    await writeFile(file,patch.replace('4s','6s'));
    await assert.rejects(serve('--trust-tools'),/stale|changed|differs/i);
    await writeFile(file,patch);
    const map=join(output,'source-map.json'),original=await readFile(map);
    await writeFile(map,Buffer.concat([original,Buffer.from(' ')]));
    await assert.rejects(serve('--trust-tools'),/differs/);
    await writeFile(map,original);
    assert.deepEqual(seen,[]);
    const {stdout}=await serve('-trust-tools');
    assert.equal(JSON.parse(stdout).completed,2);
    assert.deepEqual(observations,['Ready?','Ready?']);
    assert.equal(seen.shift(),'/event/run');
    assert.equal(seen.pop(),'/event/done');
    for(const id of [1,2]){
      assert.equal(seen.filter(path=>path==='/event/before-'+id).length,1);
      assert.equal(seen.filter(path=>path==='/event/after-'+id).length,1);
      assert.ok(seen.indexOf('/event/after-'+id)>seen.indexOf('/event/before-'+id));
    }
    assert.deepEqual(seen.filter(path=>!path.startsWith('/event/')).sort(),['/order','/order','/reviewed','/reviewed']);
    assert.ok(timestamps[1]-timestamps[0]>=900,'ramped users started '+(timestamps[1]-timestamps[0])+' ms apart');
  });
}

test('only an admitted visit can open a hook and a failed hook settles it once',async t=>{
  const {startNativeControlBridge}=await import(new URL('./journey/api-native-control.js',pathToFileURL(cli)));
  const start={kind:'visit-start',visitId:'a',nodeId:'gate',path:'steps[1]',user:1,iteration:1,loop:[]};
  const item={kind:'if',id:'gate',path:start.path,question:'Ready?',children:{then:[],else:[]}};
  for(const mode of ['forged','failed','expired']){
    const valid=mode!=='forged',opened=[],terminals=[];
    const bridge=await startNativeControlBridge({control:[{...item,...(mode==='expired'&&{timeoutMs:100})}],users:1,iterations:1,maxCalls:1,
      allowRuntime:true,signal:t.signal,provider:{decideControl:async()=>assert.fail('provider called')},
      openHook:async({visitId},signal)=>{
        opened.push(visitId);
        if(mode==='expired'){
          await Promise.race([once(signal,'abort'),new Promise(resolve=>setTimeout(resolve,5000))]);
          if(!signal.aborted)opened.push('exceeded deadline');
        }
        throw Error('Hook failed');
      },
      onTerminal:({visitId,outcome})=>terminals.push([visitId,outcome])});
    const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=bridge.environment;
    async function send(frame){
      const res=await fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',
        headers:{authorization:'Bearer '+token},body:JSON.stringify({schemaVersion:3,...frame})});
      await res.text();
      return res.status;
    }
    try{
      assert.equal(await send({kind:'handshake',capability:'aiControlV1'}),200);
      assert.equal(await send({...start,user:valid?1:2}),409);
      assert.equal(await send(start),409);
    }finally{await bridge.close();}
    assert.deepEqual(opened,valid?['a']:[]);
    assert.deepEqual(terminals,valid?[['a','operational_failure']]:[]);
  }
});
