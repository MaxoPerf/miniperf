// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {missingBrowserDriver} from './fixtures/control-browser-tools.mjs';

const cli=process.env.MINIPERF_CONTROL_CLI??fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {compileJourney}=await import(new URL('./index.js',pathToFileURL(cli)));
const {inferVersion,validate}=await import(new URL('./schemas/index.js',pathToFileURL(cli)));
const command=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{timeout:90000});
const browsers=['playwright','selenium','k6-browser'];
const all=[...browsers,'k6','jmeter','gatling','locust'];
const live=process.env.MINIPERF_LIVE_CONTROLS==='codex';
if(live)assert.ok(process.env.LIVE_MODEL,'Set LIVE_MODEL for the installed Codex provider');
const selected=process.env.MINIPERF_CONTROL_DRIVERS?.split(',');
const drivers=selected??all;
assert.ok(drivers.every(name=>all.includes(name))&&new Set(drivers).size===drivers.length,'Invalid MINIPERF_CONTROL_DRIVERS');
const question='Is delivery confirmed?';

async function fixture(t,driver,origin='https://shop.invalid'){
  const dir=await mkdtemp(join(tmpdir(),'export-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),output=join(dir,'scripts');
  const browser=browsers.includes(driver);
  const action=id=>browser?{click:'#'+id}:{id,request:{url:origin+'/'+id,status:202}};
  const steps=[browser?{go:origin+'/order'}:action('order'),
    {if:{ai:question},then:[action('ship')],else:[action('hold')]}];
  const text=JSON.stringify({version:1,execution:[{scenario:'shop',executor:browser?'browser':'http',driver}],scenarios:{shop:{steps}}});
  await writeFile(file,text);
  await compileJourney(file,{signal:t.signal});
  return {file,output,text};
}

for(const driver of drivers){
  test(driver+' exports a reviewed native program without delegating the question', {timeout:30000},async t=>{
    const {file,output}=await fixture(t,driver);
    const {stdout}=await command('compile',file,'-executor',driver,'-frozen','-output',output,'-json');
    const summary=JSON.parse(stdout);
    assert.equal(summary.executor,driver);
    const version=inferVersion('journey-native-summary',summary);
    assert.deepEqual(validate('journey-native-summary',version,summary),[]);
    assert.equal(version,browsers.includes(driver)?'1.1.0':'1.0.0');
    assert.equal(summary.runtimeCalls,1);
    const files=await Promise.all(summary.files.map(name=>readFile(join(output,name),'utf8')));
    assert.ok(!files.join('').includes(question));
    const map=JSON.parse(files[summary.files.indexOf('source-map.json')]);
    assert.equal(map.executor,driver);
    assert.deepEqual(validate('journey-native-control-map','1.0.0',map),[]);
    assert.equal(map.capability,'aiControlV1');
    assert.match(map.pluginRevision,/^[a-f0-9]{40}$/);
    assert.deepEqual(map.controls[0].yaml,['scenarios','shop','steps',1]);
  });
}

test('native driver selection rejects mismatched, implicit, stale and portable programs before export', {timeout:30000},async t=>{
  const {file,output,text}=await fixture(t,'playwright');
  const args=['compile',file,'--executor','playwright','--output',output];
  const plan=JSON.parse((await command('plan',file,'--executor','playwright','--json')).stdout);
  assert.equal(plan.scenarios[0].browserDriver,'playwright');
  await assert.rejects(command(...args),/--frozen/);
  await assert.rejects(command(...args,'--frozen','--portable'),/portable/);
  await assert.rejects(command('compile',file,'--executor','selenium','--frozen','--output',output),/matching driver/);
  await assert.rejects(command('run',file,'--executor','k6-browser','--frozen','--allow-generated'),/matching driver/);
  await writeFile(file,text.replace(',"driver":"playwright"',''));
  await assert.rejects(command(...args,'--frozen'),/matching driver/);
  await writeFile(file,text.replace(question,'Has the order been accepted?'));
  await assert.rejects(command(...args,'--frozen'),/lock is stale/);
  await assert.rejects(readFile(join(output,'source-map.json')), {code:'ENOENT'});
});

test('API exports without a declared driver keep their original native file set', {timeout:30000},async t=>{
  const {file,output}=await fixture(t,'k6');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],
    scenarios:{shop:{steps:[{request:{url:'https://shop.invalid/order',status:200}}]}}}));
  const {stdout}=await command('compile',file,'--executor','k6','--output',output,'--json');
  assert.deepEqual(JSON.parse(stdout).files,['main.js','source-map.json']);
  const map=JSON.parse(await readFile(join(output,'source-map.json'),'utf8'));
  assert.equal(map.version,1);
  assert.equal(map.controls,undefined);
});

