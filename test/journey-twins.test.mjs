// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileSteps} from '../dist/journey/compile.js';
import {compileJourney,planJourney} from '@maxoperf/miniperf';

async function setup(t){
  const dir=await mkdtemp(join(process.cwd(),'.twins-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  const put=step=>writeFile(file,stringify({scenarios:{shop:{steps:[step]}}}));
  await put({ai:'Choose cart'});
  const lock=async()=>parse(await readFile(join(dir,'shop.lock.yaml'),'utf8'));
  const signal=new AbortController().signal;
  return {file,lock,put,options:{signal,file,scenario:'shop',frozen:false}};
}

test('explicit twin stays out of runtime instructions and activates without a provider',async t=>{
  const {options,put,file}=await setup(t);
  const compiled={click:{locators:[{by:'css',value:'#edited'}]}};
  const step={id:'primary',ai:{instruction:'Choose cart',action:'act',mode:'runtime',compiled}};
  await put(step);
  assert.equal(planJourney(file,{explain:true})[0].resolution[0].compiled,'inactive');
  const [runtime]=await compileSteps([step],options);
  assert.deepEqual(runtime,{id:'primary',ai:{instruction:'Choose cart',action:'act',mode:'runtime'}});
  step.ai.mode='compiled';
  await put(step);
  await assert.rejects(compileJourney(file,{...options,frozen:true}),/stale/);
  const decisions=[];
  const report=await compileJourney(file,{...options,onProgress:e=>decisions.push(e.decision)});
  assert.deepEqual(report.generated,[]);
  assert.deepEqual(decisions,['pinned']);
  assert.equal(planJourney(file,{explain:true})[0].resolution[0].compiled,'active');
  assert.deepEqual(await compileSteps([step],{...options,frozen:true}),[{id:'primary',intent:'Choose cart',...compiled}]);
  compiled.click.locators[0].value='#other';
  await assert.rejects(compileSteps([step],{...options,frozen:true}),/stale/);
});

test('returning to exact reviewed inputs reuses generated actions and preserves review requirements',async t=>{
  const {lock,options}=await setup(t);
  const source={id:'first',ai:{instruction:'Choose cart',mode:'compiled',action:'act'}};
  const runtime={...source,ai:{...source.ai,mode:'runtime'}};
  let calls=0;
  const provider=async()=>{calls++;return [{click:{css:'#reviewed'}}];};
  const before=await compileSteps([source],{...options,provider});
  const original=(await lock()).scenarios.shop.steps;
  await compileSteps([runtime],options);
  assert.deepEqual((await lock()).scenarios.shop.steps,[]);
  assert.deepEqual((await lock()).scenarios.shop.inactive,original);
  assert.deepEqual(await compileSteps([runtime],{...options,frozen:true}),[runtime]);
  await assert.rejects(compileSteps([{go:'https://example.test'},source],options),/needs an AI provider to compile/);
  const generated=[];
  assert.deepEqual(await compileSteps([source],{...options,provider,onProviderActions:id=>generated.push(id)}),before);
  assert.equal(calls,1);
  assert.deepEqual(generated,['first']);
  assert.equal((await lock()).scenarios.shop.inactive,undefined);
});

test('mode compatibility and nested action restrictions are checked even for inactive alternatives',async t=>{
  const {put,file,options}=await setup(t);
  const ai={instruction:'Check order',mode:'runtime',action:'assert'};
  for(const entry of [
    {...ai,compiled:{click:{css:'#x'}}},
    {...ai,compiled:{assertEval:{expression:'1'}}},
    {...ai,compiled:{assertTitle:{expected:'ok'},call:'x.y'}},
    {...ai,compiled:{assertText:{css:'button',expected:'yes',hooks:{}}}},
    {...ai,action:'type',input:'a',compiled:{type:{css:'input',value:'b'}}},
    {...ai,action:'read',compiled:{storeText:{css:'p'}}},
    {...ai,mode:'compile-on-run',compiled:{assertTitle:{expected:'yes'}}}
  ]){
    await put({ai:entry});
    assert.throws(()=>planJourney(file),/compiled|read requires/);
    await assert.rejects(compileSteps([{ai:entry}],options),/compiled|read requires/);
  }
});

for(const shorthand of [false,true])test('live compile and frozen replay use typed, read and assertion alternatives in Chrome, shorthand='+shorthand, {
  timeout:30000,skip:!process.env.MINIPERF_TEST_CHROME
},async t=>{
  const {createServer}=await import('node:http');
  const {runJourney}=await import('@maxoperf/miniperf');
  const {file,options}=await setup(t);
  let visits=0;
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico') return res.writeHead(204).end();
    visits++;
    res.writeHead(200,{'content-type':'text/html'}).end('<title>Shop</title><input id="name"><button onclick="document.querySelector(\'output\').textContent=document.querySelector(\'input\').value">Send</button><output></output>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const pin=(action,compiled,extra={})=>({ai:{action,instruction:'Check item',compiled,...extra}});
  const steps=[
    {go:'http://127.0.0.1:'+server.address().port},
    pin('type',{type:{locators:[{by:'id',value:'name'}],text:'Ada'}},{input:'Ada'}),
    pin('act',{click:{role:'button',name:'Send'}}),
    {...pin('read',[{id:'output',storeText:{css:'output'}}]),save:'answer'},
    pin('assert',{assertValue:{css:'input',expected:'${answer}'}}),
    pin('assert',{assertText:{css:'output',expected:'Ada'}}),
    pin('assert',{assertTitle:{expected:'Shop'}}),
    pin('assert',{assertPageContains:{text:'Ada',match:'contains'}})
  ];
  if(shorthand)for(const step of steps){
    if(!step.ai)continue;
    delete step.ai.action;
    delete step.ai.input;
  }
  await writeFile(file,stringify({browser:{name:'chrome',executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{...(shorthand?{}:{ai:{mode:'compiled'}}),steps}}}));
  const signal=options.signal;
  await compileJourney(file,{signal,live:true,trustTools:true});
  assert.equal(visits,1);
  const report=await runJourney(file,{signal,trustTools:true,frozen:true,directory:file+'.out'});
  assert.equal(report.completed,1);
  assert.equal(visits,2);
});

test('named compiled alternatives preserve the AI instruction across review, mode changes and offline replay',{
  timeout:45000,skip:!process.env.MINIPERF_TEST_CHROME
},async t=>{
  const {createServer}=await import('node:http');
  const {runJourney,previewFlowSnapshot,pinJourneyFlows}=await import('@maxoperf/miniperf');
  const {file,options:{signal}}=await setup(t);
  const hits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    hits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(
      '<input id="name"><button id="submit" onclick="document.querySelector(\'output\').textContent=document.querySelector(\'input\').value">Send</button><output></output>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const map=file+'.map';
  const page={elements:{
    name:{locators:[{by:'id',value:'name'}]},
    send:{role:'button',name:'Send',elementId:'submit'},
    result:{css:'output'}
  }};
  await writeFile(map,stringify(page));
  const steps=[
    {go:'http://127.0.0.1:'+server.address().port},
    {ai:{action:'type',instruction:'Enter name',input:'Ada',compiled:{type:{target:'form.name',value:'Ada'}}}},
    {ai:{action:'act',instruction:'Send form',compiled:{click:'form.send'}}},
    {ai:{action:'read',instruction:'Read result',compiled:{storeText:'form.result'}},save:'answer'},
    {ai:{action:'assert',instruction:'Verify name',compiled:{assertValue:{target:'form.name',expected:'${answer}'}}}},
    {ai:{action:'assert',instruction:'Verify result',compiled:{assertText:{target:'form.result',expected:'Ada'}}}}
  ];
  const doc={pages:{form:'shop.yaml.map'},browser:{executablePath:process.env.MINIPERF_TEST_CHROME,timeout:'3s'},
    scenarios:{shop:{ai:{mode:'runtime'},steps}}};
  await writeFile(file,stringify(doc));
  const [inactive]=planJourney(file,{explain:true});
  assert.deepEqual(inactive.pageUses.map(u=>u.target),['form.name','form.send','form.result','form.name','form.result']);
  assert.ok(inactive.resolution.every(r=>r.compiled==='inactive'));
  doc.scenarios.shop.ai.mode='compiled';
  await writeFile(file,stringify(doc));
  const preview=previewFlowSnapshot(file,'shop');
  page.elements.send.elementId='changed';
  await writeFile(map,stringify(page));
  await assert.rejects(pinJourneyFlows(file,'shop',preview.revision),/review|revision/i);
  assert.deepEqual(hits,[]);
  page.elements.send.elementId='submit';
  await writeFile(map,stringify(page));
  await pinJourneyFlows(file,'shop',preview.revision);
  await rm(map);
  const pinned=parse(await readFile(file,'utf8'));
  assert.deepEqual(pinned.scenarios.shop.steps,steps);
  const suggestions=await compileJourney(file,{signal,live:true,suggestPages:true,trustTools:true});
  assert.deepEqual(suggestions.suggestions,[]);
  const report=await runJourney(file,{signal,trustTools:true,frozen:true,directory:file+'.out'});
  assert.equal(report.completed,1);
  assert.deepEqual(hits,['/','/']);
});

test('named AI targets cannot supply assertion values, input or extra actions',async t=>{
  const {file}=await setup(t);
  const ai={instruction:'Check value',mode:'runtime',action:'assert',compiled:{assertValue:{target:'cart.total'}}};
  for(const element of [{css:'output',expected:'fake'},{css:'input',hooks:{}},{css:'input',value:'injected'}]){
    await writeFile(file+'.map',stringify({elements:{total:element}}));
    await writeFile(file,stringify({pages:{cart:'shop.yaml.map'},scenarios:{shop:{steps:[{ai}]}}}));
    assert.throws(()=>planJourney(file),/compiled|locator/);
  }
});

test('ordered pins validate every child, retain parent hooks and strip inactive alternatives',async t=>{
  const {options,put,file}=await setup(t);
  const check={assertText:{css:'output',expected:'Ada'}};
  const ai={instruction:'Check results',mode:'compiled',action:'assert',compiled:[{id:'one',...check},check]};
  const step={id:'verify',ai,hooks:{before:[]}};
  const [group]=await compileSteps([step],options);
  assert.deepEqual(group,{id:'verify',transaction:'verify',hooks:step.hooks,steps:[{id:'verify.one',intent:'Check results',...check},{id:'verify.2',intent:'Check results',...check}]});
  const [partial]=await compileSteps([step],{...options,until:'verify.one'});
  assert.deepEqual(partial.steps,group.steps.slice(0,1));
  assert.deepEqual(await compileSteps([step],{...options,step:'steps[0].ai.compiled[1]'}),[group]);
  ai.mode='runtime';
  await assert.rejects(compileSteps([step],{...options,until:'verify.one'}),/inactive/);
  const [active]=await compileSteps([step],options);
  assert.equal('compiled' in active.ai,false);
  for(const compiled of [[],[check,null],[check,{click:{css:'button'}}],[check,{call:'x.y'}],
    [{id:'dup',...check},{id:'dup',...check}],[{...check,hooks:{}}],Array(41).fill(check)]){
    await put({ai:{...ai,compiled}});
    assert.throws(()=>planJourney(file),/compiled/);
    await assert.rejects(compileSteps([{ai:{...ai,compiled}}],options),/compiled/);
  }
});

test('mixed pins and repeated assertions select by priority, stop on mismatch and replay offline',{
  timeout:45000,skip:!process.env.MINIPERF_TEST_CHROME
},async t=>{
  const {runJourney}=await import('@maxoperf/miniperf');
  const {createServer}=await import('node:http');
  const {file,options:{signal}}=await setup(t);
  const server=createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(
    '<input id="a"><input id="b"><button onclick="document.querySelector(\'output\').textContent=a.value+b.value">Send</button><output></output>'));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  await writeFile(file+'.map',stringify({elements:{result:{locators:[{by:'id',value:'missing'},{by:'css',value:'output'}]}}}));
  const status={id:'status',assertText:{target:'form.result',expected:'Ada'}};
  const steps=[{go:'http://127.0.0.1:'+server.address().port},
    {id:'send',ai:{instruction:'Enter two names and send',action:'act',compiled:[
      {type:{css:'#a',value:'A'}},{type:{locators:[{by:'id',value:'b'}],value:'da'}},{click:{css:'button'}},status]}},
    {id:'confirmed',ai:{action:'assert',instruction:'Check form',compiled:[
      {id:'result',assertText:{locators:[{by:'css',value:'output'},{by:'css',value:'button'}],expected:'Ada'}},
      {id:'button',assertText:{css:'button',expected:'Send'}},status]}}];
  const write=()=>writeFile(file,stringify({pages:{form:'shop.yaml.map'},browser:{executablePath:process.env.MINIPERF_TEST_CHROME,timeout:'1s'},
    scenarios:{shop:{ai:{mode:'compiled'},steps}}}));
  await write();
  assert.equal(planJourney(file,{explain:true})[0].pageUses.length,2);
  await compileJourney(file,{signal,live:true,trustTools:true});
  const samples=[];
  const run=directory=>runJourney(file,{signal,trustTools:true,frozen:true,directory:file+directory,sample:s=>samples.push(s)});
  assert.equal((await run('.ok')).completed,1);
  assert.deepEqual(samples.filter(s=>s.stepLabel?.startsWith('confirmed.')).map(s=>s.stepLabel),['confirmed.result','confirmed.button','confirmed.status']);
  steps[2].ai.compiled[0].assertText.expected='Send';
  await write();
  await assert.rejects(run('.stale'),/stale/);
  await compileJourney(file,{signal});
  samples.length=0;
  await run('.failed').catch(e=>assert.match(e.message,/fail|assert/i));
  assert.deepEqual(samples.filter(s=>s.stepLabel?.startsWith('confirmed.')).map(s=>[s.stepLabel,s.outcome]),[['confirmed.result','failed_assertion']]);
});

test('generated assertion lists survive frozen locks and reject side effects or undeclared locator variables',async t=>{
  const {options,lock}=await setup(t);
  const {inferVersion,validate}=await import('../dist/schemas/index.js');
  const step={id:'check',ai:{instruction:'Check the order status and receipt',mode:'compiled',action:'assert'}};
  const output=['status','receipt'].map(value=>({assertText:{locators:[{by:'id',value},{by:'css',value:'.'+value}],expected:'Renewed'}}));
  for(const unsafe of [{click:{css:'button'}},{type:{css:'input',value:'order'}},
    {assertText:{locators:[{by:'id',value:'${secret.missing}'}],expected:'Renewed'}}]){
    await assert.rejects(compileSteps([step],{...options,provider:async()=>[output[0],unsafe]}),/assertions|unsafe/);
  }
  const actual=await compileSteps([step],{...options,provider:async()=>output});
  assert.deepEqual(await compileSteps([step],{...options,frozen:true}),actual);
  const value=await lock();
  assert.equal(inferVersion('journey-lock',value),'1.1.0');
  assert.deepEqual(validate('journey-lock','1.1.0',value),[]);
  assert.deepEqual(value.scenarios.shop.steps[0].actions,output);
});

// feature: cliFlags/allow-generated
test('compile-on-run review explains fresh approval and never recommends replaying a stale lock',async t=>{
  const {runJourney}=await import('@maxoperf/miniperf');
  const {file,put,options:{signal}}=await setup(t);
  await put({id:'select',ai:{mode:'compile-on-run',instruction:'Choose cart'}});
  let calls=0;
  const compileProvider={compile:async()=>{calls++;return [{click:{css:'#cart'}}];}};
  await assert.rejects(runJourney(file,{signal,compileProvider}),error=>{
    assert.match(error.message,/compile-on-run.*--allow-generated/);
    assert.doesNotMatch(error.message,/Run with --frozen/);
    return true;
  });
  assert.equal(calls,1);
  await assert.rejects(runJourney(file,{signal,compileProvider,frozen:true}),/compile-on-run.*frozen/);
  assert.equal(calls,1);
});

test('one AI line enforces ordered generated kinds and repeated assertions before publishing a lock',async t=>{
  const {file,put,options,lock}=await setup(t);
  const action=['click','assertText','assertText'];
  const ai={instruction:'Reserve a copy and check both labels',mode:'compile-on-run',action};
  const step={id:'reserve',ai};
  await put(step);
  const output=[{click:{css:'#reserve'}},...['status','label'].map(value=>
    ({assertText:{locators:[{by:'id',value},{by:'css',value:'.'+value}],expected:'Reserved'}}))];
  const compile=actions=>compileJourney(file,{signal:options.signal,compileProvider:{compile:async()=>actions}});
  for(const actions of [output.slice(0,2),output.slice(1),[output[1],output[0],output[2]],[...output,output[0]]])
    await assert.rejects(compile(actions),/action sequence/);
  await assert.rejects(lock(),{code:'ENOENT'});
  let prompt;
  await compileJourney(file,{signal:options.signal,compileProvider:{compile:async text=>{prompt=text;return output;}}});
  assert.match(prompt,/click, assertText, assertText/);
  const first=await lock();
  assert.deepEqual(first.scenarios.shop.steps[0].actions,output);
  await assert.rejects(compile(output.slice(0,2)),/action sequence/);
  assert.deepEqual(await lock(),first);
  await put({...step,ai:{...ai,mode:'compiled',action:['click','assert-text','assertText']}});
  await compile(output);
  await compileJourney(file,{signal:options.signal,frozen:true});
  for(const action of [[],['call'],['assertText',null],Array(41).fill('click')]){
    await put({...step,ai:{...ai,action}});
    assert.throws(()=>planJourney(file),/action sequence/);
  }
  await put({...step,ai:{...ai,mode:'runtime'}});
  const [runtime]=planJourney(file,{explain:true});
  assert.deepEqual(runtime.resolution.map(row=>[row.id,row.mode]),[
    ['reserve-1','runtime'],['reserve-2','runtime'],['reserve-3','runtime']
  ]);
  for(const patch of [{mode:'runtime',compiled:output},{mode:'runtime',action:['go']},{mode:'compiled',compiled:output}]){
    await put({...step,ai:{...ai,...patch}});
    assert.throws(()=>planJourney(file),/action sequence/);
  }
});

test('reviewed generated form actions replay in Chrome without a provider',{
  timeout:45000,skip:!process.env.MINIPERF_TEST_CHROME
},async t=>{
  const {createServer}=await import('node:http');
  const {runJourney}=await import('@maxoperf/miniperf');
  const {file,lock,options:{signal}}=await setup(t);
  let visits=0;
  const server=createServer((req,res)=>{
    if(req.url==='/')visits++;
    res.writeHead(200,{'content-type':'text/html'}).end(
      '<input id="query" onkeydown="if(event.key===\'Enter\')document.querySelector(\'output\').textContent=this.value"><output></output>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const go='http://127.0.0.1:'+server.address().port+'/';
  const actions=[{go},{type:{css:'#query',value:'boots'}},{press:{css:'#query',key:'Enter'}},
    {wait:{css:'output',condition:'visible',timeout:'5s'}},{assertText:{css:'output',expected:'boots'}}];
  const write=ai=>writeFile(file,stringify({browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[{id:'form',ai}]}}}));
  const instruction='Open '+go+' type boots press Enter wait 5s and check output';
  await write({mode:'compile-on-run',instruction,action:['go','type','press','wait','assertText']});
  await compileJourney(file,{signal,compileProvider:{compile:async()=>actions}});
  const reviewed=(await lock()).scenarios.shop.steps[0].actions;
  assert.deepEqual(reviewed,actions);
  const pin={mode:'compiled',instruction,action:'act',compiled:reviewed};
  await write(pin);
  await compileJourney(file,{signal});
  assert.equal(visits,0);
  const samples=[];
  const result=await runJourney(file,{signal,trustTools:true,frozen:true,directory:file+'.out',sample:s=>samples.push(s)});
  assert.equal(result.failed,0);
  assert.equal(visits,1);
  assert.deepEqual(samples.filter(s=>s.stepLabel?.startsWith('form.')).map(s=>s.stepLabel),
    ['form.1','form.2','form.3','form.4','form.5']);
  for(const bad of [{go:'javascript:alert(1)'},{go:'https://user:pass@example.test/'},
    {press:{css:'#query',key:'Enter',call:'tool'}},{wait:{css:'output',condition:'visible',timeout:'-1s'}}]){
    await write({...pin,mode:'runtime',compiled:[...actions,bad]});
    assert.throws(()=>planJourney(file),/compiled/);
  }
  assert.equal(visits,1);
});

test('authored pins need no action or mode and preserve read destinations',async t=>{
  const {put,file,options}=await setup(t);
  const compiled=[
    {click:{css:'#renew'}},
    {type:{css:'#name',value:'Ada'}},
    {assertText:{css:'#status',expected:'Renewed'}},
    {assertText:{locators:[{by:'id',value:'name'},{by:'css',value:'.name'}],expected:'Ada'}}
  ];
  for(const [actions,save] of [
    [compiled], [compiled.slice(2)], [[compiled[1]]],
    [[{id:'reference',storeText:{css:'#reference'}}],'reference'],
    [{storeValue:{css:'#name'}},'name']
  ]){
    const step={id:'review',ai:{instruction:'Check renewal',compiled:actions},...(save?{save}:{})};
    await put(step);
    const [resolution]=planJourney(file,{explain:true})[0].resolution;
    assert.equal(resolution.mode,'auto');
    assert.equal(resolution.compiled,'active');
    assert.deepEqual((await compileJourney(file,options)).generated,[]);
    const [result]=await compileSteps([step],{...options,frozen:true});
    const children=result.steps??[result];
    assert.deepEqual(children.map(({id,...item})=>item),[actions].flat().map(({id,...item})=>({...item,intent:'Check renewal',...(save?{save}:{})})));
  }
});

test('omitting action cannot enable runtime AI or bypass pin checks',async t=>{
  const {put,file,options}=await setup(t);
  const click={click:{css:'#renew'}};
  const type={type:{css:'#name',value:'Ada'}};
  for(const [fields,error] of [
    [{mode:'runtime',compiled:[click]},/runtime action/],
    [{action:null,compiled:[click]},/does not match/],
    [{action:'assert',compiled:[click]},/does not match/],
    [{compiled:[type],input:'Bob'},/same input/],
    [{compiled:[click,type],input:'Ada'},/only a type/],
    [{compiled:[{storeValue:{css:'#name'}}]},/save destination/],
    [{compiled:[click,{storeText:{css:'#name'}}]},/read requires/],
  ]){
    const step={ai:{instruction:'Renew',...fields}};
    await put(step);
    assert.throws(()=>planJourney(file),error);
    await assert.rejects(compileSteps([step],options),error);
  }
});

test('ordered wait and press pins use fallback locators and press once after delayed visibility in Chrome',{
  timeout:45000,skip:!process.env.MINIPERF_TEST_CHROME
},async t=>{
  const {createServer}=await import('node:http');
  const {runJourney}=await import('@maxoperf/miniperf');
  const {file,options:{signal}}=await setup(t);
  const server=createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(`
    <input id="other"><input id="query"><button>Start</button>
    <div hidden id="ready">Ready</div><output></output>
    <script>
      const marker=document.querySelector('#ready');
      document.querySelector('button').onclick=()=>setTimeout(()=>marker.hidden=false,250);
      let presses=0;
      document.onkeydown=event=>{
        document.querySelector('output').textContent=[
          ++presses,event.target.id,event.key,marker.hidden?'early':'ready'
        ].join(':');
      };
    </script>`));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const missing={by:'id',value:'missing'};
  const wait={locators:[missing,{by:'css',value:'#ready'}],condition:'visible',timeout:'5s'};
  const press={locators:[{...missing},{by:'id',value:'query'},{by:'css',value:'#other'}],key:'Enter'};
  const compiled=[
    {go:'http://127.0.0.1:'+server.address().port+'/'},
    {click:{css:'button'}},
    {id:'ready',wait},
    {id:'submit',press},
    {id:'receipt',assertText:{css:'output',expected:'1:query:Enter:ready'}}
  ];
  const step={id:'form',ai:{instruction:'Wait for the form and submit once',action:'act',mode:'compiled',compiled}};
  const write=()=>writeFile(file,stringify({browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[step]}}}));
  await write();
  await compileJourney(file,{signal,live:true,trustTools:true});
  const samples=[];
  const run=directory=>runJourney(file,{signal,trustTools:true,frozen:true,directory:file+directory,sample:s=>{
    if(s.sampleKind==='step')samples.push([s.stepLabel,s.outcome]);
  }});
  assert.equal((await run('.ok')).completed,1);
  assert.deepEqual(samples,['form.1','form.2','form.ready','form.submit','form.receipt'].map(id=>[id,'passed']));

  const pageFile=file+'.map';
  await writeFile(pageFile,stringify({elements:{ready:{locators:wait.locators},submit:{locators:press.locators}}}));
  const named=structuredClone(step);
  named.ai.compiled[2].wait={target:'form.ready',condition:'visible',timeout:'5s'};
  named.ai.compiled[3].press={target:'form.submit',key:'Enter'};
  await writeFile(file,stringify({pages:{form:'shop.yaml.map'},browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[named]}}}));
  await compileJourney(file,{signal});
  samples.length=0;
  assert.equal((await run('.named')).completed,1);
  assert.deepEqual(samples,['form.1','form.2','form.ready','form.submit','form.receipt'].map(id=>[id,'passed']));

  // An absent fallback must time out on this child, before pressing any keys.
  wait.locators[1].value='#never';
  wait.timeout='150ms';
  await write();
  await compileJourney(file,{signal});
  samples.length=0;
  await assert.rejects(run('.timeout'),/Browser wait: timed out after 150ms/);
  assert.deepEqual(samples,[['form.1','passed'],['form.2','passed'],['form.ready','failed_error_code']]);
});

