// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js');
const {MINIPERF_TEST_SELENIUM_PYTEST:pytest,MINIPERF_TEST_CHROME:chrome,MINIPERF_TEST_CHROMEDRIVER:chromedriver,
  MINIPERF_TEST_FIREFOX:firefox,MINIPERF_TEST_GECKODRIVER:geckodriver,MINIPERF_TEST_APIRITIF_PYTEST:apiritif}=process.env;
const skip=!pytest&&'Set MINIPERF_TEST_SELENIUM_PYTEST to a pytest with Selenium';

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
/** A WebDriver server without a browser: it accepts every command and records it. */
async function grid(t){
  const calls=[];
  const url=await listen(t,async(req,res)=>{
    let text='';
    for await(const chunk of req)text+=chunk;
    calls.push({key:req.method+' '+req.url,body:text?JSON.parse(text):undefined});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({value:req.url==='/session'?{sessionId:'grid-1',capabilities:{browserName:'chrome'}}:req.url.endsWith('/title')?'Shop':null}));
  });
  return {url,calls,sessions:()=>calls.filter(call=>call.key==='POST /session'),visits:()=>calls.filter(call=>call.key.endsWith('/url')&&call.body).map(call=>call.body.url),
    markers:()=>calls.filter(call=>call.body?.script?.includes('FLOW_MARKER')).map(call=>[/case-(\w+)/.exec(call.body.script)[1],call.body.args[0].testCaseName??call.body.args[0].status])};
}
let runs=0;
async function run(t,scenario,settings,{executor='selenium',env={},load={}}={}){
  const cwd=await mkdtemp(join(tmpdir(),'workload-browser-')),name='run-'+runs++;
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,name+'.yml'),JSON.stringify({settings:{'artifacts-dir':'out',captureErrorBodies:false},modules:{[executor]:settings},execution:[{executor,scenario:'shop',...load}],scenarios:{shop:scenario}}));
  const {code,text}=await new Promise(done=>execFile(process.execPath,[cli,'-n',name+'.yml'],{cwd,env:{...process.env,HOME:cwd,...env},timeout:60000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
  const rows=(await readFile(join(cwd,'out','maxoperf-kpis.ldjson'),'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  return {code,text,failed:rows.filter(row=>row.label==='COMBINED'&&row.outcome==='all').reduce((sum,row)=>sum+row.fail,0)};
}
const requests=[{label:'Open',url:'http://shop.example.test/',actions:['assertTitle(Shop)']},{label:'Pay',url:'http://shop.example.test/pay'}];

// feature: workloadKeys/selenium workloadKeys/remoteUrl workloadKeys/remoteCapabilities workloadKeys/provider workloadKeys/credentialsRef workloadKeys/generate-flow-markers workloadKeys/maxoperf-variables-lifetime
test('Selenium sends its journey to the configured WebDriver server',{timeout:120000,skip},async t=>{
  const [remote,marked,device]=[await grid(t),await grid(t),await grid(t)];
  const [plain,markers,provided,...refused]=await Promise.all([
    run(t,{requests},{command:pytest,remoteUrl:remote.url,remoteCapabilities:{'vendor:build':'42'}}),
    run(t,{requests,'maxoperf-variables-lifetime':'iteration'},{command:pytest,remoteUrl:marked.url,'generate-flow-markers':true}),
    run(t,{requests},{command:pytest,provider:'appium',credentialsRef:'env:DEVICE_GRID',remoteCapabilities:{'appium:deviceName':'Pixel'}},{env:{DEVICE_GRID:device.url}}),
    run(t,{requests},{command:pytest,provider:'appium',credentialsRef:'env:ABSENT_GRID'}),
    run(t,{requests},{command:pytest,provider:'unknown'}),
    run(t,{requests},{command:pytest,remoteUrl:'ftp://grid'}),
    run(t,{requests,'maxoperf-variables-lifetime':'session'},{command:pytest,remoteUrl:remote.url}),
  ]);
  assert.deepEqual([plain.code,markers.code,provided.code],[0,0,0],plain.text+markers.text+provided.text);
  const visits=requests.map(request=>request.url),capabilities=server=>server.sessions().at(-1).body.capabilities.alwaysMatch;
  for(const server of [remote,marked,device])assert.deepEqual(server.visits(),visits);
  assert.equal(capabilities(remote)['vendor:build'],'42');
  assert.equal(capabilities(marked)['vendor:build'],undefined);
  assert.equal(capabilities(device)['appium:deviceName'],'Pixel');
  assert.deepEqual(marked.markers(),[['start','Open'],['stop','passed'],['start','Pay'],['stop','passed']]);
  assert.deepEqual(remote.markers(),[]);
  for(const [i,message] of [/Missing ABSENT_GRID/,/No session provider unknown is registered/,/Invalid remoteUrl/,/Unsupported Selenium variable lifetime/].entries()){
    assert.equal(refused[i].code,1,refused[i].text);
    assert.match(refused[i].text,message);
  }
});

/** A launcher that writes its arguments to a log and then becomes the real program. */
async function launcher(dir,name,program){
  const path=join(dir,name);
  await writeFile(path,`#!/bin/sh\necho "$@" >> '${path}.log'\nexec '${program}' "$@"\n`,{mode:0o755});
  return {path,args:()=>readFile(path+'.log','utf8').catch(()=>'')};
}
async function launchers(t,...programs){
  const dir=await mkdtemp(join(tmpdir(),'workload-launchers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return Promise.all(programs.map(program=>launcher(dir,program.split('/').at(-1),program)));
}
const page=t=>listen(t,(req,res)=>res.setHeader('content-type','text/html').end('<title>Shop</title>'));

// feature: workloadKeys/chromeBinary workloadKeys/driverPath workloadKeys/noSandbox
test('Selenium starts the configured Chrome and driver',{timeout:120000,skip:skip||(!chrome||!chromedriver||process.platform==='win32')&&'needs MINIPERF_TEST_CHROME and MINIPERF_TEST_CHROMEDRIVER'},async t=>{
  const [browser,driver]=await launchers(t,chrome,chromedriver),url=await page(t);
  const scenario={requests:[{url,actions:['assertTitle(Shop)']}]},settings={command:pytest,chromeBinary:browser.path,driverPath:driver.path,headless:true};
  const result=await run(t,scenario,{...settings,noSandbox:true});
  assert.equal(result.code,0,result.text);
  assert.match(await driver.args(),/--port=/);
  assert.match(await browser.args(),/--no-sandbox/);
  await writeFile(browser.path+'.log','');
  // Without the setting Chrome keeps its sandbox. Some machines cannot start it then, so only the arguments count.
  await run(t,scenario,settings);
  assert.match(await browser.args(),/--headless/);
  assert.doesNotMatch(await browser.args(),/--no-sandbox/);
  const missing=await run(t,scenario,{...settings,driverPath:driver.path+'-missing'});
  assert.equal(missing.code,1,missing.text);
});

// feature: workloadKeys/firefoxBinary workloadKeys/geckodriverPath
test('Selenium starts the configured Firefox and driver',{timeout:120000,skip:skip||(!firefox||!geckodriver||process.platform==='win32')&&'needs MINIPERF_TEST_FIREFOX and MINIPERF_TEST_GECKODRIVER'},async t=>{
  const [browser,driver]=await launchers(t,firefox,geckodriver),url=await page(t);
  const scenario={browser:'Firefox',requests:[{url,actions:['assertTitle(Shop)']}]},settings={command:pytest,firefoxBinary:browser.path,geckodriverPath:driver.path,headless:true};
  const result=await run(t,scenario,settings);
  assert.equal(result.code,0,result.text);
  assert.match(await browser.args(),/-headless/);
  assert.match(await driver.args(),/--port/);
  const missing=await run(t,scenario,{...settings,geckodriverPath:driver.path+'-missing'});
  assert.equal(missing.code,1,missing.text);
});

// feature: workloadKeys/apiritif workloadKeys/auto-assert-ok
test('Apiritif fails an HTTP error unless auto-assert-ok is off',{timeout:120000,skip:!apiritif&&'Set MINIPERF_TEST_APIRITIF_PYTEST to a pytest with Apiritif'},async t=>{
  const seen=[],url=await listen(t,(req,res)=>{seen.push(req.url);res.writeHead(404).end('absent');});
  const scenario=extra=>({requests:[{url:url+'/missing'}],...extra});
  const [strict,relaxed,invalid]=await Promise.all([{},{'auto-assert-ok':false},{'auto-assert-ok':'no'}].map(extra=>run(t,scenario(extra),{command:apiritif},{executor:'apiritif'})));
  assert.equal(strict.failed,1,strict.text);
  assert.equal(relaxed.code,0,relaxed.text);
  assert.equal(relaxed.failed,0);
  assert.equal(invalid.code,1);
  assert.match(invalid.text,/auto-assert-ok/);
  assert.deepEqual(seen,['/missing','/missing']);
});
