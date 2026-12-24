// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createServer as createSocketServer} from 'node:net';
import {once} from 'node:events';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {AssistantService} from '../dist/assistant/service.js';
import {validate} from '../dist/schemas/index.js';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {reader,readerEnv} from './helpers-reader.mjs';

import {browserActions,controlHandlers,protocolFields,sharedFields} from '../dist/journey/declarations.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const invalid=fileURLToPath(new URL('./fixtures/invalid-journeys',import.meta.url));
const expected=JSON.parse(readFileSync(join(invalid,'expected.json'),'utf8'));

// A copy of the fixtures aimed at a loopback server that counts requests, with an empty HOME and the test reader.
async function workspace(t){
  const seen=[];
  const server=createServer((request,response)=>{seen.push(request.method+' '+request.url);response.end('{}');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const dir=mkdtempSync(join(tmpdir(),'validate-cli-'));
  t.after(()=>{server.close();rmSync(dir,{recursive:true,force:true});});
  cpSync(invalid,dir,{recursive:true});
  const origin='127.0.0.1:'+server.address().port;
  for(const name of readdirSync(dir,{recursive:true}).filter(name=>name.endsWith('.yaml')))
    writeFileSync(join(dir,name),readFileSync(join(dir,name),'utf8').replaceAll('127.0.0.1:9',origin));
  const model=await readerEnv(t);
  const env={...model.env,MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'};
  const run=(args,extra={})=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env:{...env,...extra},timeout:30000},
    (error,stdout,stderr)=>done({code:error?error.code:0,out:stdout+stderr})));
  return {dir,seen,run,origin,calls:model.calls};
}

test('check, plan, compile and run agree on every invalid fixture',async t=>{
  const {seen,run}=await workspace(t);
  for(const [name,{code,line,column,message}] of Object.entries(expected)){
    // Only a comment that leaves a step of several words lets `run` go on.
    const stops=name!=='comment-cut.yaml';
    // Text of the position: check prints the file first, a flow problem names the flow.
    const at=':'+line+':'+column;
    seen.length=0;
    const offline=await Promise.all(['check','plan','compile'].map(async command=>[command,await run([command,name])]));
    assert.equal(seen.length,0,name);
    for(const [command,result] of [...offline,['run',await run(['run',name,'--frozen'])]]){
      const label=command+' '+name+'\n'+result.out;
      assert.ok(result.out.includes(at),label);
      assert.ok(result.out.replace(/\s+/g,' ').includes(message),label);
      if(command!=='run'){
        if(name!=='comment-cut.yaml')assert.equal(result.code,1,label);
        continue;
      }
      if(stops)assert.equal(result.code,1,label);
      if(stops)assert.equal(seen.length,0,label);
    }
  }
});

test('check runs the workload lint on a workload file, without schema errors',async t=>{
  const {dir,run}=await workspace(t);
  writeFileSync(join(dir,'load.yaml'),`execution:
- concurrency: 1
  scenaro: a
scenarios:
  a:
    requests: [http://127.0.0.1:9/]
`);
  const result=await run(['check','load.yaml']);
  assert.match(result.out,/workload file/,result.out);
  assert.match(result.out,/:3:3 possible-typo/,result.out);
  assert.doesNotMatch(result.out,/must have required property/,result.out);
  const json=JSON.parse((await run(['check','load.yaml','--json'])).out);
  assert.ok(json.diagnostics.some(d=>d.line===3&&d.message.startsWith('possible-typo')),JSON.stringify(json));
});

