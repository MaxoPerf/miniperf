// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {journeyCommand} from '../dist/journey/cli.js';

import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Readable,PassThrough} from 'node:stream';
import {Client} from './mcp-client.mjs';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {validate,inspectControlReceipts,editJourney,inspectJourney,compileJourney,runJourney,planJourney,previewJourneyFreeze,freezeJourney} from '@maxoperf/miniperf';
import {serveLanguage} from '../dist/editor/lsp.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const command=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{timeout:20000});
test('strict replay requires a frozen run and rejects live options before execution', async () => {
  await assert.rejects(journeyCommand('run',['missing.yaml','--strict-replay']), /strict-replay.*frozen/i);
  await assert.rejects(journeyCommand('run',['missing.yaml','--strict-replay','--frozen','--live']), /strict-replay.*live/i);
  await assert.rejects(journeyCommand('run',['missing.yaml','--strict-replay','--frozen','--evaluate-runtime']), /evaluate-runtime/i);
});

test('inspection indexes steps inside switch cases', async () => {
  const text = 'version: 1\nscenarios:\n  main:\n    steps:\n      - switch: {ai: "Status?"}\n        cases:\n          ready:\n            - click: "#ok"\n          pending: []\n';
  const result = inspectJourney(text);
  assert.deepEqual(result.steps[1].path, ['scenarios','main','steps',0,'cases','ready',0]);
});

test('inspection indexes a while body', async () => {
  const text = 'version: 1\nscenarios:\n  main:\n    steps:\n      - while: {ai: "Continue?"}\n        steps:\n          - click: "#ok"\n';
  assert.deepEqual(inspectJourney(text).steps[1].path, ['scenarios','main','steps',0,'steps',0]);
});

test('terminal plan shows each control path and bound without inference', {timeout:60000},async t => {
  const dir = await mkdtemp(join(tmpdir(),'control-plan-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file=join(dir,'plan.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps:[{if:{ai:'Visible?'},then:[{click:'#ok'}]}]}}}));
  const {stdout}=await command('plan',file);
  assert.match(stdout,/steps\[0\].*if.*decide/);
  const plan=JSON.parse((await command('plan',file,'--json')).stdout);
  assert.equal(plan.schemaVersion,'1.1.0');
  assert.deepEqual(validate('journey-plan',plan.schemaVersion,plan),[]);
  assert.equal(plan.scenarios[0].controls[0].kind,'if');
  assert.equal(plan.scenarios[0].runtimeAI.peakDemand,1);
  assert.equal('question' in plan.scenarios[0].controls[0],false);
  for(const driver of ['playwright','selenium','k6-browser']){
    const steps=[{go:'https://example.test/'},{if:{ai:'Visible?'},then:[{click:'#ok'}]}];
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
    for(const explain of [false,true]){
      const scenarios=planJourney(file,{explain});
      assert.equal(scenarios[0].browserDriver,driver);
      assert.deepEqual(validate('journey-plan','1.1.0',{...plan,scenarios}),[]);
    }
  }
  plan.scenarios[0].browserDriver='k6';
  assert.notDeepEqual(validate('journey-plan','1.1.0',plan),[]);
  delete plan.scenarios[0].browserDriver;
  plan.scenarios[0].controls[0].mode='act';
  assert.notDeepEqual(validate('journey-plan','1.1.0',plan),[]);
});

