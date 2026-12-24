// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {Client} from './mcp-client.mjs';
import {promisify} from 'node:util';

const browsers=['playwright','selenium','k6-browser'];
const drivers=['k6','jmeter','locust','gatling',...browsers];
const selected=(process.env.MINIPERF_CONTROL_DRIVERS??drivers.join(',')).split(',');
assert.equal(new Set(selected).size,selected.length,'Duplicate control driver');
const cli=process.env.MINIPERF_CONTROL_CLI??fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {planJourney,inspectControlReceipts}=await import(new URL('./index.js',pathToFileURL(cli)));
const live=process.env.MINIPERF_LIVE_CONTROLS==='codex';
if(live)assert.ok(process.env.LIVE_MODEL,'Set LIVE_MODEL for the installed Codex provider');

for(const driver of selected){
  assert.ok(drivers.includes(driver),'Unknown control driver '+driver);
  test(driver+' checks frozen decisions against observed shop effects',{timeout:240000},async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'control-effects-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const run=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{cwd,timeout:120000,signal:t.signal});
    const browser=browsers.includes(driver);
    const paths=[],calls=[];
    const server=createServer(async(req,res)=>{
      if(req.method==='POST'&&req.url==='/v1/chat/completions'){
        let body='';
        for await(const chunk of req)body+=chunk;
        const content=JSON.parse(body).messages.at(-1).content;
        const text=typeof content==='string'?content:content.find(item=>item.type==='text').text;
        const {evidence}=JSON.parse(text);
        calls.push(evidence.observationId);
        const decision=paths.at(-1)==='/missing'?
          {schemaVersion:3,kind:'uncertain',observationId:evidence.observationId}:
          {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:paths.at(-1)==='/ready'};
        res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
          choices:[{message:{role:'assistant',content:JSON.stringify({decision})},finish_reason:'stop'}]
        }));
        return;
      }
      if(req.url!=='/favicon.ico')paths.push(req.url);
      const message=req.url==='/missing'?'Inventory information could not be loaded.':
        req.url==='/ready'?'Three left in this size, ready for pickup today.':'We can email you when this size returns.';
      const title='Blue raincoat · $49. '+message;
      const html='<h1>'+title+'</h1><a id="buy" href="/buy">Buy</a> <a id="notify" href="/notify">Notify me</a>';
      res.writeHead(browser?200:202,{'content-type':browser?'text/html':'text/plain'}).end(browser?html:title);
    }).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin='http://127.0.0.1:'+server.address().port;
    const steps=['waiting','ready'].flatMap(id=>{
      const request=name=>({id:id+'-'+name,request:{url:origin+'/'+name,status:202}});
      const action=name=>browser?{click:'#'+name}:request(name);
      return [browser?{go:origin+'/'+id}:request(id),
        {if:{ai:'Is this size available for purchase now?'},then:[action('buy')],else:[action('notify')]}];
    });
    const file='shop.yaml';
    const execution=[{scenario:'shop',executor:browser?'browser':'http',driver}];
    await writeFile(join(cwd,file),JSON.stringify({version:1,execution,scenarios:{shop:{steps}}}));
    const local=['--runtime-provider','local','--runtime-model','fixture','--runtime-endpoint',origin+'/v1'];
    const plan=planJourney(join(cwd,file),{explain:true});
    const client=new Client({name:'control-effects',version:'1.0.0'},{capabilities:{}});
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',cwd],stderr:'pipe'}));
    const query=async(name,path)=>{
      const result=await client.callTool({name,arguments:{path}});
      assert.ok(!result.isError,result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const review=await query('flow_resolve',file);
    assert.deepEqual(review.scenarios,plan);
    assert.equal(plan[0].runtimeAI.peakDemand,2);
    const doctor=JSON.parse((await run('doctor',file,'--json','--provider','local','--model','fixture',
      '--endpoint',origin+'/v1')).stdout);
    assert.equal(doctor.ok,true);
    assert.equal(doctor.estimate.maxRequests,2);
    assert.ok(doctor.checks.some(c=>c.name==='driver'&&c.detail.includes(driver)));
    await run('compile',file);
    const args=['run',file,'--executor',driver,'--allow-generated','--frozen','--output','out','--json'];
    await assert.rejects(run(...args,'--strict-replay',...local),/Strict replay/);
    assert.deepEqual({paths,calls},{paths:[],calls:[]});
    const provider=live?['--runtime-provider','codex','--runtime-model',process.env.LIVE_MODEL]:local;
    await run(...args,...provider);
    assert.deepEqual(paths,['/waiting','/notify','/ready','/buy']);
    if(!live)assert.equal(new Set(calls).size,2);
    assert.equal(calls.length,live?0:2);
    const files=(await readdir(join(cwd,'out'))).filter(name=>name.endsWith('.ai.ldjson'));
    assert.equal(files.length,1);
    const path=join('out',files[0]);
    const {stdout}=await run('inspect',path,'--json');
    const report=JSON.parse(stdout);
    const {receipts}=report;
    assert.deepEqual(inspectControlReceipts(await readFile(join(cwd,path),'utf8')),report);
    assert.deepEqual(await query('results_explain',path),report);
    const assistant=await run('assistant','explain','--results',path);
    assert.deepEqual(JSON.parse(assistant.stdout).results,report);
    assert.deepEqual(receipts.map(r=>r.event),['decision','terminal','decision','terminal']);
    assert.deepEqual(receipts.filter(r=>r.event==='decision').map(r=>r.value),[false,true]);
    for(const i of [0,2]){
      assert.ok(receipts[i].visitId);
      assert.equal(receipts[i].visitId,receipts[i+1].visitId);
      assert.deepEqual(receipts[i+1].skippedSlots,[i?'else':'then']);
    }
    // No evidence is different from evidence of no stock. Refusing to answer
    // must stop before both downstream links and leave an inspectable result.
    const missing=browser?{go:origin+'/missing'}:{id:'missing',request:{url:origin+'/missing',status:202}};
    await writeFile(join(cwd,file),JSON.stringify({version:1,execution,scenarios:{shop:{steps:[missing,steps[1]]}}}));
    await run('compile',file);
    await assert.rejects(run('run',file,'--executor',driver,'--allow-generated','--frozen','--output','unknown','--json',...provider),
      error=>error.code===1);
    assert.deepEqual(paths,['/waiting','/notify','/ready','/buy','/missing']);
    assert.equal(calls.length,live?0:3);
    const failed=(await readdir(join(cwd,'unknown'))).filter(name=>name.endsWith('.ai.ldjson'));
    assert.equal(failed.length,1);
    const failure=await query('results_explain',join('unknown',failed[0]));
    assert.deepEqual(failure.receipts.map(row=>[row.event,row.reasonCode,row.value]),[
      ['decision','RUNTIME_AI_DECISION_UNCERTAIN',undefined],['terminal','RUNTIME_AI_DECISION_UNCERTAIN',undefined]
    ]);
    assert.deepEqual(failure.receipts[1].skippedSlots,['then','else']);
    // The exported native artifact must also stop on an abstention before either effect.
    // Use the fixture provider even in live qualification so this negative is deterministic.
    await run('compile',file,'--executor',driver,'--frozen','--output','standalone');
    const before=paths.length, callsBefore=calls.length;
    await assert.rejects(run('runtime','serve',file,'--export','standalone','--frozen',
      '--allow-generated','--json',...local), error=>error.code===1);
    assert.deepEqual(paths.slice(before),['/missing']);
    assert.equal(calls.length,callsBefore+1);
    t.diagnostic(JSON.stringify({driver,provider:live?'codex':'fixture',paths,decisions:2,abstentions:2}));
  });
}
