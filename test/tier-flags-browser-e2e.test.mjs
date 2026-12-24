// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {stringify} from 'yaml';

const chrome=process.env.MINIPERF_TEST_CHROME,xvfb='/usr/bin/xvfb-run',cli=resolve('dist/cli.js');
const options={timeout:60000,skip:(!chrome||process.platform==='win32')&&'Set MINIPERF_TEST_CHROME on Linux or macOS'};

async function serve(t,handle){
  const server=createServer(handle);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return server.address().port;
}
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'browser-flags-')),env={...process.env,HOME:dir,XDG_CONFIG_HOME:dir};
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  const run=(...args)=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env,timeout:40000},
    (error,stdout,stderr)=>done({code:error?error.code:0,stdout,stderr})));
  return {dir,env,run};
}
/** `browser serve`. `say` types a command and returns the session that it prints. */
async function session(t,{dir,env},wrapper,...flags){
  const child=spawn(wrapper[0]??process.execPath,[...wrapper.slice(1),...wrapper.length?[process.execPath]:[],cli,'browser','serve','chrome','--lease','50s',...flags],{cwd:dir,env});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator](),exited=once(child,'exit');
  const next=async()=>JSON.parse((await lines.next()).value);
  const close=()=>{if(child.exitCode===null)child.stdin.write('close\n');return exited;};
  t.after(close);
  return {info:await next(),say:command=>{child.stdin.write(command+'\n');return next();},close};
}

// feature: cliFlags/headed cliFlags/cdp cliFlags/browser-cdp cliFlags/browser-endpoint
test('journeys share the visible browser that browser serve opened, over both transports',{
  ...options,skip:options.skip||!existsSync(xvfb)&&'Needs xvfb-run'
},async t=>{
  const place=await setup(t),{dir,env,run}=place;
  let visits=0;
  const port=await serve(t,(req,res)=>{
    if(req.url==='/')visits++;
    res.setHeader('content-type','text/html').end('<h1>Shop</h1>');
  });
  await writeFile(join(dir,'shop.yaml'),stringify({scenarios:{shop:{steps:[{go:'http://127.0.0.1:'+port+'/'},{assertText:{css:'h1',expected:'Shop'}}]}}}));
  const {info,say,close}=await session(t,place,[xvfb,'-a'],'--headed','--cdp');
  assert.deepEqual(info.protocols,{playwright:true,cdp:true,webdriver:false});
  // Only a browser with a window can be taken over.
  assert.equal((await say('takeover')).state,'takenOver');
  assert.equal((await say('resume')).state,'running');
  Object.assign(env,{CDP:info.cdpEndpoint,SOCKET:info.endpoint});
  for(const flag of [['--browser-cdp','CDP'],['--browser-endpoint','SOCKET']]){
    const {code,stderr}=await run('run','shop.yaml','--frozen','--json',...flag);
    assert.equal(code,0,stderr);
  }
  assert.equal(visits,2);
  const wrong=await run('run','shop.yaml','--frozen','--browser-endpoint','CDP','--browser-cdp','CDP');
  assert.match(wrong.stderr,/one remote browser/);
  await close();
  const gone=await run('run','shop.yaml','--frozen','--browser-cdp','CDP');
  assert.notEqual(gone.code,0);
  assert.equal(visits,2);
});

// feature: cliFlags/webdriver
test('browser serve --webdriver starts the named driver and stops when it cannot',options,async t=>{
  const place=await setup(t),{dir,env,run}=place;
  // A stand-in for chromedriver. It answers with the port that it was told to use.
  env.MINIPERF_CHROMEDRIVER=join(dir,'driver.mjs');
  await writeFile(env.MINIPERF_CHROMEDRIVER,'#!'+process.execPath+`
import {createServer} from 'node:http';
const port=Number(process.argv[2].replace('--port=',''));
createServer((req,res)=>res.end(JSON.stringify({value:{ready:true,port,url:req.url}}))).listen(port,'127.0.0.1');\n`,{mode:0o700});
  const {info}=await session(t,place,[],'--webdriver');
  assert.deepEqual(info.protocols,{playwright:true,cdp:true,webdriver:true});
  assert.equal((await (await fetch(new URL('status',info.webdriver.endpoint))).json()).value.ready,true);
  env.MINIPERF_CHROMEDRIVER=join(dir,'missing');
  const refused=await run('browser','serve','chrome','--webdriver');
  assert.equal(refused.code,1);
  assert.match(refused.stderr,/Set MINIPERF_CHROMEDRIVER/);
});