async function shop(t){
  const root=await mkdtemp(join(tmpdir(),'control-shop-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    res.writeHead(200,{'content-type':'application/json'}).end('{"ready":false}');
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port;
  const file=join(root,'shop.yaml');
  const text=`version: 1
execution: [{scenario: shop, executor: http}]
scenarios:
  shop:
    steps:
      - request: {url: "${base}/order"}
      - if: {ai: "Private question?"}
        then:
          - request: {url: "${base}/receipt"}
        else:
          - request: {url: "${base}/review"}
`;
  await writeFile(file,text);
  return {file,root,text,base,hits,options:{signal:t.signal,directory:join(root,'out'),frozen:true}};
}

test('editor hover shows the offline grant and bound on a control only', {timeout:30000},async t=>{
  const {file,text,hits}=await shop(t);
  const textDocument={uri:pathToFileURL(file).href,text};
  const frames=[
    {id:1,method:'initialize',params:{}},
    {method:'textDocument/didOpen',params:{textDocument}},
    ...[6,8].map(line=>({id:line,method:'textDocument/hover',params:{textDocument,position:{line,character:10}}}))
  ].map(msg=>{
    const body=JSON.stringify({jsonrpc:'2.0',...msg});
    return Buffer.from('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
  });
  const output=new PassThrough();
  await serveLanguage(Readable.from(frames),output);
  const results=output.read().toString().split(/Content-Length: \d+\r\n\r\n/).slice(1).map(s=>JSON.parse(s));
  assert.equal(results[0].result.capabilities.hoverProvider,true);
  assert.deepEqual(results[1].params.diagnostics,[]);
  const hover=results[2].result.contents;
  assert.equal(hover.kind,'plaintext');
  assert.match(hover.value,/steps\[1\].*if/);
  assert.match(hover.value,/decide.*http/i);
  assert.match(hover.value,/peak.*1.*30/i);
  assert.doesNotMatch(hover.value,/Private question|127\.0\.0\.1/);
  assert.equal(results[3].result,null);
  assert.deepEqual(hits,[]);
});

test('same edit and live requirement survive SDK, CLI, local MCP review and frozen archive', {timeout:60000},async t=>{
  const {root,file,text,hits,options}=await shop(t);
  const help=await command('project','import-ai','--help');
  assert.match(help.stdout,/@runtime If/);
  const edited=editJourney(text,[{path:[...inspectJourney(text).steps[1].path,'if','ai'],value:'Private revision?'}]);
  await writeFile(file,edited);
  const [plan]=planJourney(file,{explain:true});
  assert.equal(plan.runtimeAI.peakDemand,1);
  assert.equal(plan.runtimeAI.controls[0].evidence,'http');
  assert.equal(plan.runtimeAI.controls[0].mode,'decide');
  const {stdout}=await command('plan',file,'--explain','--json');
  assert.deepEqual(JSON.parse(stdout).scenarios,[plan]);
  const client=await mcp(t,root);
  const call=(name,extra={})=>client.callTool({name,arguments:{path:'shop.yaml',...extra}});
  const review=await call('flow_resolve');
  assert.ok(!review.isError,review.content[0].text);
  assert.deepEqual(JSON.parse(review.content[0].text).scenarios,[plan]);
  assert.doesNotMatch(stdout+review.content[0].text,/Private revision|127\.0\.0\.1/);
  await compileJourney(file,{signal:t.signal});
  const verified=await call('journey_compile',{frozen:true});
  assert.ok(!verified.isError,verified.content[0].text);
  assert.deepEqual(JSON.parse(verified.content[0].text).scenarios[0].controls,plan.controls);
  const preview=await previewJourneyFreeze(file);
  assert.equal(preview.runtimeAI.mode,'decide');
  const snapshot=join(root,'snapshot');
  const archive=await freezeJourney(file,snapshot,preview.revision);
  assert.deepEqual(planJourney(join(snapshot,archive.entry))[0].controls,plan.controls);
  await assert.rejects(runJourney(file,options),/explicit runtime provider/);
  await writeFile(file,text);
  const stale=await call('journey_compile',{frozen:true});
  assert.equal(stale.isError,true);
  assert.match(stale.content[0].text,/stale/i);
  assert.deepEqual(hits,[]);
});

// feature: cliFlags/strict-replay
test('strict replay identifies a nested flow without starting the target, driver or provider', {timeout:60000},async t=>{
  const {root,file,text,hits,options}=await shop(t);
  const flow=join(root,'lookup.yaml');
  await writeFile(flow,'steps:\n'+text.split('    steps:\n')[1]);
  await writeFile(file,text.split('    steps:\n')[0]+'    steps: [{use: "./lookup.yaml"}]\n');
  await compileJourney(file,{signal:t.signal});
  let calls=0;
  const fail=()=>{calls++;throw Error('must not start');};
  const source=/Strict replay.*steps\[1\].*lookup\.yaml/;
  await assert.rejects(runJourney(file,{...options,strictReplay:true,runtimeProvider:{decideControl:fail},onExecutionStart:fail}),source);
  await assert.rejects(command('run',file,'-frozen','-strict-replay','-json'),error=>{
    assert.match(error.stderr,source);
    const report=JSON.parse(error.stdout);
    assert.deepEqual(validate('run-error',report.schemaVersion,report),[]);
    assert.match(report.error,source);
    return true;
  });
  assert.deepEqual([calls,...hits],[0]);
  await writeFile(file,text.split('      - if:')[0]);
  await compileJourney(file,{signal:t.signal});
  const ok=await command('run',file,'--frozen','--strict-replay','--output',options.directory,'--json');
  assert.equal(JSON.parse(ok.stdout).completed,1);
  assert.deepEqual(hits,['/order']);
});

test('authorized frozen HTTP run reports false, skipped arm and unknown charge to local clients', {timeout:60000},async t=>{
  const {root,file,text,hits,options}=await shop(t);
  await compileJourney(file,{signal:t.signal});
  let calls=0;
  const provider=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const prompt=JSON.parse(body).messages.at(-1).content;
    const observationId=JSON.parse(prompt).evidence.observationId;
    calls++;
    const decision={schemaVersion:3,kind:'decision',observationId,value:false};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      choices:[{message:{role:'assistant',content:JSON.stringify({decision})},finish_reason:'stop'}]
    }));
  }).listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(()=>new Promise(done=>provider.close(done)));
  const endpoint='http://127.0.0.1:'+provider.address().port+'/v1';
  const args=['run',file,'--frozen','--runtime-provider','local','--runtime-model','fixture','--runtime-endpoint',endpoint,'--output',options.directory];
  const plain=await command(...args,'--plain');
  assert.equal(calls,1);
  assert.deepEqual(hits,['/order','/review']);
  assert.match(plain.stdout,/steps\[1\].*attempt 1.*false.*charge unknown/);
  assert.match(plain.stdout,/terminal.*skipped then/);
  const receipts=(await readdir(options.directory)).find(name=>name.endsWith('.ai.ldjson'));
  const path='out/'+receipts;
  const raw=await readFile(join(root,path),'utf8');
  const report=inspectControlReceipts(raw);
  assert.equal(report.receipts.length,2);
  const [decision,terminal]=report.receipts;
  assert.equal(decision.value,false);
  assert.equal(decision.chargeStatus,'unknown');
  assert.equal(decision.aiMs>=0,true);
  assert.deepEqual(terminal.skippedSlots,['then']);
  assert.equal(terminal.visitId,decision.visitId);
  assert.equal(terminal.observationId,decision.observationId);
  assert.deepEqual(JSON.parse((await command('inspect',join(root,path),'--json')).stdout),report);
  assert.match((await command('inspect',join(root,path),'-plain')).stdout,/terminal.*skipped then/);
  const assistant=await promisify(execFile)(process.execPath,[cli,'assistant','explain','--results',path],{cwd:root,timeout:20000});
  assert.deepEqual(JSON.parse(assistant.stdout).results,report);
  const client=await mcp(t,root);
  const read=path=>client.callTool({name:'results_explain',arguments:{path}});
  const missing=await read('missing.ai.ldjson');
  assert.equal(missing.isError,true);
  assert.equal(missing.content[0].text.includes(root),false);
  const result=await read(path);
  assert.ok(!result.isError,result.content[0].text);
  assert.deepEqual(JSON.parse(result.content[0].text),report);
  assert.doesNotMatch(plain.stdout+assistant.stdout+result.content[0].text,/Private question|127\.0\.0\.1|Step 2/);
  await writeFile(join(root,'bad.ai.ldjson'),raw.replace('"mode":"decide"','"mode":"decide","mode":"decide"'));
  assert.equal((await read('bad.ai.ldjson')).isError,true);
  assert.equal((await read('../bad.ai.ldjson')).isError,true);
  assert.equal(calls,1);
  // A legacy assertion in the other arm must never grant the new control provider access.
  await writeFile(file,text.replace('        else:', '          - ai: {mode: runtime, action: assert, instruction: Check order}\n        else:'));
  await compileJourney(file,{signal:t.signal});
  await assert.rejects(promisify(execFile)(process.execPath,[cli,'run',file,'--frozen','--output',join(root,'unauthorized'),'--json'],{
    timeout:20000,env:{...process.env,MINIPERF_RUNTIME_PROVIDER:'local',MINIPERF_RUNTIME_MODEL:'fixture',MINIPERF_RUNTIME_ENDPOINT:endpoint}
  }),/explicit runtime provider/);
  assert.deepEqual(hits,['/order','/review']);
  assert.equal(calls,1);
  const json=await command(...args.slice(0,-1),join(root,'second'),'--progress','--json');
  const streamed=json.stderr.trim().split('\n').map(line=>JSON.parse(line).runtimeReceipt).filter(Boolean);
  assert.deepEqual(streamed.map(r=>r.event),['decision','terminal']);
  assert.equal(streamed[0].value,false);
  assert.deepEqual(streamed[1].skippedSlots,['then']);
  assert.equal(streamed[0].chargeStatus,'unknown');
  assert.equal(calls,2);
});