async function shop(t,browser,interrupt){
  const events=[],prompts=[];
  let confirmed=false;
  const server=createServer(async(req,res)=>{
    if(req.url==='/v1/chat/completions'){
      let body='';
      for await(const chunk of req)body+=chunk;
      const content=JSON.parse(body).messages.at(-1).content;
      const {instruction,evidence}=JSON.parse(browser?content.find(c=>c.type==='text').text:content);
      prompts.push({instruction,observationId:evidence.observationId,image:browser&&content.some(c=>c.type==='image_url')});
      if(interrupt)return interrupt();
      const decision={schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:confirmed};
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
        choices:[{message:{role:'assistant',content:JSON.stringify({decision})},finish_reason:'stop'}]
      }));
      return;
    }
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    events.push([req.method,req.url,req.headers.authorization]);
    const status=confirmed?'Delivery confirmed':'Delivery pending, not confirmed';
    if(browser)res.writeHead(200,{'content-type':'text/html'}).end(
      '<h1>'+status+'</h1><a id="ship" href="/ship">Ship</a><a id="hold" href="/hold">Hold</a>');
    else res.writeHead(202,{'content-type':'text/plain'}).end(status);
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const provider=['--runtime-provider','local','--runtime-model','fixture','--runtime-endpoint',origin+'/v1'];
  return {events,prompts,origin,provider,approve:()=>{confirmed=true;}};
}

test('standalone host refuses a stale source map, plugin, capability, executable or review before traffic',
    {timeout:45000},async t=>{
  const {events,prompts,origin,provider}=await shop(t,true);
  const {file,output,text}=await fixture(t,'playwright',origin);
  await command('compile',file,'--executor','playwright','--frozen','--output',output);
  const serve=()=>command('runtime','serve',file,'--frozen','--allow-generated','--export',output,...provider);
  const path=join(output,'source-map.json');
  const source=await readFile(path,'utf8');
  for(const mutate of [m=>m.controls[0].yaml.pop(),m=>m.pluginRevision='0'.repeat(40),m=>m.capability='apiRuntimeV2']){
    const map=JSON.parse(source);
    mutate(map);
    await writeFile(path,JSON.stringify(map,null,2)+'\n');
    await assert.rejects(serve(),/Native export differs/);
  }
  await writeFile(path,source);
  const script=join(output,'main-1-1.mjs');
  const program=await readFile(script,'utf8');
  await writeFile(script,(program[0]===' '?'X':' ')+program.slice(1));
  await assert.rejects(serve(),/Native export differs/);
  await writeFile(script,program);
  await writeFile(file,text.replace(question,'Has the parcel arrived?'));
  await compileJourney(file,{signal:t.signal});
  await assert.rejects(serve(),/Native export differs/);
  assert.deepEqual(prompts,[]);
  assert.deepEqual(events,[]);
});

async function reimport(directory,tier,driver){
  const tierFlag='--tier='+tier;
  const original=JSON.parse((await command('inspect',directory,tierFlag)).stdout);
  assert.deepEqual(original.run_verdict,{status:'completed',exit_code:0,reason:'completed'});
  if(driver==='k6-browser')assert.ok(original.summary.count>=2);
  else assert.equal(original.summary.count,2);
  const receipts=(await readdir(directory)).find(name=>name.endsWith('.ai.ldjson'));
  const replay=JSON.parse((await command('inspect',join(directory,receipts),'--json')).stdout);
  assert.equal(replay.receipts[0].value,false);
  assert.deepEqual(replay.receipts[1].skippedSlots,['then']);
  const output=directory+'-import';
  const config=join(dirname(directory),'replay.json');
  await writeFile(config,JSON.stringify({settings:{'artifacts-dir':output},scenarios:{shop:{}},
    execution:[{executor:'external-results-loader',scenario:'shop','data-format':'miniperf-ldjson',
      'data-file':join(directory,'maxoperf-kpis.ldjson'),'errors-file':join(directory,'maxoperf-errors.ldjson')}]}));
  await promisify(execFile)(process.execPath,[cli,'-n',config,'--quiet'],{cwd:dirname(directory),timeout:30000});
  const imported=JSON.parse((await command('inspect',output,tierFlag)).stdout);
  assert.deepEqual(imported.summary,original.summary);
  assert.match((await command('inspect',output,'--plain')).stdout,/Source run COMPLETED · exit 0/);
}

