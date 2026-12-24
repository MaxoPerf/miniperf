// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {planJourney} from '@maxoperf/miniperf';
import {explainPolicy} from '../dist/journey/twin.js';

async function plan(t,steps,top={}){
  const dir=await mkdtemp(join(process.cwd(),'.heal-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,stringify({...top,scenarios:{shop:{steps}}}));
  return ()=>planJourney(file,{explain:true})[0].resolution;
}

// covers: step policy defaults stay permissive
test('omitted ai_fallback and heal default permissively',async t=>{
  const [r]=(await plan(t,[{ai:'Click Buy'}]))();
  assert.equal(r.aiFallback,true);
  assert.deepEqual(r.heal,{maxAttempts:1,confidence:0.8,reviewDiff:true});
});
// feature: aiKeys/ai_fallback aiKeys/heal
test('ai_fallback false and a heal object resolve',async t=>{
  const [r]=(await plan(t,[{ai:{instruction:'Click Buy',ai_fallback:false,heal:{max_attempts:2,confidence:0.95,review_diff:false}}}]))();
  assert.equal(r.aiFallback,false);
  assert.deepEqual(r.heal,{maxAttempts:2,confidence:0.95,reviewDiff:false});
});
test('step-level ai_fallback applies and ai level wins',async t=>{
  const rows=(await plan(t,[{ai:'A',ai_fallback:false},{ai:{instruction:'B',ai_fallback:true},ai_fallback:false}]))();
  assert.deepEqual(rows.map(r=>r.aiFallback),[false,true]);
});
test('assert never heals: omitted and explicit forbidden both resolve forbidden',async t=>{
  const rows=(await plan(t,[{ai:{instruction:'Order is visible',mode:'runtime',action:'assert'}},
    {ai:{instruction:'Order is visible',mode:'runtime',action:'assert',heal:'forbidden'}}]))();
  assert.deepEqual(rows.map(r=>r.heal),['forbidden','forbidden']);
});
test('assert with a heal config is rejected naming the step',async t=>{
  const run=await plan(t,[{ai:{instruction:'Order is visible',mode:'runtime',action:'assert',heal:{max_attempts:1}}}]);
  assert.throws(run,/steps\[?.*assert steps cannot set heal; only 'forbidden' or omitted/s);
});
test('invalid heal and ai_fallback values are rejected',async t=>{
  assert.throws(await plan(t,[{ai:{instruction:'A',heal:'sometimes'}}]),/Invalid heal/);
  assert.throws(await plan(t,[{ai:{instruction:'A',heal:{max_attempts:0}}}]),/Invalid heal/);
  assert.throws(await plan(t,[{ai:{instruction:'A',ai_fallback:'no'}}]),/Invalid ai_fallback/);
});
test('explainPolicy returns the resolved policy',()=>{
  const r={path:'p',mode:'frozen',modeSource:'ai',aiFallback:false,heal:'forbidden'};
  assert.deepEqual(explainPolicy(r),{mode:'frozen',modeSource:'ai',aiFallback:false,heal:'forbidden'});
});
test('policy fields require journey schema 1.25.0 and validate there',async()=>{
  const {minimumVersion,validate}=await import('../dist/schemas/index.js');
  const base={version:1,execution:[{executor:'browser',scenario:'s'}]};
  const doc=ai=>({...base,scenarios:{s:{steps:[{ai}]}}});
  assert.equal(minimumVersion('journey-project',doc({instruction:'A',mode:'frozen'})),'1.25.0');
  assert.equal(minimumVersion('journey-project',doc({instruction:'A',heal:'forbidden'})),'1.25.0');
  assert.deepEqual(validate('journey-project','1.25.0',doc({instruction:'A',ai_fallback:false,heal:{max_attempts:2}})),[]);
  assert.notDeepEqual(validate('journey-project','1.25.0',doc({instruction:'A',heal:{max_attempts:0}})),[]);
  assert.notDeepEqual(validate('journey-project','1.24.0',doc({instruction:'A',mode:'frozen'})),[]);
});

// Receipt channel: a compiled action that heals appends a row with `heal` to <run>.ai.ldjson.
import {createServer} from 'node:http';
import {readdir,readFile} from 'node:fs/promises';
import {runJourney} from '@maxoperf/miniperf';
const chrome=process.env.MINIPERF_TEST_CHROME;
test('a healed browser click lands in the run receipt log',{skip:!chrome&&'Set MINIPERF_TEST_CHROME',timeout:60000},async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.heal-run-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<button onclick="document.title=1">Buy</button>'));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const file=join(dir,'shop.yaml'),out=join(dir,'out');
  await writeFile(file,stringify({browser:{executablePath:chrome,timeout:'4s'},scenarios:{shop:{steps:[
    {go:origin},{label:'Buy',click:[{css:'#gone'},{css:'button'}]}]}}}));
  await runJourney(file,{signal:AbortSignal.timeout(45000),directory:out,trustTools:true});
  const log=(await readdir(out)).find(f=>f.endsWith('.ai.ldjson'));
  assert.ok(log,'no receipt file');
  const rows=(await readFile(join(out,log),'utf8')).trim().split('\n').map(l=>JSON.parse(l));
  const row=rows.find(r=>r.heal);
  assert.equal(row.heal.axis,'deterministic');
  assert.deepEqual(row.heal.from,{css:'#gone'});
  assert.deepEqual(row.heal.to,{css:'button'});
  assert.equal(row.step,'Buy');
});
