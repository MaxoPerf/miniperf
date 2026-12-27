// tier: e2e
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {lockFor} from '../dist/index.js';

const cli=resolve('dist/cli.js');
const seen=[];
let score=0.9;
const server=createServer(async(req,res)=>{
  await req.resume().toArray();
  seen.push(req.url);
  if(req.url==='/tool')return res.writeHead(500).end('private detail');
  if(req.url==='/v1/miniperf/runtime/admit')return res.end('{"code":"exhausted","resetAt":"2099-01-01T00:00:00Z"}');
  if(req.url.startsWith('/judge'))return res.end(JSON.stringify({choices:[{finish_reason:'stop',
    message:{content:JSON.stringify({judge:{score,verdict:'pass',reasoning:'stub'}})}}]}));
  res.writeHead(200,{'content-type':'application/json'}).end('{"order":"A1"}');
}).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const dir=await mkdtemp(join(tmpdir(),'tier-errors-'));
after(async()=>{
  server.closeAllConnections();server.close();
  await rm(dir,{recursive:true,force:true});
});

const miniperf=(...args)=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,timeout:30000},
  (error,stdout,stderr)=>done({code:error?.code??0,stdout,text:stdout+stderr})));
const project=(steps,more='',execution='{executor: http, scenario: shop}')=>
  `version: 1\nexecution: [${execution}]\nscenarios:\n  shop:\n    steps:\n      - ${steps}\n${more}`;
const home=`{label: Home, request: "${origin}/"}`;
const criteria=(...rules)=>'reporting:\n  - module: passfail\n    criteria:\n'+rules.map(rule=>'      - '+rule+'\n').join('');

