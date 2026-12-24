// tier: e2e
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js');
const seen=[],asked=[];
let onAsk,running;

async function body(req){
  let raw='';
  for await(const chunk of req)raw+=chunk;
  return raw;
}
async function listen(handler){
  const server=createServer(handler).listen(0,'127.0.0.1');
  await once(server,'listening');
  return server;
}
const address=server=>'http://127.0.0.1:'+server.address().port;

// Inside the checkout, so that the plugin finds the packages like an installed one.
const dir=await mkdtemp(resolve('.tier-errors-'));
const shop=await listen(async(req,res)=>{
  await body(req);
  seen.push(req.method+' '+req.url);
  if(req.url==='/drop')return req.socket.destroy();
  if(req.url.startsWith('/broken'))return res.writeHead(500).end('no');
  if(req.url==='/binary')return res.writeHead(200,{'content-type':'application/octet-stream'}).end(Buffer.from([255,254,0,1]));
  res.writeHead(200,{'content-type':'application/json'}).end('{"status":"open"}');
});
const origin=address(shop);
// A model server that answers by the text of the instruction.
const model=await listen(async(req,res)=>{
  const {instruction,evidence:{observationId}}=JSON.parse(JSON.parse(await body(req)).messages.at(-1).content);
  asked.push(instruction);
  const reply=(schemaVersion,value)=>res.end(JSON.stringify({choices:[{finish_reason:'stop',
    message:{content:JSON.stringify({decision:{schemaVersion,observationId,...value}})}}]}));
  const send=(method,path)=>reply(2,{kind:'request',method,url:origin+path});
  if(onAsk)await onAsk(instruction);
  switch(instruction){
    case 'hang':return;
    case 'down':return res.writeHead(500).end();
    case 'denied':return res.writeHead(401).end();
    case 'false':return reply(2,{kind:'assertion',outcome:'fail'});
    case 'unsure':return reply(2,{kind:'assertion',outcome:'uncertain'});
    case 'no target':return reply(2,{kind:'action',op:'uncertain'});
    case 'no value':return reply(2,{kind:'value',path:'$.missing'});
    case 'not allowed':return send('DELETE','/order');
    case 'broken':case 'drop':case 'twice':return send('POST','/'+instruction);
    case 'undecided':return reply(3,{kind:'uncertain'});
    case 'text':return reply(3,{kind:'decision',value:'yes'});
    case 'no':return reply(3,{kind:'decision',value:false});
    case 'yes':return reply(3,{kind:'decision',value:true});
    default:return reply(2,{kind:'assertion',outcome:'pass'});
  }
});
const endpoint=address(model)+'/v1';
after(async()=>{
  for(const server of [shop,model]){server.closeAllConnections();server.close();}
  await rm(dir,{recursive:true,force:true});
});

const local=()=>['--runtime-provider','local','--runtime-model','m','--runtime-endpoint',endpoint];
/** Runs the project with the real command. Returns its exit code, its text and the receipts it saved. */
async function miniperf(name,project,{args=['run'],flags=local(),env={}}={}){
  const file=name+'.yaml',out=name+'-out';
  await writeFile(join(dir,file),JSON.stringify({version:1,...project}));
  const [command,...more]=args;
  const child=running=spawn(process.execPath,[cli,command,file,...more,...flags,...(command==='run'?['--output',out,'--plain']:[])],
    {cwd:dir,env:{...process.env,...env},timeout:30000});
  let text='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{text+=chunk;});
  const [code]=await once(child,'close');
  const files=await readdir(join(dir,out)).catch(()=>[]);
  const rows=await Promise.all(files.filter(item=>item.endsWith('.ai.ldjson')).map(async item=>
    (await readFile(join(dir,out,item),'utf8')).trim().split('\n').map(line=>JSON.parse(line))));
  return {code,text,receipts:rows.flat()};
}
const one=(steps,more={})=>({execution:[{executor:'http',scenario:'s',iterations:1}],scenarios:{s:{steps,...more}}});
const codes=result=>result.receipts.map(row=>row.reasonCode);
const get=()=>({request:origin+'/order'});
const ai=(instruction,action='assert',more={})=>[get(),{ai:{mode:'runtime',action,instruction,...more}}];
const act=instruction=>ai(instruction,'act',{allow:{origins:[origin],methods:['POST'],calls:1}});
const wait=(question,timeout)=>({waitFor:{ai:question,maxAttempts:2,timeout,interval:'1ms',refresh:{url:origin+'/order'}}});

