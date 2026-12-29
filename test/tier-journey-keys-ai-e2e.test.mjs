// tier: e2e
import {after,before,describe,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// One local server is the shop and both models. "writer" compiles and "reader" decides during a run.
const chrome=process.env.MINIPERF_TEST_CHROME,k6=process.env.MINIPERF_K6_PATH;
let cwd,url,hits=[],asked=[],thinking=0;
const page='<form action=/sent><input id=name name=name><input id=city name=city><button id=send>Send</button></form>';
const typed=(css,value)=>({type:{css,value}}),click=css=>({click:{css}}),local='__MINIPERF_LOCAL_INPUT__';
const open=path=>[{request:{method:'GET',url:url+path,followRedirects:false}}];
const answers={
  'Open the order':()=>open('order'),
  'Open the list':()=>open('list'),
  'Leave the shop':()=>[{request:{method:'DELETE',url:url+'order',followRedirects:false}}],
  'Fill in the reader':()=>[typed('#name',local),typed('#city',local)],
  'Make up a reader':()=>[typed('#name','Grace')],
  'Fill #name':()=>[typed('#name',local)],
  'Type Eve into #name, then click #send':()=>[typed('#name','Eve'),click('#send')],
};
function reply(model,data){
  // Guidance comes before the authored sentence and the names of local inputs after it.
  const lines=data.instruction.split('\n'),line=lines.find(text=>Object.hasOwn(answers,text))??lines.at(-1);
  asked.push({model,line,...data});
  if(model==='writer'){
    const steps=answers[line]?.()??[];
    return data.view?{steps:[...steps,{done:true,left:[]}]}:{steps,left:[]};
  }
  const {observationId,elements}=data.evidence,same={schemaVersion:2,observationId};
  const send=elements?.find(({name})=>name==='Send');
  return {decision:send?{...same,kind:'action',op:'click',targetRef:send.ref}:{...same,kind:'assertion',outcome:line==='Is it lost?'?'fail':'pass'}};
}
const server=createServer(async(req,res)=>{
  let text='';
  for await(const part of req)text+=part;
  if(req.url!=='/v1/chat/completions'){
    hits.push({path:req.url,agent:req.headers['user-agent']??''});
    const html=req.url==='/form'||req.url.startsWith('/sent');
    return res.writeHead(200,{'content-type':html?'text/html':'application/json'}).end(html?page:'{"state":"paid"}');
  }
  const {model,messages}=JSON.parse(text),{content}=messages.at(-1);
  if(model==='reader')await new Promise(done=>setTimeout(done,thinking));
  const answer=reply(model,JSON.parse(typeof content==='string'?content:content[0].text));
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}));
});
const paths=(start='/')=>hits.map(({path})=>path).filter(path=>path.startsWith(start)&&path!=='/favicon.ico');
const question=line=>asked.find(item=>item.line===line)??assert.fail('no model got '+line);
const models=()=>asked.map(({model,line})=>model+': '+line);
async function command(name,project,...args){
  await writeFile(join(cwd,'shop.yaml'),stringify({version:1,...project}));
  const provider=[...(name==='compile'?['compile']:['compile','runtime'])].flatMap(phase=>['--'+phase+'-provider','local',
    '--'+phase+'-model',phase==='compile'?'writer':'reader','--'+phase+'-endpoint',url+'v1']);
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),name,'shop.yaml','--trust-tools','--json',
    ...(name==='run'?['--output','out']:[]),...args,...provider],{cwd,timeout:60000,env:{...process.env,HOME:cwd,XDG_CONFIG_HOME:cwd}});
  return JSON.parse(stdout);
}
const run=(project,...args)=>command('run',project,'--allow-generated',...args);
const reset=()=>{hits=[];asked=[];};
const http=(steps,scenario={},row={})=>({execution:[{scenario:'shop',executor:'http',...row}],scenarios:{shop:{...scenario,steps}}});

before(async()=>{
  cwd=await mkdtemp(join(tmpdir(),'journey-ai-keys-'));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  url='http://127.0.0.1:'+server.address().port+'/';
  await writeFile(join(cwd,'shop.mjs'),'export const price=()=>10;\nexport const stock=({sku})=>sku+"-3";\n');
  for(const scope of ['project','scenario','step'])await writeFile(join(cwd,scope+'.md'),'File of the '+scope+'\n');
});
after(()=>{server.closeAllConnections();server.close();return rm(cwd,{recursive:true,force:true});});