// integration feature: errorCodes/RUNTIME_AI_DECISION_INVALID
test('failed decision keeps a distinct terminal without inventing a value', {timeout:30000},async t=>{
  const {file,hits,options}=await shop(t);
  await compileJourney(file,{signal:t.signal});
  const rows=[];
  await assert.rejects(runJourney(file,{...options,onRuntimeReceipt:row=>rows.push(row),runtimeProvider:{
    async decideControl(_question,{observationId}){return {schemaVersion:3,kind:'decision',observationId,value:'false'};}
  }}));
  assert.deepEqual(hits,['/order']);
  assert.equal(rows[1].reasonCode,'RUNTIME_AI_DECISION_INVALID');
  const project=data=>inspectControlReceipts(data.map(row=>JSON.stringify({...row,step:'private step',response:'private body'})).join('\n')+'\n');
  const report=project(rows);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  assert.deepEqual(report.receipts.map(row=>[row.event,row.outcome,row.value]),[
    ['decision','operational_failure',undefined],['terminal','operational_failure',undefined]]);
  const {describeReceipt}=await import('../dist/terminal/report.js');
  const terminal=report.receipts[1];
  assert.ok(describeReceipt(terminal).includes('run '+terminal.runId));
  for(const [reasonCode,advice] of [
    ['RUNTIME_AI_DECISION_INVALID',/boolean.*label/],
    ['RUNTIME_AI_DECISION_UNCERTAIN',/evidence/],
    ['RUNTIME_AI_ATTEMPTS_EXHAUSTED',/attempt limit/],
    ['RUNTIME_AI_RECEIPT_UNCONFIRMED',/check.*charges/i]
  ])assert.match(describeReceipt({...terminal,reasonCode}),advice);
  assert.throws(()=>project([rows[0]]),/incomplete/i);
  assert.throws(()=>project([rows[0],{...rows[1],chargeStatus:'unbilled'}]),/invalid/i);
  assert.throws(()=>project([rows[0],{...rows[1],attempt:0}]),/invalid/i);
});

