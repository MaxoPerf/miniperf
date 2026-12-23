import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {cpSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {AssistantService} from '../dist/assistant/service.js';
import {validate} from '../dist/schemas/index.js';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {reader,readerEnv} from './helpers-reader.mjs';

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
    // `run` only warns for unknown keys, except on browser steps, which already stopped it and still do.
    const stops=name!=='comment-cut.yaml'&&code!=='unknown_key';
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
      if(code==='invalid_request'||code==='invalid_profile')assert.equal(seen.length,0,label);
      if(code==='unknown_key'&&name==='misindented-method.yaml'){
        assert.match(result.out,/will be an error in the next minor release/,label);
        assert.deepEqual(seen,['GET /'],label);
        assert.equal(result.code,0,label);
      }
      if(name==='browser-key.yaml')assert.notEqual(result.code,0,label);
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
  // A step cut at # may not load at all. That error quotes the step in a local run only.
  writeFileSync(file,`version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - Click #secretselector
`);
  await assert.rejects(runJourney(file,{directory:join(dir,'cut'),signal:t.signal,frozen:true,
    assignment:{runId:'run',runnerId:'worker',manifestPath}}),error=>{
    assert.match(error.message,/comment_cut at line 6, column 15/);
    assert.doesNotMatch(error.message,/secretselector/);
    return true;
  });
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

test('a run that only warns keeps its header, and freeze works as before',async t=>{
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
  assert.equal(result.code,0,result.out);
  assert.match(result.out,/3 VUs · duration 00:01/,result.out);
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