// One scenario per code: a failed decision ends its iteration. [steps, outcome, requests besides /order]
const table={
  ASSERTION_FALSE:[ai('false'),'assertion_failed'],
  ASSERTION_UNCERTAIN:[ai('unsure')],
  TARGET_UNCERTAIN:[act('no target')],
  VALUE_UNAVAILABLE:[ai('no value','read')],
  PROVIDER_UNAVAILABLE:[ai('down')],
  NOT_AUTHORIZED:[ai('denied')],
  EVIDENCE_UNAVAILABLE:[[{request:origin+'/binary'},ai('never asked')[1]]],
  REQUEST_DENIED:[act('not allowed')],
  REQUEST_FAILED:[act('broken'),,'POST /broken'],
  ACTION_UNCERTAIN:[act('drop'),,'POST /drop'],
  CALL_BUDGET_EXCEEDED:[[{repeat:2,steps:act('twice')}],,'POST /twice'],
  DECISION_UNCERTAIN:[[get(),{decide:{ai:'undecided'},save:'answer'}]],
  DECISION_INVALID:[[get(),{decide:{ai:'text'},save:'answer'}]],
  ATTEMPTS_EXHAUSTED:[[get(),wait('no','5s')]],
  TIMEOUT:[[get(),wait('hang','300ms')]],
  CONTROL_FAILED:[[get(),{if:{ai:'yes'},then:[{request:{url:origin+'/broken-branch',status:200}}]}],,'GET /broken-branch'],
  CONTROL_PASSED:[[get(),{if:{ai:'yes'},then:[{request:origin+'/branch'}]}],'passed','GET /branch'],
};
const names=Object.keys(table);
const run=await miniperf('table',{
  execution:names.map(scenario=>({executor:'http',scenario,iterations:1})),
  scenarios:Object.fromEntries(names.map(name=>[name,{steps:table[name][0]}])),
  // Every scenario must finish, so the first failure may not stop the run.
  reporting:[{module:'passfail',criteria:['fail > 1%']}],
});