describe('AI steps of an HTTP scenario',()=>{
  const get={request:{get url(){return url+'state';}}};
  before(async()=>{
    reset();
    const allow={origins:[url.slice(0,-1)],methods:['GET']};
    await run({ai:{mode:'runtime'},workspace:{directives:['Rule of the workspace']},directives:['Rule of the project'],instructions:['project.md'],
      tools:{shop:{module:'./shop.mjs',functions:{price:{ai:true,description:'Price of one book'},stock:{ai:true}}}},
      execution:[{scenario:'asked',executor:'http'},{scenario:'made',executor:'http'}],
      scenarios:{
        asked:{directives:['Rule of the scenario'],instructions:['scenario.md'],steps:[get,
          {ai:{instruction:'Is it paid?',directives:['Rule of the step'],instructions:['step.md'],tools:['shop.price',{call:'shop.stock',with:{sku:'a'}}]}},
          {ai:{instruction:'Open the list',mode:'compiled',allow}}]},
        made:{ai:{mode:'compiled'},steps:[{ai:{instruction:'Open the order',allow}}]},
      }});
  },{timeout:60000});

  // feature: projectKeys/ai scenarioKeys/ai aiKeys/mode aiKeys/instruction
  test('the narrowest ai mode decides which model gets the instruction',()=>
    assert.deepEqual(models().sort(),['reader: Is it paid?','writer: Open the list','writer: Open the order']));
  // feature: projectKeys/workspace projectKeys/directives projectKeys/instructions scenarioKeys/directives scenarioKeys/instructions
  // feature: aiKeys/directives aiKeys/instructions
  test('the model gets the guidance of every scope, broadest first',()=>
    assert.deepEqual(question('Is it paid?').instruction.split('\n'),['Rule of the workspace','File of the project','Rule of the project',
      'File of the scenario','Rule of the scenario','File of the step','Rule of the step','Is it paid?']));
  // feature: aiKeys/tools toolKeys/description
  test('a required lookup is in the evidence and an optional tool is offered with its description',()=>{
    const {evidence,toolDetails}=question('Is it paid?');
    assert.deepEqual(evidence.lookups,[{name:'shop.stock',result:'a-3'}]);
    assert.deepEqual(toolDetails,[{name:'shop.price',description:'Price of one book'}]);
  });
  // feature: aiKeys/allow
  test('allow limits the request that the model may make',async()=>{
    const allow={origins:[url.slice(0,-1)],methods:['GET']};
    assert.deepEqual(question('Open the order').allow,allow);
    assert.deepEqual(paths().sort(),['/list','/order','/state']);
    reset();
    await assert.rejects(run(http([{ai:{instruction:'Leave the shop',allow}}])),error=>error.code>0&&/unsafe compiled action/.test(error.stderr));
    assert.deepEqual([models(),paths()],[['writer: Leave the shop'],[]]);
  });
  test('a failed AI check fails the command',async()=>{
    reset();
    await assert.rejects(run(http([get,{ai:{instruction:'Is it lost?',mode:'runtime'}}])),error=>error.code>0);
    assert.deepEqual(models(),['reader: Is it lost?']);
  });
  // feature: scenarioKeys/runtimeAi
  test('runtimeAi asks the model for the first users only',async()=>{
    reset();
    const report=await run(http([get,{ai:{instruction:'Is it paid?',mode:'runtime'}}],{runtimeAi:{sampling:{strategy:'cohort',users:1}}},{concurrency:3}));
    assert.deepEqual([models(),paths().length],[['reader: Is it paid?'],3]);
    assert.deepEqual([report.aiDecisions.sampled,report.aiDecisions.sampledOut],[1,2]);
  });
  // Two scenarios of two users each. Each scenario judges its own runtimeAi block, and `a` has none.
  const two=(first={},second={})=>({execution:[{scenario:'a',executor:'http',concurrency:2},{scenario:'b',executor:'http',concurrency:2}],
    scenarios:{a:{...first,steps:[get,{ai:{instruction:'Is it paid?',mode:'runtime'}}]},b:{...second,steps:[get,{ai:{instruction:'Is it paid?',mode:'runtime'}}]}}});
  // feature: scenarioKeys/runtimeAi
  test('runtimeAi of one scenario samples only that scenario',async()=>{
    reset();
    const report=await run(two({},{runtimeAi:{sampling:{strategy:'cohort',users:1}}}));
    assert.deepEqual([models().length,report.aiDecisions.sampled,report.aiDecisions.sampledOut],[3,3,1]);
  });
  // feature: scenarioKeys/runtimeAi
  test('runtimeAi of the first scenario does not sample the second',async()=>{
    reset();
    const report=await run(two({runtimeAi:{sampling:{strategy:'cohort',users:1}}}));
    assert.deepEqual([models().length,report.aiDecisions.sampled,report.aiDecisions.sampledOut],[3,3,1]);
  });
  // feature: scenarioKeys/runtimeAi
  test('different runtimeAi budgets warn once, and the first applies to the run',async()=>{
    reset();
    await writeFile(join(cwd,'shop.yaml'),stringify({version:1,...two({runtimeAi:{budget:{max_decisions:9}}},{runtimeAi:{budget:{max_decisions:8}}})}));
    const {stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','shop.yaml','--allow-generated','--json','--output','out-budget',
      '--compile-provider','local','--compile-model','writer','--compile-endpoint',url+'v1',
      '--runtime-provider','local','--runtime-model','reader','--runtime-endpoint',url+'v1'],{cwd,timeout:60000,env:{...process.env,HOME:cwd,XDG_CONFIG_HOME:cwd}});
    assert.equal(stderr.match(/Scenarios give different runtimeAi budgets/g)?.length,1,stderr);
    assert.match(stderr,/budget of scenario "a" applies to the whole run/);
  });
  // feature: executionKeys/driver executionKeys/executor
  test('executor http sends the requests itself or lets the driver send them',{skip:!k6&&'needs MINIPERF_K6_PATH'},async()=>{
    for(const [row,agent] of [[{},/^(?!k6)/],[{driver:'k6',iterations:1},/k6\//]]){
      reset();
      await run(http([{id:'state',request:{url:url+'state',status:200}},{id:'paid',ai:{instruction:'Is it paid?',mode:'runtime'}}],{},row));
      assert.deepEqual([models(),paths()],[['reader: Is it paid?'],['/state']]);
      assert.match(hits[0].agent,agent);
    }
  });
});

describe('AI steps of a browser scenario',{skip:!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable'},()=>{
  const browser={executablePath:chrome,timeout:'4s'},form=(...steps)=>({steps:[{go:url+'form'},...steps]}),sent=()=>paths('/sent');
  before(async()=>{
    reset();
    const project={browser,scenarios:{
      inputs:form({ai:{instruction:'Fill in the reader',formInputs:{'#name':'Ada','#city':'Rome'}}},click('#send')),
      synthetic:form({ai:{instruction:'Make up a reader',data:'synthetic'}},click('#send')),
      input:form({ai:{instruction:'Fill #name',action:'type',input:'Bob'}},click('#send')),
      order:form({ai:{instruction:'Type Eve into #name, then click #send',action:['type','click']}}),
      own:form({ai:{instruction:'Send the own steps',compiled:[typed('#name','Own'),click('#send')]}}),
    }};
    await command('compile',project);
    await run(project,'--frozen');
  },{timeout:120000});

  // feature: aiKeys/formInputs aiKeys/input
  test('formInputs and input reach the form but not the model',()=>{
    assert.ok(sent().includes('/sent?name=Ada&city=Rome'),sent().join());
    assert.ok(sent().includes('/sent?name=Bob&city='),sent().join());
    assert.doesNotMatch(JSON.stringify(asked),/Ada|Rome|Bob/);
  });
  // feature: aiKeys/data
  test('data: synthetic lets the model invent the value',()=>{
    assert.match(question('Make up a reader').instruction,/synthetic public test data/);
    assert.ok(sent().includes('/sent?name=Grace&city='),sent().join());
  });
  // feature: aiKeys/action
  test('an action list is an order for the model',()=>{
    assert.match(question('Type Eve into #name, then click #send').instruction,/action sequence in order: type, ?click/);
    assert.ok(sent().includes('/sent?name=Eve&city='),sent().join());
  });
  // feature: aiKeys/compiled
  test('compiled steps run without a model',()=>{
    assert.ok(sent().includes('/sent?name=Own&city='),sent().join());
    assert.equal(asked.some(({line})=>line==='Send the own steps'),false);
  });
  test('an answer that breaks the action list or misses an input stops compile',async()=>{
    for(const ai of [{instruction:'Type Eve into #name, then click #send',action:['click','type']},{instruction:'Fill #name',formInputs:{'#city':'Rome'}}])
      await assert.rejects(command('compile',{browser,scenarios:{shop:form({ai})}}),error=>error.code>0&&/shop\.yaml:9: compile provider failed \(invalid_response\)|invalid or unsafe compiled action/.test(error.stderr));
  });

  const gone=(locators,extra)=>({browser,scenarios:{shop:form({ai:{instruction:'Send it',action:'act',compiled:[{click:{locators}}],...extra}})}});
  const css=value=>({by:'css',value}),both=[css('#gone'),css('#send')],only=[css('#gone')];
  // feature: aiKeys/heal aiKeys/ai_fallback
  for(const [name,locators,extra,passes,calls,wait=0] of [
    ['a second locator heals a step',both,{},true,0],
    ['heal: forbidden keeps a broken step broken',both,{heal:'forbidden'},false,0],
    ['the model heals a step without another locator',only,{},true,1],
    ['ai_fallback: false never asks the model',only,{ai_fallback:false},false,0],
    // Bug: the search used up the time of the step, and the model had one second left to answer.
    ['a model that takes longer than the rest of the step heals it',only,{},true,1,3000],
  ])test(name,async()=>{
    reset();thinking=wait;
    const code=await run(gone(locators,extra)).then(()=>0,error=>error.code).finally(()=>{thinking=0;});
    assert.deepEqual([code===0,sent().length,asked.length],[passes,passes?1:0,calls]);
  });
});