async function mcp(t,root){
  const client=new Client({name:'control-review',version:'1.0.0'},{capabilities:{}});
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',root],stderr:'pipe'}));
  return client;
}

test('editor and flow detachment preserve an inactive case and report its source line', {timeout:30000},async t=>{
  const {root,file,hits}=await shop(t);
  const {diagnoseProject,controlHover}=await import('../dist/editor/project.js');
  const {compareFlowRewrite}=await import('@maxoperf/miniperf');
  await writeFile(join(root,'later.yaml'),'steps: [{click: {css: "#later"}}]');
  const text=`version: 1
scenarios:
  shop:
    steps:
      - switch: {ai: "State?"}
        cases:
          ready: []
          in-stock:
            - use: ./later.yaml
            - wait-for: {ai: "Done?", max-attempts: 2, timeout: 2s}
`;
  await writeFile(file,text);
  assert.deepEqual(diagnoseProject(text,file),[]);
  assert.match(controlHover(text,file,{line:9,character:15}).contents.value,/cases\.in-stock\[1\].*2 attempts/);
  const path='steps[0].cases.in-stock[0]';
  assert.match(compareFlowRewrite(file,'shop',path).after,/#later/);
  const issue=diagnoseProject(text.replace('Done?','${late}'),file)[0];
  assert.equal(issue.range.start.line,9,issue.message);
  assert.throws(()=>compareFlowRewrite(file,'shop','steps[0].cases.__proto__[0]'));
  assert.deepEqual(hits,[]);
});

test('receipt inspection correlates attempts, observations and verdicts within each visit',()=>{
  const base={mode:'decide',runId:'run',visitId:'a',scenario:'shop',browser:'chrome',userId:1,iteration:1,
    loop:[],path:'steps[0]',chargeStatus:'unknown',aiMs:1,actionMs:0};
  const first={...base,event:'decision',attempt:1,observationId:'obs',value:false,outcome:'passed',reasonCode:'decided',decisions:1};
  const failure={...base,event:'decision',attempt:2,outcome:'operational_failure',reasonCode:'RUNTIME_AI_EVIDENCE_UNAVAILABLE',decisions:0};
  const terminal={...failure,event:'terminal',aiMs:0,bodyCount:0,skippedSlots:[],observationId:'obs'};
  const passed={...terminal,attempt:1,outcome:'passed',reasonCode:'RUNTIME_AI_CONTROL_PASSED'};
  const inspect=(...rows)=>inspectControlReceipts(rows.map(r=>JSON.stringify(r)).join('\n')+'\n').receipts;
  const other=row=>({...row,visitId:'b',observationId:'obs-b'});
  assert.equal(inspect(first,other(first),failure,other(passed),terminal).length,5);
  const compiled={...first,visitId:'compiled',chargeStatus:'unbilled',decisions:0,aiMs:0};
  const compiledEnd={...passed,visitId:'compiled',chargeStatus:'unbilled'};
  assert.equal(inspect(first,compiled,passed,compiledEnd).length,4);
  assert.throws(()=>inspect({...first,decisions:0},passed),/decision/);
  assert.throws(()=>inspect({...compiled,aiMs:1},compiledEnd),/decision/);
  assert.throws(()=>inspect({...compiled,decisions:1},compiledEnd),/decision/);
  assert.throws(()=>inspect(compiled,{...compiledEnd,chargeStatus:'unknown'}),/terminal/);
  assert.throws(()=>inspect(first,failure,{...terminal,observationId:'obs-b'}),/terminal/);
  for(const delta of [{decisions:0},{reasonCode:'RUNTIME_AI_TIMEOUT'},{reasonCode:'RUNTIME_AI_CONTROL_PASSED'}])
    assert.throws(()=>inspect({...first,...delta},passed),/decision/);
  for(const reasonCode of ['decided','RUNTIME_AI_CONTROL_PASSED']){
    assert.throws(()=>inspect(first,{...failure,reasonCode},terminal),/decision/);
    assert.throws(()=>inspect(first,failure,{...terminal,reasonCode}),/terminal/);
  }
  for(const reasonCode of ['RUNTIME_AI_TIMEOUT','RUNTIME_AI_RECEIPT_UNCONFIRMED','decided'])
    assert.throws(()=>inspect(first,{...passed,reasonCode}),/terminal/);
});

test('driverless native paths detect AI controls in expanded groups before allowance or launch',async t=>{
  const {root,file,base,hits}=await shop(t);
  const ordinary={steps:[{request:{url:base+'/order',status:200}}]};
  await writeFile(join(root,'control.yaml'),JSON.stringify({steps:[...ordinary.steps,{if:{ai:'Ready?'},then:[]}]}));
  const help=await command('run','--help');
  assert.match(help.stdout,/--runtime-budget N[^\n]*driverless HTTP/);
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'plain',executor:'http'}],scenarios:{plain:ordinary}}));
  const plan=JSON.parse((await command('plan',file,'--json')).stdout);
  assert.equal(plan.schemaVersion,'1.0.0');
  const compiled=JSON.parse((await command('compile',file,'--executor','k6','--output',join(root,'legacy'),'--json')).stdout);
  assert.equal(compiled.schemaVersion,'1.0.0');
  assert.deepEqual(validate('journey-native-summary',compiled.schemaVersion,compiled),[]);
  for(const grouped of [false,true]){
    const scenarios={...(grouped&&{plain:ordinary}),shop:{steps:[{use:'./control.yaml'}]}};
    const execution=Object.keys(scenarios).map(scenario=>({scenario,executor:'http'}));
    await writeFile(file,JSON.stringify({version:1,execution,scenarios}));
    for(const flags of [[],['--executor','k6']])
      await assert.rejects(journeyCommand('plan',[file,...flags,'--check-free','--runtime-endpoint',base]),/free evaluation.*control/i);
    await assert.rejects(journeyCommand('compile',[file,'--executor','k6','--output',join(root,'artifacts')]),/matching.*driver/i);
    await assert.rejects(journeyCommand('run',[file,'--executor','k6','--allow-generated']),/matching.*driver/i);
    assert.deepEqual(hits,[]);
  }
});