test('a run with failed decisions exits 1 and links the explanation of the code',()=>{
  assert.equal(run.code,1,run.text);
  assert.match(run.text,/docs\/errors\.md#runtime_ai_\w+/);
  assert.ok(!asked.includes('never asked'));
});

// feature: errorCodes/RUNTIME_AI_ASSERTION_FALSE errorCodes/RUNTIME_AI_ASSERTION_UNCERTAIN errorCodes/RUNTIME_AI_TARGET_UNCERTAIN errorCodes/RUNTIME_AI_VALUE_UNAVAILABLE
// feature: errorCodes/RUNTIME_AI_PROVIDER_UNAVAILABLE errorCodes/RUNTIME_AI_NOT_AUTHORIZED errorCodes/RUNTIME_AI_EVIDENCE_UNAVAILABLE errorCodes/RUNTIME_AI_TIMEOUT
// feature: errorCodes/RUNTIME_AI_REQUEST_DENIED errorCodes/RUNTIME_AI_REQUEST_FAILED errorCodes/RUNTIME_AI_ACTION_UNCERTAIN errorCodes/RUNTIME_AI_CALL_BUDGET_EXCEEDED
// feature: errorCodes/RUNTIME_AI_DECISION_UNCERTAIN errorCodes/RUNTIME_AI_DECISION_INVALID errorCodes/RUNTIME_AI_ATTEMPTS_EXHAUSTED errorCodes/RUNTIME_AI_CONTROL_FAILED errorCodes/RUNTIME_AI_CONTROL_PASSED
for(const [name,[,outcome='operational_failure',effect]] of Object.entries(table))
  test('RUNTIME_AI_'+name+' is a receipt of its scenario and only its reviewed request was sent',()=>{
    const rows=run.receipts.filter(row=>row.scenario===name);
    const row=rows.findLast(item=>item.reasonCode==='RUNTIME_AI_'+name);
    assert.ok(row,JSON.stringify(rows));
    assert.equal(row.outcome,outcome);
    if(effect)assert.equal(seen.filter(item=>item===effect).length,1,seen.join());
    if(name==='REQUEST_DENIED')assert.ok(asked.includes('not allowed')&&!seen.includes('DELETE /order'));
  });

// feature: errorCodes/RUNTIME_AI_BUDGET_EXCEEDED
test('RUNTIME_AI_BUDGET_EXCEEDED stops the decision after the last paid one',async()=>{
  const steps=[...ai('first'),ai('over budget')[1]];
  const result=await miniperf('budget',one(steps,{runtimeAi:{budget:{max_decisions:1}}}));
  assert.equal(result.code,1);
  assert.deepEqual(codes(result),['assertion_passed','RUNTIME_AI_BUDGET_EXCEEDED']);
  assert.ok(asked.includes('first')&&!asked.includes('over budget'));
});

// feature: errorCodes/RUNTIME_AI_SAMPLED_OUT
test('RUNTIME_AI_SAMPLED_OUT skips the decisions outside the sample',async()=>{
  const project=one(ai('sampled'),{runtimeAi:{sampling:{strategy:'iterationsEvery',iterationsEvery:3}}});
  project.execution[0].iterations=3;
  const result=await miniperf('sampled',project,{flags:[...local(),'--json']});
  assert.equal(result.code,0,result.text);
  assert.equal(asked.filter(item=>item==='sampled').length,1);
  assert.deepEqual(codes(result),['assertion_passed']);
  assert.match(result.text,/"sampledOut":\s*2/);
});

// feature: errorCodes/RUNTIME_AI_HOOK_FAILED
test('RUNTIME_AI_HOOK_FAILED names the hook and never asks the model',async()=>{
  await writeFile(join(dir,'log.mjs'),"export async function note(){throw Error('hook-broke');}");
  const project={...one(ai('behind a hook')),tools:{log:'./log.mjs'},hooks:{beforeInference:[{call:'log.note'}]}};
  const result=await miniperf('hook',project,{flags:[...local(),'--trust-tools']});
  assert.equal(result.code,1);
  assert.match(result.text,/log\.note/);
  assert.deepEqual(codes(result),['RUNTIME_AI_HOOK_FAILED']);
  assert.ok(!asked.includes('behind a hook'));
});

// feature: errorCodes/RUNTIME_AI_CANCELLED
test('RUNTIME_AI_CANCELLED is saved when the run is stopped while the model answers',{skip:process.platform==='win32'},async()=>{
  onAsk=()=>running.kill('SIGTERM');
  const result=await miniperf('cancelled',one([...ai('hang'),{request:origin+'/after-cancel'}]));
  onAsk=undefined;
  assert.notEqual(result.code,0);
  assert.deepEqual(codes(result),['RUNTIME_AI_CANCELLED']);
  assert.ok(!seen.includes('GET /after-cancel'));
});

// feature: errorCodes/RUNTIME_AI_SOURCE_CHANGED
test('RUNTIME_AI_SOURCE_CHANGED stops a live compile whose file changes during a decision',async()=>{
  const steps=[get(),{if:{ai:'yes'},then:[{request:origin+'/changed'}]}];
  onAsk=()=>writeFile(join(dir,'changed.yaml'),JSON.stringify({version:1,...one([get()])}));
  const result=await miniperf('changed',one(steps),{args:['compile','--live','--evaluate-runtime','--progress']});
  onAsk=undefined;
  assert.equal(result.code,1);
  assert.match(result.text,/RUNTIME_AI_SOURCE_CHANGED/);
  assert.ok(!seen.includes('GET /changed'));
});

// feature: errorCodes/RUNTIME_AI_PROVIDER_REFUSED
test('RUNTIME_AI_PROVIDER_REFUSED is the code for a provider plugin that declines',async()=>{
  const home=join(dir,'node_modules','journey-probe');
  await mkdir(home,{recursive:true});
  await writeFile(join(home,'package.json'),'{"name":"journey-probe","version":"1.0.0","type":"module","exports":"./index.js"}');
  await writeFile(join(home,'index.js'),`
import {InferenceFailure} from '@maxoperf/miniperf-sdk';
const provider={version:'1.0',capabilities:{operations:['runtime'],maxInputBytes:65536,toolProposals:false,vision:true},
  async *stream(){throw new InferenceFailure('refused');}};
export default {manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
  hooks:['stream'],controls:[],sampleKinds:[],capabilities:['assistant:inference']},contributions:{inferenceProviders:{chat:provider}}};
`);
  const result=await miniperf('refused',one(ai('declined')),{env:{MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'},
    flags:['--runtime-provider','plugin:journey-probe#probe:chat','--runtime-model','m','--runtime-endpoint',endpoint]});
  assert.equal(result.code,1);
  assert.deepEqual(codes(result),['RUNTIME_AI_PROVIDER_REFUSED'],result.text);
});