test('both active and inactive wait and press pins validate the entire locator list before compilation',async t=>{
  const {file,put,options}=await setup(t);
  const first={by:'id',value:'first'};
  for(const mode of ['compiled','runtime']){
    for(const [kind,fields] of [['wait',{condition:'visible',timeout:'5s'}],['press',{key:'Enter'}]]){
      const valid={locators:[first,{by:'css',value:'#alternate'}],...fields};
      const pin=spec=>({id:'group',ai:{mode,action:'act',instruction:'Use the form',compiled:[
        {click:{css:'button'}},{[kind]:spec}
      ]}});
      await put(pin(valid));
      assert.equal(planJourney(file,{explain:true})[0].resolution[0].compiled,mode==='compiled'?'active':'inactive');
      for(const spec of [
        {...valid,locators:[]},
        {...valid,locators:[first,{by:'id',value:''}]},
        {...valid,locators:[first,{by:'unsupported',value:'x'}]},
        {...valid,locators:[first,{by:'css',value:'#other',extra:true}]},
        {...valid,css:'#duplicate'},
        {...valid,target:{css:'#duplicate'}},
        {...valid,call:'tools.submit'},
        kind==='wait'?{...valid,timeout:'-1s'}:{...valid,key:''},
        kind==='wait'?{...valid,condition:'unknown'}:{...valid,key:42},
      ]){
        const step=pin(spec);
        await put(step);
        assert.throws(()=>planJourney(file),/compiled|locator/);
        await assert.rejects(compileSteps([step],options),/compiled|locator/);
      }
    }
  }
});