// [code, project, what the run says]
const refused=[
  ['unknown_key',project(`{request: "${origin}/", lable: Home}`),/Unknown key lable\. Did you mean label\?/],
  ['invalid_request',project(`request: {url: "${origin}/", metod: GET}`),/Unknown key metod in request/],
  ['invalid_profile',project(home,'profiles:\n  fast:\n    execution: []\n'),/Profiles set config values only/],
  ['comment_cut',project('Click #submit','','{scenario: shop}'),/Text after # is a comment/],
  ['criterion_target',project(home,criteria('p95 of absent > 1s')),/No step or transaction is named "absent"/],
  ['conflicting_yaml_keys',project(`request: {url: "${origin}/", followRedirects: true, follow-redirects: false}`),/either followRedirects or follow-redirects, not both/],
  ['invalid_action_sequence',project('ai: {instruction: Buy, action: [fly]}','','{scenario: shop}'),/invalid action sequence/],
  ['invalid_runtime_action',project('ai: {mode: runtime, instruction: Buy, action: fly}'),/Expected runtime action act, assert, type or read/],
  ['dataset_exhausted',project(`request: "${origin}/?\${data.readers.name}"`,'datasets:\n  readers:\n    rows: [{name: Ada}]\n',
    '{executor: http, scenario: shop, concurrency: 2}'),/Dataset exhausted: readers needs 2 rows, found 1/],
];
// feature: errorCodes/unknown_key errorCodes/invalid_request errorCodes/invalid_profile errorCodes/comment_cut errorCodes/criterion_target
// feature: errorCodes/conflicting_yaml_keys errorCodes/invalid_action_sequence errorCodes/invalid_runtime_action errorCodes/dataset_exhausted
for(const [code,text,message] of refused)
  test(code+' is reported for the file and stops its run before any request',async()=>{
    const file=code+'.yaml';
    await writeFile(join(dir,file),text);
    seen.length=0;
    const [author,run]=await Promise.all([miniperf('assistant','author','--file',file),miniperf('run',file,'--frozen')]);
    assert.equal(author.code,1);
    assert.equal(JSON.parse(author.stdout).validation.diagnostics[0].code,code,author.text);
    assert.equal(run.code,1);
    assert.match(run.text,message);
    assert.deepEqual(seen,[]);
  });

test('the corrected project is valid and sends its request',async()=>{
  await writeFile(join(dir,'good.yaml'),project(home,criteria('p95 of Home > 1m')));
  seen.length=0;
  const author=await miniperf('assistant','author','--file','good.yaml');
  assert.equal(JSON.parse(author.stdout).validation.valid,true,author.text);
  assert.equal((await miniperf('run','good.yaml','--frozen')).code,0);
  assert.deepEqual(seen,['/']);
});

// feature: errorCodes/invalid_criterion
test('invalid_criterion lists every refused rule at its line and stops the run',async()=>{
  await writeFile(join(dir,'rules.yaml'),project(home,criteria('latency > 1','p95 > 1s','fail > 1%, sometimes')));
  seen.length=0;
  const check=await miniperf('check','rules.yaml','--json');
  assert.equal(check.code,1);
  assert.deepEqual(JSON.parse(check.stdout).diagnostics.map(({line,message})=>[line,/criterion \d/.exec(message)[0]]),
    [[10,'criterion 1'],[12,'criterion 3']]);
  const author=await miniperf('assistant','author','--file','rules.yaml');
  assert.deepEqual(JSON.parse(author.stdout).validation.diagnostics.map(({code,line})=>[code,line]),[['invalid_criterion',10],['invalid_criterion',12]]);
  const run=await miniperf('run','rules.yaml');
  assert.equal(run.code,1);
  assert.match(run.text,/rules\.yaml:10:\d+ Journey criterion 1: journey rules use p0 to p100/);
  assert.deepEqual(seen,[]);
});

// feature: errorCodes/tool_error
test('tool_error is saved for a tool call that the server refuses, without its text',async()=>{
  await writeFile(join(dir,'tool.yaml'),project('call: stock.count',`tools:\n  stock: {http: "${origin}/tool"}\n`));
  const run=await miniperf('run','tool.yaml','--trust-tools','--output','tool-out');
  assert.equal(run.code,1);
  assert.match(run.text,/Tool stock\.count HTTP 500/);
  const file=(await readdir(join(dir,'tool-out'))).find(name=>name.endsWith('.tools.ldjson'));
  const {tool,outcome,code}=JSON.parse(await readFile(join(dir,'tool-out',file),'utf8'));
  assert.deepEqual([tool,outcome,code],['stock.count','failed','tool_error']);
  assert.doesNotMatch(run.text,/private detail/);
});

// feature: errorCodes/free_exhausted
test('free_exhausted stops the run with the reset time before its first request',async()=>{
  await writeFile(join(dir,'free.yaml'),project(home+'\n      - ai: {mode: runtime, action: assert, instruction: Is it open?}'));
  seen.length=0;
  const run=await miniperf('run','free.yaml','--runtime-provider','maxoperf','--runtime-endpoint',origin);
  assert.equal(run.code,1);
  assert.match(run.text,/Free runtime allowance exhausted\. Reset 2099-01-01T00:00:00Z.*Nothing was charged/);
  assert.deepEqual(seen,['/v1/miniperf/runtime/admit']);
});

// feature: errorCodes/score_regression
test('score_regression fails the run whose judge score fell below the last one',async()=>{
  await writeFile(join(dir,'judge.yaml'),project(`request:
          url: ${origin}/order
          judge:
            rubric: Names the order
            threshold: 0.5
            judges: [{provider: local, model: m}]
            baseline: {run: latest, max_score_drop: 0.05}`,'name: judged\n'));
  const run=()=>miniperf('run','judge.yaml','--judge-endpoint',origin+'/judge','--output','judge-out');
  assert.equal((await run()).code,0);
  score=0.7;
  const worse=await run();
  assert.equal(worse.code,1);
  assert.match(worse.text,/score_regression: score dropped by 0\.200/);
});

test('a wrong status on a judged step fails as an HTTP assertion and never reaches the judge',async()=>{
  await writeFile(join(dir,'judge-status.yaml'),project(`request:
          url: ${origin}/order
          status: 201
          judge:
            rubric: Names the order
            threshold: 0.5
            judges: [{provider: local, model: m}]`,'name: judged-status\n'));
  seen.length=0;
  const run=await miniperf('run','judge-status.yaml','--judge-endpoint',origin+'/judge','--output','judge-status-out');
  assert.notEqual(run.code,0);
  assert.match(run.text,/HTTP assertion failed: status 200/);
  assert.deepEqual(seen.filter(path=>path.startsWith('/judge')),[]);
});

// feature: errorCodes/file_missing errorCodes/not_hosted
test('the command accepts the lock of lockFor, which refuses a missing file and a project with tools',async()=>{
  const text=project("upload: {css: '#f', file: photo.txt}\n      - {id: basket, ai: Click Basket}",'','{scenario: shop}');
  const results={shop:{steps:[{id:'basket',provider:'mine',actions:[{click:{role:'button',name:'Basket'}}]}]}};
  const make=(inputs,more='')=>lockFor({files:{'hosted.yaml':text+more},inputs,entry:'hosted.yaml',results});
  const inputs={'photo.txt':Buffer.from('hi')},frozen=()=>miniperf('compile','hosted.yaml','--frozen');
  await writeFile(join(dir,'hosted.yaml'),text);
  await writeFile(join(dir,'photo.txt'),'hi');
  await writeFile(join(dir,'hosted.lock.yaml'),make(inputs));
  const accepted=await frozen();
  assert.equal(accepted.code,0,accepted.text);
  await writeFile(join(dir,'photo.txt'),'other');
  const drift=await frozen();
  assert.equal(drift.code,1);
  assert.match(drift.text,/changed photo\.txt/);
  await rm(join(dir,'photo.txt'));
  assert.equal((await frozen()).code,1);
  assert.throws(()=>make({}),{code:'file_missing',message:'file_missing: photo.txt'});
  assert.throws(()=>make(inputs,'tools: {}\n'),{code:'not_hosted'});
});
