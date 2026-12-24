// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {appendFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runInspect} from '../dist/inspect.js';
import {journeyCommand} from '../dist/journey/cli.js';
import {doctorCommand} from '../dist/journey/doctor.js';
import {probeCommand} from '../dist/journey/probe.js';
import {useCommand} from '../dist/journey/provider-defaults.js';
import {runtimeCommand} from '../dist/journey/runtime-serve.js';
import {browserCommand} from '../dist/journey/session-cli.js';
import {BrowserSessionManager} from '../dist/journey/session-provider.js';

const endpoint='http://127.0.0.1:9/v1';
/** An empty working directory. `json(run)` is the last line that the command printed. */
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'command-flags-')),cwd=process.cwd(),lines=[];
  process.chdir(dir);
  process.env.MODEL_KEY='model-key';
  t.after(()=>{process.chdir(cwd);delete process.env.MODEL_KEY;return rm(dir,{recursive:true,force:true});});
  t.mock.method(console,'log',text=>lines.push(text));
  return {dir,lines,json:async run=>{lines.length=0;const code=await run;return {code,...JSON.parse(lines.at(-1))};}};
}

// feature: cliFlags/show cliFlags/reset cliFlags/compile-only cliFlags/runtime-only
test('ai use saves a provider for one phase, shows it and resets it',async t=>{
  const {dir,json}=await setup(t),env={XDG_CONFIG_HOME:dir};
  const use=(...args)=>json(useCommand([...args,'--json'],env));
  await use('local','--endpoint',endpoint,'--model','both');
  const models=({compile,runtime})=>[compile.model,runtime.model];
  assert.deepEqual(models(await use('local','--endpoint',endpoint,'--model','compiler','--compile-only')),['compiler','both']);
  assert.deepEqual(models(await use('local','--endpoint',endpoint,'--model','decider','--runtime-only')),['compiler','decider']);
  assert.deepEqual(models(await use('--show')),['compiler','decider']);
  await use('fast','--provider','local','--endpoint',endpoint,'--model','small');
  assert.deepEqual(Object.keys((await use('--show','fast')).profiles),['fast']);
  assert.equal((await use('--reset','fast')).profile,'fast');
  await assert.rejects(use('--show','fast'),/Unknown AI profile "fast"/);
  await assert.rejects(use('--show','--reset'),/Usage/);
  await assert.rejects(use('local','--compile-only','--runtime-only'),/Usage/);
  assert.deepEqual(models(await use('--show')),['compiler','decider']);
  assert.equal((await use('--reset')).reset,true);
  assert.equal(existsSync(join(dir,'miniperf/config.json')),false);
  assert.equal((await use('--show')).compile,undefined);
});

// feature: cliFlags/check cliFlags/send cliFlags/cost-per-request
test('ai probe estimates the chosen check and contacts the provider only with --send',async t=>{
  const {json}=await setup(t);
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls++;
    const css=/#probe-\w+/.exec(JSON.parse(init.body).messages.at(-1).content)[0];
    return Response.json({choices:[{message:{content:JSON.stringify({steps:[{click:{css}}]})},finish_reason:'stop'}]});
  });
  const probe=(...args)=>json(probeCommand(['--provider','local','--model','m','--endpoint',endpoint,'--json',...args]));
  const preview=await probe('--check','compile','--cost-per-request','0.25');
  assert.deepEqual([preview.status,preview.estimate.maxRequests,preview.estimate.maxCostUsd],['preview',1,.25]);
  assert.equal((await probe('--check','parallel','--cost-per-request','0.25')).estimate.maxCostUsd,.5);
  assert.equal((await probe('--check','compile')).estimate.maxCostUsd,null);
  assert.equal(calls,0);
  assert.equal((await probe('--check','parallel','--send')).status,'passed');
  assert.equal(calls,2);
  await assert.rejects(probe('--check','speed'),/--check/);
  await assert.rejects(probe('--check','compile','--cost-per-request','free'),/nonnegative USD/);
  await writeFile('p.yaml',stringify({execution:[{scenario:'a',executor:'http',concurrency:2}],scenarios:{a:{steps:[
    {request:'https://shop.example/'},{ai:{instruction:'It is open',mode:'runtime',action:'assert'}}]}}}));
  const {estimate}=await json(doctorCommand(['p.yaml','--json','--cost-per-request','0.25']));
  assert.deepEqual([estimate.maxRequests,estimate.maxCostUsd],[2,.5]);
});

// feature: cliFlags/lease cliFlags/version cliFlags/headed cliFlags/cdp cliFlags/webdriver
test('browser serve asks the session provider for exactly what the options say',async t=>{
  await setup(t);
  const asked=[];
  t.mock.method(BrowserSessionManager.prototype,'launch',async(_provider,request)=>{asked.push(request);throw Error('no browser here');});
  const serve=async(...args)=>{
    await assert.rejects(browserCommand(['serve','chrome',...args]),/no browser here/);
    const {browser,...rest}=JSON.parse(JSON.stringify(asked.at(-1)));
    assert.equal(browser,'chrome');
    return rest;
  };
  assert.deepEqual(await serve(),{headless:true});
  for(const [args,expected] of [[['--headed'],{headless:false}],[['--cdp'],{headless:true,cdp:true}],[['--webdriver'],{headless:true,webdriver:true}],
    [['--lease','10m'],{headless:true,leaseMs:600000}],[['--version','131.0'],{headless:true,version:'131.0'}]])
    assert.deepEqual(await serve(...args),expected,args[0]);
  const count=asked.length;
  await assert.rejects(browserCommand(['serve','chrome','--lease','soon']),/duration|soon/i);
  for(const flag of [['--headed'],['--cdp'],['--webdriver'],['--lease','1m'],['--version','1']])
    await assert.rejects(browserCommand(['list',...flag]),/miniperf browser serve/,flag[0]);
  assert.equal(asked.length,count);
});

// feature: cliFlags/export
test('runtime serve accepts only the exact export of the frozen journey',async t=>{
  await setup(t);
  const provider=['--compile-provider','local','--compile-model','m','--compile-endpoint',endpoint];
  await writeFile('p.yaml',stringify({version:1,execution:[{scenario:'a',executor:'http',driver:'k6'}],scenarios:{a:{steps:[
    {id:'order',request:{url:'https://shop.example/order',status:200}},{id:'paid',if:{ai:'The order is paid',mode:'runtime'},then:[{id:'thanks',request:{url:'https://shop.example/paid',status:200}}]}]}}}));
  await journeyCommand('compile',['p.yaml','--json',...provider],{interactive:false});
  await journeyCommand('compile',['p.yaml','--json','--frozen','--executor','k6','--output','scripts'],{interactive:false});
  const serve=(...args)=>runtimeCommand(['serve','p.yaml','--frozen','--allow-generated',...args]);
  await assert.rejects(serve(),/--export/);
  // This refusal comes after the export was accepted. A session would open a port.
  await assert.rejects(serve('--export','scripts'),/explicit --runtime-provider/);
  await appendFile('scripts/main.js','\n// edited');
  await assert.rejects(serve('--export','scripts'),/differs from the frozen journey/);
});

// feature: cliFlags/plain
test('--plain prints text where a pipe gets JSON',async t=>{
  const {lines,json}=await setup(t);
  assert.ok((await json(runInspect(['--formats']))).detected.length);
  await runInspect(['--formats','--plain']);
  assert.throws(()=>JSON.parse(lines.at(-1)));
  assert.match(lines.at(-1),/Detected automatically/);
  await assert.rejects(runInspect(['--formats','--plain','--json']),/Usage/);
});