test('named wait and press targets preserve page fallbacks and reject selector overrides',async t=>{
  const {file}=await setup(t);
  const locators=[{by:'id',value:'old'},{by:'css',value:'#reserve'}];
  await writeFile(file+'.map',stringify({elements:{reserve:{locators}}}));
  const target='form.reserve';
  const write=async (mode,compiled)=>writeFile(file,stringify({
    pages:{form:'shop.yaml.map'},scenarios:{shop:{steps:[
      {ai:{instruction:'Reserve',mode,action:'act',compiled}}
    ]}}
  }));
  const pins=[{wait:{target,condition:'clickable',timeout:'5s'}},{press:{target,key:'Enter'}}];
  for(const mode of ['compiled','runtime']){
    await write(mode,pins);
    const plan=planJourney(file,{explain:true})[0];
    assert.deepEqual(plan.pageUses.map(use=>use.target),[target,target]);
    assert.equal(plan.resolution[0].compiled,mode==='compiled'?'active':'inactive');
    for(const bad of [{wait:{target,css:'other'}},{press:{target,key:'Enter',locators}},
        {wait:{target,key:'Space'}},{press:{target,timeout:'1s',key:'Enter'}}]){
      await write(mode,[bad]);
      assert.throws(()=>planJourney(file),/compiled page target/);
    }
  }
});