test('browser export prints a terminal-safe name and a readable versioned summary',async t=>{
  const {root,file,base}=await shop(t);
  const scenario='shop\u001b[31mred\u001b[0m';
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario,executor:'browser',driver:'playwright'}],
    scenarios:{[scenario]:{steps:[{go:base},{if:{ai:'Ready?'},then:[]}]}}}));
  await compileJourney(file,{signal:t.signal});
  const args=['compile',file,'--frozen','--executor','playwright','--output'];
  const {stdout}=await command(...args,join(root,'json'),'--json');
  const summary=JSON.parse(stdout);
  assert.equal(summary.schemaVersion,'1.1.0');
  assert.equal(summary.scenario,scenario);
  assert.deepEqual(validate('journey-native-summary',summary.schemaVersion,summary),[]);
  const plain=await command(...args,join(root,'plain'),'--plain');
  assert.match(plain.stdout,/shopred/);
  assert.ok(!plain.stdout.includes('\u001b'));
});

test('only case descendant outcomes use the case-aware discriminator',async t=>{
  const {file,base,options}=await shop(t);
  const request={request:{url:base+'/order'}};
  const steps=[request,{switch:{ai:'State?'},cases:{ready:[],pending:[request]}},{if:'false',then:[request]}];
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  await compileJourney(file,{signal:t.signal});
  const seen=[];
  await runJourney(file,{...options,onJourneyOutcome:e=>seen.push(e),runtimeProvider:{
    async decideControl(_question,{observationId}){return {schemaVersion:3,kind:'decision',observationId,value:'ready'};}
  }});
  for(const [position,version] of [['2.cases.pending.1','1.1.0'],['3.then.1','1.0.0']]){
    const row=seen.find(e=>e.position===position);
    assert.ok(row,position);
    assert.equal(row.schemaVersion,version);
    assert.deepEqual(validate('journey-outcome',version,row),[]);
  }
});
