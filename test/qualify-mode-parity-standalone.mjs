// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const cli=process.env.MINIPERF_CONTROL_CLI??fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {compileJourney}=await import(new URL('./index.js',pathToFileURL(cli)));
const {startShop}=await import(new URL('../examples/ai/flow-control/shop.mjs',pathToFileURL(cli)));
const browsers=['playwright','selenium','k6-browser'];
const all=['k6','jmeter','locust','gatling',...browsers];
const drivers=(process.env.MINIPERF_CONTROL_DRIVERS??all.join(',')).split(',');
assert.ok(drivers.length && drivers.every(d=>all.includes(d)) && new Set(drivers).size===drivers.length);
for(const driver of drivers) test(driver+' standalone compiled branches replay offline', {timeout:300000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'standalone-compiled-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const shop=await startShop(); t.after(shop.close);
  const browser=browsers.includes(driver), file=join(dir,'shop.yaml'), output=join(dir,'export');
  const observe=(state)=>browser?{go:shop.page(state,{name:state})}:{request:{url:shop.http(state,{name:state}),status:202}};
  const effect=name=>browser?{go:shop.effect(name)}:{request:{url:shop.effect(name),status:200}};
  const steps=['pending','confirmed'].flatMap(state=>[observe(state),{if:{ai:'Is the order confirmed?',mode:'compiled'},then:[effect('ship')],else:[effect('hold')]}]);
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:browser?'browser':'http',driver}],scenarios:{shop:{steps}}}));
  const predicate=browser?{version:1,domain:'browser',cases:[{test:{kind:'element',role:'heading',name:'Order status: confirmed'},value:true}]}:
    {version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};
  await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate})}});
  const lock=await readFile(join(dir,'shop.lock.yaml'),'utf8');
  // Whitelist only native tool paths: no provider credentials or inherited runtime authority.
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:tmpdir(),JAVA_HOME:process.env.JAVA_HOME};
  for(const key of ['MINIPERF_K6_PATH','MINIPERF_JMETER_PATH','MINIPERF_LOCUST_PATH','MINIPERF_GATLING_PATH','MINIPERF_GATLING_JAVA_HOME','MINIPERF_GATLING_PROJECT','MINIPERF_GATLING_MAVEN_REPOSITORY','MINIPERF_TEST_CHROME']) if(process.env[key])env[key]=process.env[key];
  const run=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{cwd:dir,env,timeout:240000,signal:t.signal});
  await run('compile',file,'--executor',driver,'--frozen','--output',output);
  assert.deepEqual(shop.events,[]);
  const result=JSON.parse((await run('runtime','serve',file,'--export',output,'--frozen','--allow-generated','--json')).stdout);
  assert.equal(result.executor,driver); assert.equal(result.completed,1);
  assert.deepEqual(shop.events,['pending','hold','confirmed','ship']);
  const decisions=result.receipts.filter(r=>r.event==='decision');
  assert.deepEqual(decisions.map(r=>r.value),[false,true]);
  assert.ok(decisions.every(r=>r.decisions===0 && r.chargeStatus==='unbilled'));
  assert.equal(await readFile(join(dir,'shop.lock.yaml'),'utf8'),lock);
  const tier=browser&&driver!=='k6-browser'?'step':'request';
  const original=JSON.parse((await run('inspect',result.directory,'--tier='+tier)).stdout);
  const imported=join(dir,'imported'), config=join(dir,'replay.json');
  await writeFile(config,JSON.stringify({settings:{'artifacts-dir':imported},scenarios:{shop:{}},execution:[{executor:'external-results-loader',scenario:'shop','data-format':'miniperf-ldjson','data-file':join(result.directory,'maxoperf-kpis.ldjson'),'errors-file':join(result.directory,'maxoperf-errors.ldjson')}]}));
  await run('-n',config,'--quiet');
  assert.deepEqual(JSON.parse((await run('inspect',imported,'--tier='+tier)).stdout).summary,original.summary);
  assert.deepEqual(shop.events,['pending','hold','confirmed','ship']);
});