test('a managed run with an unknown key or a profile execution runs and prints only the position',async t=>{
  const {dir,seen,origin}=await workspace(t);
  const file=join(dir,'managed.yaml'),manifestPath=join(dir,'manifest.json');
  writeFileSync(file,`version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: {url: "http://${origin}/ok"}
        secretkeyname: 1
profiles:
  secretprofile:
    execution: []
`);
  writeFileSync(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  const warnings=[];
  await runJourney(file,{directory:join(dir,'out'),signal:t.signal,frozen:true,assignment:{runId:'run',runnerId:'worker',manifestPath},onWarning:message=>warnings.push(message)});
  assert.deepEqual(seen,['GET /ok']);
  const printed=warnings.join('\n');
  assert.match(printed,/unknown_key at line 7, column 9/);
  assert.match(printed,/invalid_profile at line 10, column 5/);
  assert.doesNotMatch(printed,/secretkeyname|secretprofile/);
  // A step cut at # quotes the step in a local run only.
  writeFileSync(file,`version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - Click #secretselector
`);
  warnings.length=0;
  await assert.rejects(runJourney(file,{directory:join(dir,'cut'),signal:t.signal,frozen:true,
    assignment:{runId:'run',runnerId:'worker',manifestPath},onWarning:message=>warnings.push(message)}),error=>{
    assert.doesNotMatch(error.message,/secretselector/);
    return true;
  });
  assert.match(warnings.join('\n'),/comment_cut at line 6, column 15/);
  assert.doesNotMatch(warnings.join('\n'),/secretselector/);
});

test('project validation for agents refuses what check refuses',async t=>{
  const {dir}=await workspace(t);
  const service=await AssistantService.create(dir);
  t.after(()=>service.close?.());
  for(const [name,{code,line,column}] of Object.entries(expected)){
    const result=await service.validate(name),warning=name==='comment-cut.yaml';
    assert.equal(result.valid,warning,name+' '+JSON.stringify(result.diagnostics));
    const text=JSON.stringify(result.diagnostics);
    assert.doesNotMatch(text,/Click/,name);
    // Keys refused since before keep their one message, which holds the position.
    if(!text.includes('unsupported option'))assert.ok(result.diagnostics.some(d=>d.code===code&&d.line===line&&d.column===column),name+' '+text);
    else assert.ok(text.includes(':'+line+':'+column),name+' '+text);
  }
});

test('warnings only exit 0 and stay valid, and the report says which is which',async t=>{
  const {run}=await workspace(t);
  const checked=await run(['check','comment-cut.yaml','--json']);
  assert.equal(checked.code,0,checked.out);
  const report=JSON.parse(checked.out);
  assert.equal(report.valid,true);
  assert.deepEqual(report.diagnostics.map(d=>[d.severity,d.line,d.column]),[['warning',5,20]]);
  assert.deepEqual(validate('editor-check','1.1.0',report),[]);
  for(const command of ['plan','compile']){
    const result=await run([command,'comment-cut.yaml']);
    assert.match(result.out,/Text after # is a comment/,result.out);
  }
  const broken=JSON.parse((await run(['check','request-field.yaml','--json'])).out);
  assert.equal(broken.schemaVersion,'1.0.0');
});

test('an unknown key stops a run, and freeze works as before',async t=>{
  const {dir,run,origin,calls}=await workspace(t);
  writeFileSync(join(dir,'extra.yaml'),`version: 1
execution: [{scenario: shop, concurrency: 3, duration: 1s}]
scenarios:
  shop:
    steps:
      - request: {url: http://${origin}/ok}
        note: kept
`);
  const result=await run(['run','extra.yaml','--frozen']);
  assert.equal(result.code,1,result.out);
  assert.match(result.out,/Unknown key note/,result.out);
  // freeze compiles by itself and must not start refusing a project that loaded before.
  const locked=join(dir,'locked.yaml');
  writeFileSync(locked,`scenarios:
  shop:
    steps:
      - request: {url: http://${origin}/ok}
        note: kept
      - id: select
        ai: {mode: compile-on-run, action: [click], instruction: "Click CSS #cart"}
`);
  await compileJourney(locked,{signal:t.signal,lenient:true,provider:reader});
  const frozen=await run(['project','freeze','locked.yaml','--json']);
  assert.equal(frozen.code,0,frozen.out);
  assert.deepEqual(calls(),[],'run and freeze ask no provider');
});

test('a refused run and compile through the SDK carry every problem with its position',async t=>{
  const {dir,seen}=await workspace(t);
  const file=join(dir,'request-field.yaml');
  for(const refused of [()=>runJourney(file,{frozen:true,signal:t.signal}),()=>compileJourney(file,{signal:t.signal})])
    await assert.rejects(refused,error=>{
      const [{line,column,code}]=error.problems;
      assert.deepEqual({line,column,code},{line:7,column:11,code:'invalid_request'});
      return true;
    });
  assert.equal(seen.length,0);
});

test('no comment can make a project fail, in a project or a flow file, local or managed',async t=>{
  const {dir,seen,run,origin}=await workspace(t);
  const comments=['password is hunter2','costs ${','x'.repeat(2100)];
  const file=join(dir,'commented.yaml'),manifestPath=join(dir,'manifest.json');
  mkdirSync(join(dir,'flows'),{recursive:true});
  writeFileSync(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  for(const [index,comment] of comments.entries()){
    writeFileSync(join(dir,'flows','noted.yaml'),`steps:\n  - request: {url: "http://${origin}/flow"}\n`);
    writeFileSync(file,`version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - use noted
      - request: {url: "http://${origin}/ok"}
`);
    for(const where of ['project','flow']){
      // A browser sentence cannot run over HTTP, so the runs below use the request comment form.
      const target=where==='project'?file:join(dir,'flows','noted.yaml'),plain=readFileSync(target,'utf8');
      const sentence=where==='project'?`      - Click Submit # ${comment}\n`:`  - Click Submit # ${comment}\n`;
      writeFileSync(target,plain+sentence);
      const label=where+' '+index;
      for(const command of ['check','plan']){
        const result=await run([command,'commented.yaml']);
        assert.equal(result.code,0,label+' '+command+'\n'+result.out.slice(0,600));
        assert.match(result.out,/Text after # is a comment/,label);
        assert.doesNotMatch(result.out,/To keep it/,label);
      }
      const warnings=[];
      seen.length=0;
      await assert.doesNotReject(async()=>{
        try{await runJourney(file,{directory:join(dir,'out-'+where+index),signal:t.signal,frozen:true,
          assignment:{runId:'run',runnerId:'worker',manifestPath},onWarning:message=>warnings.push(message)});}
        // A browser sentence cannot run over HTTP. Only the comment must not be the reason.
        catch(error){assert.doesNotMatch(error.message,/prompt text|interpolation/);}
      },label);
      writeFileSync(target,plain);
    }
  }
});

test('any workload lint error fails check, warnings alone do not, and a load error is a diagnostic',async t=>{
  const {dir,run}=await workspace(t);
  const checked=async(name,content)=>{
    writeFileSync(join(dir,name),content);
    const text=await run(['check',name]),json=await run(['check',name,'--json']);
    const report=JSON.parse(json.out);
    assert.equal(json.code,text.code,text.out+json.out);
    assert.equal(report.valid,json.code===0,json.out);
    assert.deepEqual(validate('editor-check',report.schemaVersion,report),[]);
    return {code:text.code,out:text.out,report};
  };
  const undefinedScenario=await checked('lint.yaml','execution:\n- scenario: nope\n  concurrency: 1\n');
  assert.equal(undefinedScenario.code,1,undefinedScenario.out);
  assert.doesNotMatch(undefinedScenario.out,/^OK /m);
  const stpes=await checked('stpes.yaml','execution:\n- {scenario: a, concurrency: 1}\nscenarios:\n  a: {stpes: [], default-address: http://x}\n  b: {requests: [http://127.0.0.1:9/]}\n');
  assert.equal(stpes.code,1,stpes.out);
  const warned=await checked('warn.yaml','execution:\n- {scenario: a, concurrency: 1}\n  \nscenarios:\n  a: {requests: [http://127.0.0.1:9/], scenaro: 1}\n');
  assert.equal(warned.code,0,warned.out);
  assert.ok(warned.report.diagnostics.every(d=>d.severity==='warning'),JSON.stringify(warned.report));
  const missing=await checked('load-error.yaml','included-configs: [missing.yaml]\nexecution:\n- {scenario: a}\nscenarios:\n  a: {requests: [http://127.0.0.1:9/]}\n');
  assert.equal(missing.code,1,missing.out);
  assert.match(JSON.stringify(missing.report.diagnostics),/missing\.yaml/);
});

test('check --json holds the dataset error beside a warning',async t=>{
  const {dir,run,origin}=await workspace(t);
  writeFileSync(join(dir,'data.yaml'),`version: 1
execution: [{scenario: shop, concurrency: 1, iterations: 1}]
datasets: {users: {path: missing.csv}}
scenarios:
  shop:
    steps:
      - Click Submit # fine
`);
  const result=await run(['check','data.yaml','--json']),report=JSON.parse(result.out);
  assert.equal(result.code,1,result.out);
  assert.deepEqual(report.diagnostics.map(d=>d.severity).sort(),['error','warning'],result.out);
});

test('a problem in a flow file carries that file and position, and does not underline the project',async t=>{
  const {dir,run}=await workspace(t);
  const report=JSON.parse((await run(['check','flow-key.yaml','--json'])).out);
  assert.equal(report.schemaVersion,'1.1.0');
  assert.deepEqual(validate('editor-check','1.1.0',report),[]);
  const [only]=report.diagnostics;
  assert.deepEqual([only.file,only.line,only.column,only.severity],['flows/orders.yaml',3,5,'error'],JSON.stringify(report));
  assert.doesNotMatch(only.message,/orders\.yaml/);
  const text=(await run(['check','flow-key.yaml'])).out;
  assert.match(text,/flows\/orders\.yaml:3:5 Unknown key methd/);
  assert.doesNotMatch(text,/\^/);
  assert.match(readFileSync(new URL('../schemas/catalog.d.ts',import.meta.url),'utf8'),
    /EditorCheckV1_1_0 = \{ "schemaVersion": "1\.0\.0" \| "1\.1\.0"/);
  assert.ok(dir);
});

// One valid step of every kind, each with the key zzz. A new kind without a sample here fails the test.
const stepSamples={
  transaction:'{transaction: t, zzz: 1, steps: [{go: /a}]}',if:"{if: '1 == 1', zzz: 1, then: [{go: /a}]}",
  switch:"{switch: {ai: 'Size?'}, zzz: 1, cases: {s: [{go: /a}], l: [{go: /a}]}}",
  while:"{while: {ai: 'More?'}, zzz: 1, maxAttempts: 2, timeout: 1s, interval: 1ms, steps: [{go: /a}]}",
  decide:"{decide: {ai: 'Size?', choices: [s, l]}, save: size, zzz: 1}",repeat:'{repeat: 2, zzz: 1, steps: [{go: /a}]}',
  'for-each':'{for-each: [a], as: x, zzz: 1, steps: [{go: /a}]}',use:'{use: shop, zzz: 1}',call:'{call: shop.price, zzz: 1}',
  plugin:"{plugin: 'store:publish', zzz: 1}",ai:'{ai: The cart is empty, zzz: 1}',request:'{request: /a, zzz: 1}',
  websocket:'{websocket: {url: /live, send: x}, zzz: 1}',
  grpc:"{grpc: {url: 'grpc://a:1', proto: a.proto, method: a.B/C, message: {}}, zzz: 1}",
  assert:"{assert: '1 > 0', zzz: 1}",resetVariables:'{reset-variables: [a], zzz: 1}',
  publish:'{publish: {name: a, value: b}, zzz: 1}',await:'{await: {variable: a}, zzz: 1}',increment:'{increment: {name: a}, zzz: 1}',
  push:'{push: {queue: a, value: b}, zzz: 1}',pop:'{pop: {queue: a}, zzz: 1}',barrier:'{barrier: {name: a, count: 2}, zzz: 1}',
};

// feature: errorCodes/unknown_key
test('check refuses an unknown key on every step kind, with its line and column',{timeout:120000},async t=>{
  const {dir,run}=await workspace(t);
  const found=async(name,steps)=>{
    const head='baseURL: http://127.0.0.1:1\nexecution: [{scenario: s}]\nscenarios:\n  s:\n    steps:\n';
    writeFileSync(join(dir,name),head+steps.map(step=>'    - '+step+'\n').join(''));
    const result=await run(['check',name,'--json']);
    assert.equal(result.code,1,name+'\n'+result.out);
    const json=result.out.split("\n").find(line=>line.startsWith("{"));
    assert.ok(json,name+'\n'+result.out);
    const {diagnostics:problems}=JSON.parse(json);
    steps.forEach((step,index)=>assert.ok(problems.some(problem=>problem.line===index+6&&
      problem.column===step.indexOf('zzz')+7&&/zzz/.test(problem.message)),step+'\n'+result.out));
  };
  // These stop the load at the first one, so each has a file of its own.
  await Promise.all([...Object.keys(controlHandlers),...Object.keys(sharedFields)].map(kind=>{
    assert.ok(stepSamples[kind],'no sample for '+kind);
    return found(kind+'.yaml',[stepSamples[kind]]);
  }));
  await found('browser.yaml',browserActions.map(action=>'{'+action+': {css: a}, zzz: 1}'));
  await found('arguments.yaml',browserActions.map(action=>'{'+action+': {css: a, zzz: 1}}'));
});

test('a protocol step takes every setting of the schema, and an unknown one stops before a connection',{timeout:120000},async t=>{
  const {dir,run}=await workspace(t);
  let connections=0;
  const server=createSocketServer(socket=>{connections++;socket.destroy();}).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const address='127.0.0.1:'+server.address().port;
  writeFileSync(join(dir,'shop.proto'),'syntax = "proto3";\npackage shop;\nmessage Id { string id = 1; }\nservice Orders { rpc Get(Id) returns (Id); }\n');
  const judge={judges:[{provider:'openai',model:'gpt-4o-mini'}],rubric:'names the order',threshold:0.7};
  const shared={headers:{'x-a':'b'},timeout:'5s',receive:1,assert:[{contains:'a'}],judge};
  const jsonpath=[{jsonpath:'$.id'}],extract={order:{jsonpath:'$.id'}},more={other:{jsonpath:'$.id'}};
  const settings={
    websocket:{url:'ws://'+address,...shared,protocols:['v1'],send:{id:'7'},status:1000},
    grpc:{url:'grpc://'+address,...shared,proto:'shop.proto',method:'shop.Orders/Get',message:{id:'7'},status:'OK'},
  };
  const file=(name,rows)=>writeFileSync(join(dir,name),'execution: [{scenario: s}]\nscenarios:\n  s:\n    steps:\n'+
    rows.map(row=>'    - '+JSON.stringify(row)+'\n').join(''));
  const schema=JSON.parse((await run(['project','schema','project'])).out);
  for(const [kind,values] of Object.entries(settings)){
    const kebab={...values,'assert-jsonpath':jsonpath,extract,'extract-jsonpath':more};
    const camel={...values,assertJsonpath:jsonpath,extract,extractJsonpath:more};
    // A new setting in the schema needs a value here.
    const keys=[];
    (function walk(value){
      if(!value||typeof value!=='object')return;
      keys.push(...Object.keys(value.properties?.[kind]?.properties??{}));
      Object.values(value).forEach(walk);
    })(schema);
    assert.deepEqual([...new Set(keys)].sort(),[...new Set([...Object.keys(kebab),...Object.keys(camel)])].sort());
    assert.deepEqual([...protocolFields[kind]].sort(),Object.keys(kebab).sort());
    file(kind+'.yaml',[{[kind]:kebab},{[kind]:camel}]);
    for(const command of ['check','plan']){
      const {code,out}=await run([command,kind+'.yaml']);
      assert.equal(code,0,out);
    }
  }
  file('typo.yaml',Object.entries(settings).map(([kind,values])=>({[kind]:{...values,zzz:1}})));
  for(const command of ['check','plan','compile','run']){
    const {code,out}=await run([command,'typo.yaml']);
    assert.equal(code,1,out);
    assert.match(out,/typo\.yaml:5:\d+\s+Unknown key zzz in websocket/,command);
    assert.match(out,/typo\.yaml:6:\d+\s+Unknown key zzz in grpc/,command);
  }
  // A run reads the judge block after the answer, so a mistake in it has to stop earlier too.
  file('judge.yaml',[{request:{url:'http://'+address,judge:{...judge,treshold:1}}},...Object.entries(settings).map(([kind,values])=>
    ({[kind]:{...values,judge:{judges:[{provider:'openai',modle:'x'}]}}}))]);
  for(const command of ['check','plan','compile','run']){
    const {code,out}=await run([command,'judge.yaml']);
    assert.equal(code,1,out);
    assert.match(out,/judge\.yaml:5:\d+\s+Unknown key treshold in request\.judge/,command);
    for(const [line,kind] of [[6,'websocket'],[7,'grpc']]){
      assert.match(out,new RegExp('judge\\.yaml:'+line+':\\d+\\s+Unknown key modle in '+kind+'\\.judge\\.judges\\.0'),command);
      assert.match(out,new RegExp('Invalid judge at '+kind+'\\.judge\\.rubric'),command);
    }
  }
  assert.equal(connections,0);
});
