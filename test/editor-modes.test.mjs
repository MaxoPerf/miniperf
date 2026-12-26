// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';
import {controlHover,diagnoseProject,projectEditor} from '../dist/editor/project.js';
import {extractFlow} from '../dist/editor/extract.js';
import {describeReceipt} from '../dist/terminal/report.js';
import {lockPath} from '../dist/journey/compile.js';
import {project,serve} from './api-intent-fixture.mjs';
import {reader,readerEnv} from './helpers-reader.mjs';

const modes=['auto','compiled','compile-on-run','runtime'];
const order=`      - request: {url: BASE/order}
      - if:
          ai: "Is the order confirmed?"
          directives: ["Compare the JSON field $.status to the string confirmed."]
          mode: auto
        then: [{request: {url: BASE/receipt}}]
        else: [{request: {url: BASE/pending}}]
`;
const at=(text,part)=>{
  const lines=text.slice(0,text.indexOf(part)).split('\n');
  return {line:lines.length-1,character:lines.at(-1).length};
};
// No agent commands, keys or saved defaults: PATH and HOME hold only the fixture. The project is always the second argument.
const bare=file=>{const root=dirname(file);return {PATH:root,HOME:root,TMPDIR:root,XDG_CONFIG_HOME:root};};
const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{timeout:20000,env:bare(args[1])});
async function fixture(t,steps=order){
  const root=await mkdtemp(join(tmpdir(),'editor-modes-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end());
  const file=join(root,'shop.yaml'),text=project(steps,base);
  await writeFile(file,text);
  return {file,text,log,base};
}

// Bug: editor rename treated words in scalar questions as variable references.
// Fix: only native predicates contribute bare references.
test('rename leaves questions, assertions and literal data intact',()=>{
  const text=`scenarios:
  s:
    variables:
      amount: 1
    steps:
      - if: "Is the amount correct?"
        then: [{assert: "Does the amount include tax?"}]
      - if: amount > 0
        then: []
      - request: {url: 'https://example.test', body: [{if: amount > 0}]}
`;
  const editor=projectEditor();
  assert.deepEqual(editor.rename(text,at(text,'amount:'),'total').map(edit=>edit.range.start.line),[3,7]);
  assert.equal(editor.symbolAt(text,at(text,'amount correct')),undefined);
});

test('extraction retains scalar styles, comments, ordered guidance and explicit mode',async t=>{
  const {file,text,log}=await fixture(t,`      - request: {url: BASE/order}
      - if: >-
          Is the order confirmed?
        mode: auto # deliberate override
        directives:
          - 'Compare the JSON field $.status to the string confirmed.'
        then: []
`);
  const change=extractFlow(file,{scenario:'s',from:1,to:2,name:'check'});
  assert.deepEqual(parse(change.content).steps,parse(text).scenarios.s.steps);
  assert.match(change.content,/if: >-/);
  assert.match(change.content,/mode: auto # deliberate override/);
  assert.match(change.content,/- 'Compare the JSON field/);
  assert.equal(await readFile(file,'utf8'),text);
  assert.deepEqual(log,[]);
});

test('nested completion offers the four modes, guidance and both wait spellings without duplicating keys',()=>{
  const complete=source=>projectEditor().completions(source,{line:source.split('\n').length-1,character:source.split('\n').at(-1).length}).map(v=>v.label);
  for(const name of ['if','switch','decide','waitFor','wait-for','while','until','ai']){
    const head='scenarios:\n  s:\n    steps:\n      - switch: "Which state?"\n        cases:\n          ready:\n            - '+name+':\n                ';
    assert.deepEqual(complete(head+'mode: ').sort(),[...modes,...(name==='ai'?['frozen']:[])].sort(),name);
    for(const key of ['mode','directives','instructions'])assert.ok(complete(head).includes(key),name+' '+key);
  }
  const keys=complete('scenarios:\n  s:\n    steps:\n      - wait-for:\n          max-attempts: 2\n          ');
  assert.ok(keys.includes('timeout'));
  assert.ok(!keys.includes('maxAttempts'));
});

test('editor and terminal show fresh evidence, offline lock state and billable demand', {timeout:30000},async t=>{
  const {file,text,log}=await fixture(t);
  const hover=(source,part='if:')=>controlHover(source,file,at(source,part))?.contents.value;
  for(const mode of modes){
    const source=text.replace('mode: auto','mode: '+mode);
    const value=hover(source);
    assert.match(value,new RegExp(mode+' \\(ai\\)'));
    assert.equal(hover(source,'mode: '),value);
    assert.doesNotMatch(value,/Frozen runs still evaluate|Is the order|127\.0\.0\.1/);
    if(mode==='runtime')assert.match(value,/runtime decide.*http.*\n.*peak.*1.*30/i);
    else {
      // Without a compiled entry, auto may still need a live decision; compiled modes never do.
      assert.match(value,mode==='auto'?/lock missing or stale.*\n.*peak.*1.*30/i:/rule.*\n.*peak.*0.*30/i);
      assert.doesNotMatch(value,/requires runtime/);
    }
  }
  const source=text.replace('if:\n          ai:', 'if:').replace(/          directives:.*\n          mode: auto\n/,'');
  assert.match(hover(source),/auto \(default\) · not compiled: AI picks a fixed rule or a live answer.*runtime decide.*http/);
  assert.match(hover(source.replace('scenarios:', 'ai: {mode: compiled}\nscenarios:')),/compiled \(project\)/);
  assert.match(hover(text),/missing|prepare/i);
  await compileJourney(file,{signal:t.signal,provider:reader});
  const lock=await readFile(lockPath(file),'utf8');
  assert.match(hover(text),/locked rule.*\n.*peak.*0.*30/i);
  assert.match(hover(text.replace('/order','/other')),/stale/i);
  const {stdout}=await cli('plan',file,'--explain','--show-guidance');
  assert.match(stdout,/steps\[1\].*auto.*locked rule/i);
  assert.match(stdout,/\$\.status.*confirmed/);
  assert.match(stdout,/0 live AI calls/);
  assert.doesNotMatch(stdout,/requires runtime decide/);
  assert.equal(await readFile(lockPath(file),'utf8'),lock);
  assert.deepEqual(log,[]);
});

test('diagnostics accept prompts and modes and locate unsafe syntax without preparing a lock',async t=>{
  const {file,text,log}=await fixture(t);
  for(const mode of modes)assert.deepEqual(diagnoseProject(text.replace('mode: auto','mode: '+mode),file),[]);
  const broken=text.replace('mode: auto','mode: unknown');
  assert.equal(diagnoseProject(broken,file)[0].range.start.line,at(broken,'mode: unknown').line);
  const invalid=project('      - if: amount ===\n        then: []\n','');
  assert.equal(diagnoseProject(invalid,file)[0].range.start.line,at(invalid,'if: amount').line);
  await assert.rejects(readFile(lockPath(file)),{code:'ENOENT'});
  await writeFile(lockPath(file),'invalid');
  assert.match(diagnoseProject(text,file)[0].message,/lock/i);
  assert.deepEqual(log,[]);
});

test('free allowance checks refuse native runtime requests before contacting either endpoint',{timeout:30000},async t=>{
  const {file,base,log}=await fixture(t,`      - id: reserve
        ai:
          action: request
          mode: runtime
          instruction: POST BASE/reserve and expect 201
`);
  await assert.rejects(cli('plan',file,'--executor','k6','--check-free','--runtime-endpoint',base),/Free evaluation does not support runtime requests/);
  assert.deepEqual(log,[]);
});

test('JSON review only includes raw rule content on request and keeps nested call mode provenance',{timeout:30000},async t=>{
  const {file,text,log}=await fixture(t);
  const {env}=await readerEnv(t);
  const compiled=JSON.parse((await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile',file,'--json'],{timeout:20000,env})).stdout);
  assert.equal(compiled.schemaVersion,'1.2.0');
  assert.equal(compiled.scenarios[0].controls[0].resolution,'prepared');
  const plan=JSON.parse((await cli('plan',file,'--explain','--json')).stdout);
  assert.equal(plan.schemaVersion,'1.2.0');
  assert.equal(plan.scenarios[0].runtimeAI.controls[0].resolution,'locked');
  assert.doesNotMatch(JSON.stringify({plan,compiled}),/confirmed|\$\.status/);
  const shown=JSON.parse((await cli('plan',file,'--explain','--show-guidance','--json')).stdout);
  assert.deepEqual(shown.scenarios[0].runtimeAI.controls[0].predicate,
    {version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]});
  const {validate}=await import('../dist/schemas/index.js');
  assert.deepEqual(validate('journey-compile',compiled.schemaVersion,compiled),[]);
  assert.deepEqual(validate('journey-plan',shown.schemaVersion,shown),[]);
  await writeFile(join(dirname(file),'inner.yaml'),'mode: runtime\nsteps:\n'+text.split('steps:\n')[1].replace('          mode: auto\n',''));
  await writeFile(file,text.split('steps:\n')[0]+'steps:\n      - use: ./inner.yaml\n        mode: auto\n');
  const nested=JSON.parse((await cli('plan',file,'--json')).stdout);
  const [control]=nested.scenarios[0].controls;
  assert.deepEqual([control.executionMode,control.modeSource,control.resolution],['auto','call','unresolved']);
  assert.equal(nested.scenarios[0].runtimeAI.peakDemand,1);
  await assert.rejects(cli('run',file,'--frozen','--strict-replay','--break','1'),/stale/i);
  assert.deepEqual(log,[]);
});

test('LSP resolves action and control modes on unsaved scalars and reports an invalid change',{timeout:30000},async t=>{
  const {file,log}=await fixture(t);
  const {pathToFileURL}=await import('node:url');
  const {Readable,PassThrough}=await import('node:stream');
  const {serveLanguage}=await import('../dist/editor/lsp.js');
  const text=`ai: {mode: compiled}
scenarios:
  s:
    steps:
      - "Click the sign in button"
      - if: "Is the order confirmed?"
        mode: runtime
        then: []
`;
  const textDocument={uri:pathToFileURL(file).href};
  const frames=[
    {method:'textDocument/didOpen',params:{textDocument:{...textDocument,text}}},
    ...['Click','if:'].map((part,id)=>({id,method:'textDocument/hover',params:{textDocument,position:at(text,part)}})),
    {id:2,method:'textDocument/completion',params:{textDocument,position:at(text,'runtime')}},
    {method:'textDocument/didChange',params:{textDocument,contentChanges:[{text:text.replace('mode: runtime','mode: bogus')}]}}
  ].map(message=>{
    const body=JSON.stringify({jsonrpc:'2.0',...message});
    return Buffer.from('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
  });
  const output=new PassThrough();
  await serveLanguage(Readable.from(frames),output);
  const responses=output.read().toString().split(/Content-Length: \d+\r\n\r\n/).slice(1).map(s=>JSON.parse(s));
  assert.deepEqual(responses[0].params.diagnostics,[]);
  assert.match(responses[1].result.contents.value,/compiled \(project\)/);
  assert.doesNotMatch(responses[1].result.contents.value,/sign in/);
  assert.match(responses[2].result.contents.value,/runtime \(step\)/);
  assert.deepEqual(responses[3].result.map(c=>c.label).sort(),[...modes].sort());
  assert.equal(responses[4].params.diagnostics[0].range.start.line,at(text,'runtime').line);
  assert.deepEqual(log,[]);
});

test('terminal shows actual decision calls, including a failed visit before any inference',()=>{
  const base={mode:'decide',scenario:'shop',path:'steps[1]',userId:1,iteration:1,event:'decision',attempt:1,runId:'run',visitId:'visit',aiMs:0};
  const receipt={...base,decisions:0,chargeStatus:'unbilled',outcome:'operational_failure',reasonCode:'RUNTIME_AI_EVIDENCE_UNAVAILABLE'};
  assert.match(describeReceipt(receipt),/0 live AI calls/);
  assert.match(describeReceipt({...receipt,value:false,outcome:'passed',reasonCode:'decided'}),/value false.*0 live AI calls/);
  assert.match(describeReceipt({...receipt,decisions:1,chargeStatus:'unknown'}),/1 live AI call .*charge unknown/);
  assert.doesNotMatch(describeReceipt({...receipt,event:'terminal',chargeStatus:'unknown'}),/0 live AI calls/);
});

test('all four imported prefixes and the default retain their meaning through editor diagnostics and hover',async t=>{
  const {importAIInstructions}=await import('../dist/journey/import-ai.js');
  const {file,log}=await fixture(t);
  for(const mode of [...modes,undefined]){
    const prefix=mode?'@'+mode+' ':'';
    const {yaml}=importAIInstructions(prefix+'If the cookie banner is visible:\n  '+prefix+'Verify receipt');
    assert.deepEqual(diagnoseProject(yaml,file),[],mode);
    assert.ok(controlHover(yaml,file,at(yaml,'if:')).contents.value.includes((mode??'auto')+' ('+(mode?'ai':'default')+')'));
    assert.ok(controlHover(yaml,file,at(yaml,'Verify receipt')).contents.value.includes((mode??'auto')+' ('+(mode?'ai':'default')+')'));
  }
  assert.deepEqual(log,[]);
});

test('all question owners have equivalent scalar and structured plans, including wait aliases',async t=>{
  const {file,log}=await fixture(t);
  const owners=[
    ['if',{then:[]}],['switch',{cases:{yes:[],no:[]}}],['decide',{save:'ready'}],
    ['waitFor',{maxAttempts:2,timeout:'2s'}],['wait-for',{'max-attempts':2,timeout:'2s'}],
    ['while',{maxAttempts:2,timeout:'2s',steps:[]}],['until',{repeat:2,timeout:'2s',do:[]}]
  ];
  const {stringify}=await import('yaml');
  const question='Is the order marked “Prêt: #1”?';
  const inspect=step=>{
    const text=stringify({scenarios:{s:{steps:[step]}}});
    assert.deepEqual(diagnoseProject(text,file),[],text);
    return controlHover(text,file,at(text,question)).contents.value;
  };
  for(const mode of [...modes,undefined])for(const [kind,bounds] of owners){
    const settings=mode?{mode}:{};
    const scalar=inspect({[kind]:question,...settings,...bounds});
    const mapping=inspect(kind.startsWith('wait')?{[kind]:{ai:question,...bounds},...settings}:{[kind]:{ai:question},...settings,...bounds});
    assert.equal(scalar,mapping,kind+' '+mode);
    assert.ok(mapping.includes((mode??'auto')+' ('+(mode?'step':'default')+')'),mapping);
  }
  assert.deepEqual(log,[]);
});

test('editor diagnostics reject unsafe inherited control guidance without exposing its contents',async t=>{
  const {file,text,log}=await fixture(t);
  const direct=text.replace('Compare the JSON field $.status to the string confirmed.','token=DUMMY');
  const inherited=text.replace('scenarios:', 'directives: ["token=DUMMY"]\nscenarios:');
  for(const source of [direct,inherited])for(const mode of modes){
    const yaml=source.replace('mode: auto','mode: '+mode);
    const issues=diagnoseProject(yaml,file);
    assert.ok(issues.length,mode);
    assert.doesNotMatch(JSON.stringify(issues),/DUMMY/);
    assert.equal(controlHover(yaml,file,at(yaml,'if:')),null);
  }
  assert.deepEqual(log,[]);
});

test('extraction expands a prompt alias whose anchor stays in the source',async t=>{
  const {file}=await fixture(t,`      - request: {url: BASE/order}
      - if: &Q "Is the order ready?"
        then: []
      - request: {url: BASE/order}
      - if: *Q # prompt alias
        then: []
`);
  const change=extractFlow(file,{scenario:'s',from:3,to:4,name:'check'});
  assert.equal(parse(change.content).steps[1].if,'Is the order ready?');
  assert.match(change.content,/if: "Is the order ready\?" # prompt alias/);
});

const providerCli=(file,settings={})=>{
  return promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile',file,'--json'],{
    timeout:20000,env:{...bare(file),...settings}
  });
};
const compiledQuestion=order.replace(/          directives:.*\n/,'').replace('mode: auto','mode: compiled');

test('configured compilers may prepare a question even without a separate AI action',{timeout:30000},async t=>{
  const {file,log}=await fixture(t,compiledQuestion);
  const compiler=await serve(t,(_,res)=>{
    const content=JSON.stringify({predicate:{version:1,domain:'http',cases:[{test:{kind:'status',equals:201},value:true}]}});
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content}}]}));
  });
  const result=await providerCli(file,{MINIPERF_COMPILE_PROVIDER:'local',MINIPERF_COMPILE_MODEL:'fixture',MINIPERF_COMPILE_ENDPOINT:compiler.base+'/v1'});
  assert.equal(JSON.parse(result.stdout).scenarios[0].controls[0].resolution,'prepared');
  assert.deepEqual(compiler.log,[['POST','/v1/chat/completions',200]]);
  assert.deepEqual(log,[]);
});

test('a detected installed agent also compiles questions',{timeout:30000},async t=>{
  const {file,log}=await fixture(t,compiledQuestion+'      - ai: {mode: compiled, action: request, instruction: GET BASE/review and expect 200}\n');
  const root=dirname(file);
  await writeFile(join(root,'codex'),'#!/bin/sh\necho called > "$HOME/agent-call"\nexit 1\n',{mode:0o700});
  await assert.rejects(providerCli(file),error=>{
    assert.match(error.stderr,/detected on PATH as codex/);
    assert.match(error.stderr,/compile provider failed \(unavailable\)/);
    return true;
  });
  assert.equal(await readFile(join(root,'agent-call'),'utf8'),'called\n');
  await assert.rejects(readFile(lockPath(file)),{code:'ENOENT'});
  assert.deepEqual(log,[]);
});