// feature: cliFlags/frame-origin
test('record --frame-origin keeps what was typed in that frame',options,async t=>{
  const {dir,run,env}=await setup(t);
  const child=await serve(t,(req,res)=>res.setHeader('content-type','text/html').end('<input id=query>'));
  // Another port is another origin. Another host would move the frame to its own process, where Chrome 131 hides it from the test.
  const origin='http://127.0.0.1:'+child;
  const top=await serve(t,(req,res)=>res.setHeader('content-type','text/html').end('<iframe id=pay src="'+origin+'/"></iframe>'));
  const record=async(name,...flags)=>{
    const wrapper=join(dir,name+'.sh'),profile=join(dir,name+'.profile');
    // Headless, with a port through which the test types. Chrome picks it and names it in its profile folder.
    await writeFile(wrapper,`#!/bin/sh
for arg; do case "$arg" in --user-data-dir=*) printf %s "\${arg#*=}" > '${profile}';; esac; done
exec "${chrome}" "$@" --headless=new --remote-debugging-port=0\n`,{mode:0o700});
    const recorder=spawn(process.execPath,[cli,'record','http://127.0.0.1:'+top+'/','--output',name+'.yaml','--executable',wrapper,...flags],{cwd:dir,env});
    t.after(()=>recorder.kill('SIGKILL'));
    let stderr='';
    recorder.stderr.on('data',data=>stderr+=data);
    const exited=once(recorder,'exit');
    while(!stderr.includes('Recording.')){
      assert.equal(recorder.exitCode,null,stderr);
      await delay(100);
    }
    const [port]=(await readFile(join(await readFile(profile,'utf8'),'DevToolsActivePort'),'utf8')).split('\n');
    const driver=await chromium.connectOverCDP('http://127.0.0.1:'+port);
    const pages=driver.contexts().flatMap(context=>context.pages());
    const page=pages.find(page=>page.url()==='http://127.0.0.1:'+top+'/');
    assert.ok(page,'open pages: '+pages.map(page=>page.url()));
    const field=page.frameLocator('#pay').locator('#query');
    await field.fill('boots');
    await field.blur();
    await delay(500);
    recorder.kill('SIGINT');
    return {code:(await exited)[0],stderr};
  };
  const saved=await record('bound','--frame-origin',origin);
  assert.equal(saved.code,0,saved.stderr);
  const yaml=await readFile(join(dir,'bound.yaml'),'utf8');
  assert.match(yaml,/value: boots/);
  assert.ok(yaml.includes('frameOrigin: '+origin),yaml);
  const unbound=await record('unbound');
  assert.equal(unbound.code,1);
  assert.match(unbound.stderr,/trust one child origin with --frame-origin/);
  assert.equal(existsSync(join(dir,'unbound.yaml')),false);
  assert.match((await run('record','http://127.0.0.1:'+top+'/','--output','other.yaml','--frame-origin',origin+'/pay')).stderr,/bare HTTP\(S\) origin/);
});

// feature: cliFlags/deterministic cliFlags/baseline cliFlags/update-baseline
test('a deterministic run freezes the clock and fails on a page that left its baseline',options,async t=>{
  const {dir,run}=await setup(t),clocks=[];
  let color='green';
  const port=await serve(t,(req,res)=>{
    if(req.url.startsWith('/clock'))clocks.push(req.url);
    res.setHeader('content-type','text/html').end('<body style="background:'+color+'"><script>fetch("/clock?"+Date.now()+"&"+Math.random())</script>');
  });
  await writeFile(join(dir,'shop.yaml'),stringify({browser:{executablePath:chrome},scenarios:{shop:{steps:[{go:'http://127.0.0.1:'+port+'/'}]}}}));
  const go=(...flags)=>run('run','shop.yaml','--frozen','--json','--trust-tools',...flags);
  const first=await go('--deterministic','--baseline','main');
  assert.equal(first.code,0,first.stderr);
  assert.ok(existsSync(join(dir,'.miniperf/baselines/main')));
  color='red';
  const drifted=await go('--deterministic','--baseline','main');
  assert.equal(drifted.code,3,drifted.stderr);
  assert.match(drifted.stderr,/shop: step \d changed 100\.0% of frame/);
  assert.equal((await go('--deterministic','--baseline','main','--update-baseline')).code,0);
  assert.equal((await go('--deterministic','--baseline','main')).code,0);
  assert.equal(clocks.length,4);
  assert.equal(new Set(clocks).size,1,clocks.join());
  assert.match(clocks[0],new RegExp('\\?'+Date.UTC(2026,0,1)+'&'));
  assert.match((await go('--baseline','main')).stderr,/only with --deterministic/);
});