for(const driver of drivers){
  const browser=browsers.includes(driver);
  const available=browser?Boolean(process.env.MINIPERF_TEST_CHROME)&&!missingBrowserDriver(driver):process.env['MINIPERF_'+driver.toUpperCase()+'_PATH'];
  if(browser)test(driver+' cancels standalone inference without clicking a branch',
    {skip:!selected&&!available&&'Requires installed '+driver,timeout:60000},async t=>{
      let running;
      const target=await shop(t,true,()=>running.child.kill('SIGTERM'));
      const {file,output}=await fixture(t,driver,target.origin);
      await command('compile',file,'--executor',driver,'--frozen','--output',output);
      running=command('runtime','serve',file,'--export',output,'--frozen','--allow-generated','--json',...target.provider);
      t.after(()=>{if(running.child.exitCode===null)running.child.kill();});
      await assert.rejects(running,error=>error.code===1&&!!JSON.parse(error.stdout).error);
      assert.equal(target.prompts.length,1);
      assert.deepEqual(target.events,[['GET','/order',undefined]]);
      const results=join(dirname(file),'.miniperf','results');
      const [run]=await readdir(results);
      const directory=join(results,run);
      const verdict=JSON.parse(await readFile(join(directory,'miniperf-verdict.json'),'utf8'));
      assert.equal(verdict.verdict.status,'interrupted');
      const trace=(await readdir(directory)).find(name=>name.endsWith('.ai.ldjson'));
      const {receipts}=JSON.parse((await command('inspect',join(directory,trace),'--json')).stdout);
      assert.deepEqual(receipts.map(r=>[r.event,r.reasonCode]),[
        ['decision','RUNTIME_AI_CANCELLED'],['terminal','RUNTIME_AI_CANCELLED']]);
    });
  test(driver+' executes independently exported files and launches the frozen journey with opposite decisions',
    {skip:!selected&&!available&&'Requires installed '+driver,timeout:240000},async t=>{
      const target=await shop(t,browser);
      const {file,output}=await fixture(t,driver,target.origin);
      const provider=live?['--runtime-provider','codex','--runtime-model',process.env.LIVE_MODEL]:target.provider;
      await command('compile',file,'--executor',driver,'--frozen','--output',output);
      await assert.rejects(command('run',file,'--executor',driver,'--frozen','--strict-replay','--allow-generated',...provider),
        /Strict replay cannot evaluate/);
      assert.deepEqual(target.events,[]);
      assert.deepEqual(target.prompts,[]);
      const args=[file,'--frozen','--allow-generated','--json',...provider];
      const result=JSON.parse((await command('runtime','serve','--export',output,...args)).stdout);
      assert.equal(result.executor,driver);
      assert.equal(result.completed,1);
      const check=(receipts,answer)=>{
        assert.deepEqual(receipts.map(r=>r.event),['decision','terminal']);
        assert.equal(receipts[0].value,answer);
        assert.equal(receipts[0].visitId,receipts[1].visitId);
        assert.equal(receipts[1].outcome,'passed');
        assert.deepEqual(receipts[1].skippedSlots,[answer?'else':'then']);
        assert.deepEqual(target.events.splice(0),[['GET','/order',undefined],['GET',answer?'/ship':'/hold',undefined]]);
        if(!live){
          assert.deepEqual(target.prompts.splice(0),[{instruction:question,observationId:receipts[0].observationId,image:browser}]);
        }
      };
      check(result.receipts,false);
      await reimport(result.directory,browser&&driver!=='k6-browser'?'step':'request',driver);
      assert.deepEqual(target.events,[]);
      assert.deepEqual(target.prompts,[]);
      target.approve();
      const run=await command('run','--executor',driver,'--progress',...args);
      assert.equal(JSON.parse(run.stdout).completed,1);
      check(run.stderr.trim().split('\n').map(line=>JSON.parse(line).runtimeReceipt).filter(Boolean),true);
      t.diagnostic(JSON.stringify({driver,provider:live?'codex':'fixture',exported:['/order','/hold'],launched:['/order','/ship'],reimported:true}));
    });
}

test('browser export pins one program per user and iteration and refuses zero demand', {timeout:30000},async t=>{
  const {file,output,text}=await fixture(t,'k6-browser');
  const project=JSON.parse(text);
  Object.assign(project.execution[0],{concurrency:2,iterations:2});
  const save=async()=>{
    await writeFile(file,JSON.stringify(project));
    await compileJourney(file,{signal:t.signal});
  };
  await save();
  const args=['compile',file,'--executor','k6-browser','--frozen','--output'];
  const {stdout}=await command(...args,output,'--json');
  const {files,runtimeCalls}=JSON.parse(stdout);
  assert.equal(runtimeCalls,4);
  assert.deepEqual(files,['main-1-1.js','main-1-2.js','main-2-1.js','main-2-2.js','source-map.json']);
  const scripts=await Promise.all(files.slice(0,4).map(name=>readFile(join(output,name),'utf8')));
  assert.equal(new Set(scripts).size,4);
  const steps=project.scenarios.shop.steps;
  project.execution[0].driver='playwright';
  steps[1]={repeat:0,steps:[steps[1]]};
  await save();
  await assert.rejects(command('compile',file,'--executor','playwright','--frozen','--output',output+'-empty'),/control demand/);
});
