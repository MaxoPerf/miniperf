// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {Ajv2020} from 'ajv/dist/2020.js';
import {compileJourney,planJourney} from '@maxoperf/miniperf';
import {catalog,checkCompatibility,inferVersion,minimumVersion,validate} from '../dist/schemas/index.js';
import {reader} from './helpers-reader.mjs';

const project=(steps,extra={})=>({...extra,scenarios:{shop:{steps}}});
const question='Is the order confirmed?';
const directives=['Compare the JSON field $.status to the string confirmed.'];
const cases={pending:[],confirmed:[]};
const bounds={timeout:'2s','max-attempts':2};
const modes=['runtime','auto','compiled','compile-on-run'];
const id='journey-project';
const errors=value=>validate(id,'1.33.0',value);
function requiresNewReader(value){
  assert.equal(minimumVersion(id,value),'1.33.0');
  assert.equal(inferVersion(id,value),'1.33.0');
  assert.ok(validate(id,'1.32.0',value).length);
  assert.deepEqual(errors(value),[]);
}

test('modes and shorthand select the project reader in nested step slots',async()=>{
  const schema=JSON.parse(await readFile('schemas/journey-v1.schema.json','utf8'));
  const check=new Ajv2020({strict:false,formats:{uri:URL.canParse}}).compile(schema);
  for(const mode of modes){
    const owner={ai:question,mode,directives,instructions:['rules.txt']};
    const steps=['Click the sign in button',{assert:question},
      {if:owner,then:[]},{switch:owner,cases},{decide:{...owner,choices:Object.keys(cases)},save:'state'},
      {waitFor:{...owner,...bounds}},{while:owner,...bounds,do:[]},{repeat:2,until:owner,timeout:500,steps:[]},
      {if:question,then:[]},{switch:question,cases},{decide:question,choices:Object.keys(cases),save:'state'},
      {'wait-for':question,...bounds},{while:question,...bounds,steps:[]},{repeat:2,until:question,timeout:500,do:[]}];
    for(const step of steps){
      const value=project([{repeat:1,steps:[step]}]);
      requiresNewReader(value);
      assert.equal(check(value),true,JSON.stringify(step));
    }
    requiresNewReader(project([{switch:{ai:'Status?'},cases:{ready:[{if:{ai:question},then:[],mode,directives}],pending:[]}}]));
    requiresNewReader(project([{if:{ai:question},then:[]}],{workspace:{ai:{mode}}}));
  }
  requiresNewReader(project([{if:{ai:question},then:[]}],{directives}));
  for(const row of [{if:{ai:question},then:[]},{if:'ready == true',then:[]},{waitFor:{css:'#ready'}},
    {request:{url:'https://shop.example/',json:{steps:['Click an item'],mode:'invalid'}}},'Use Checkout']){
    const legacy=project([row]);
    assert.deepEqual(errors(legacy),[]);
    assert.notEqual(minimumVersion(id,legacy),'1.33.0');
  }
});

test('scoped actions distinguish ordered runtime effects, generated clicks and exact HTTP requests',()=>{
  const instruction='GET https://shop.example/order and expect 200';
  const action=['click','type',{press:{key:'Enter'}},{go:{url:'https://shop.example'}},{wait:{timeout:'2s'}},'assert-text'];
  for(const ai of [{action,input:'Ada'},{action:['click']},{action:'request'}]){
    requiresNewReader(project([{ai:{...ai,instruction,mode:'runtime'}}]));
    requiresNewReader(project([{ai:{...ai,instruction}}],{ai:{mode:'runtime'}}));
  }
  for(const mode of modes){
    requiresNewReader(project([{ai:{mode,action:'request',instruction}}]));
    if(mode==='runtime')continue;
    requiresNewReader(project([{ai:{mode,action:'read',instruction:'Read the order number'},save:'order'}]));
    requiresNewReader(project([{request:{url:'https://shop.example/order'}},
      {ai:{mode,action:'assert',instruction:'Expect status 200'}}],
      {execution:[{scenario:'shop',executor:'http'}]}));
  }
  requiresNewReader(project([{ai:{instruction:'Click the order',action:'click',mode:'compiled'}}]));
  for(const ai of [{action},{action:['type','type'],input:'x'},{action:['go']},{action:['request']},
    {action:[{wait:{timeout:'21s'}}]},{action:'request',instruction:'Do anything'},{action:'request',tools:['demo.run']},{runtimeOperation:'click'},
    {runtimeArguments:{key:'Enter'}},{'runtime-operation':'click'},{action:'click'}]){
    assert.ok(errors(project([{ai:{mode:'runtime',instruction,...ai}}])).length,JSON.stringify(ai));
  }
  assert.ok(errors(project([{ai:{mode:'compiled',instruction,action}}])).length);
});

test('invalid owners, aliases, dynamic controls and unsafe scalars are rejected',()=>{
  for(const step of [{if:{ai:question,mode:'invalid'},then:[]},{decide:question,mode:'invalid',save:'state'},
    {if:{ai:question,modeSource:'flow'},then:[]},{if:{ai:question,directives:[42]},then:[]},
    {if:question,then:[],request:{url:'https://x.example'}},{decide:'Is ${order} confirmed?',save:'state'},
    {waitFor:question,timeout:'1s'},{waitFor:question,...bounds,maxAttempts:1},
    {waitFor:question,'wait-for':question,...bounds},'Verify run()','Click #bad','not an action']){
    assert.ok(errors(project([step])).length,JSON.stringify(step));
  }
});

test('the compiled shop rule decodes from the lock with no provider and rejects malformed alternatives',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.schema-modes-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  const request={request:{url:'https://shop.example/order'}};
  const source=project([request,{if:{ai:question,mode:'compiled',directives},then:[],else:[]}],
    {execution:[{executor:'http',scenario:'shop'}]});
  await writeFile(file,stringify(source));
  await compileJourney(file,{signal:t.signal,provider:reader});
  const lock=parse(await readFile(join(dir,'shop.lock.yaml'),'utf8'));
  const control=lock.scenarios.shop.controls[0];
  const rule=control.predicate;
  assert.deepEqual(rule.cases,[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]);
  assert.equal(minimumVersion('journey-lock',lock),'1.4.0');
  assert.deepEqual(validate('journey-lock','1.4.0',lock),[]);
  assert.ok(validate('journey-lock','1.3.0',lock).length);
  for(const predicate of [true,{...rule,domain:'browser'},{...rule,version:2},
    {...rule,cases:[{...rule.cases[0],value:false}]},
    {...rule,cases:[{test:{...rule.cases[0].test,path:'$.password'},value:true}]}]){
    control.predicate=predicate;
    assert.ok(validate('journey-lock','1.4.0',lock).length,JSON.stringify(predicate));
  }
  const plan={schemaVersion:'1.2.0',scenarios:planJourney(file,{explain:true,showGuidance:true})};
  const shown=plan.scenarios[0].runtimeAI.controls[0];
  assert.deepEqual(shown.predicate,rule);
  assert.equal(shown.resolution,'locked');
  assert.deepEqual(validate('journey-plan','1.2.0',plan),[]);
  assert.ok(validate('journey-plan','1.1.0',plan).length);
  const downgraded={...plan,schemaVersion:'1.1.0'};
  assert.equal(inferVersion('journey-plan',downgraded),'1.2.0');
  assert.ok(validate('journey-plan','1.1.0',downgraded).length);
  for(const patch of [{executionMode:'runtime'},{resolution:'runtime'},{evidence:'page'},{modeSource:'invalid'},
    {predicate:{...rule,cases:[{...rule.cases[0],value:false}]}}]){
    const changed=structuredClone(plan);
    Object.assign(changed.scenarios[0].runtimeAI.controls[0],patch);
    assert.ok(validate('journey-plan','1.2.0',changed).length,JSON.stringify(patch));
  }
  plan.scenarios[0].controls[0].executionMode='invalid';
  assert.ok(validate('journey-plan','1.2.0',plan).length);
});

test('compatibility still detects narrowing a published control',()=>{
  const schema=v=>catalog.find(e=>e.id===id&&e.version===v).schema;
  const before=schema('1.32.0'),after=structuredClone(schema('1.33.0'));
  assert.deepEqual(checkCompatibility(before,after,'1.32.0','1.33.0','Add modes'),[]);
  let row=after.$defs.step;
  while(row.else)row=row.else;
  row.anyOf[1].properties.assert={type:'boolean'};
  assert.ok(checkCompatibility(before,after,'1.32.0','1.33.0','Add modes').length);
});

test('active and inactive lock entries use the same domain and output checks',()=>{
  const entry={id:'review',path:'steps[1]',sourceHash:'x',outputHash:'y',provider:'native'};
  const yes={test:{kind:'status',equals:200},value:true};
  const http={version:1,domain:'http',cases:[yes]};
  const browser={version:1,domain:'browser',cases:[
    {test:{kind:'element',role:'button',name:'Pay'},value:'pending'},
    {test:{kind:'text',contains:'Paid'},value:'confirmed'}]};
  const lock=scope=>({version:1,compiler:'1.0.0',scenarios:{shop:{sourceHash:'x',steps:[],...scope}}});
  function check(scope,valid=true){
    const value=lock(scope);
    assert.ok(validate('journey-lock','1.3.0',value).length);
    assert.equal(validate('journey-lock','1.4.0',value).length===0,valid,JSON.stringify(scope));
    if(valid)assert.equal(minimumVersion('journey-lock',value),'1.4.0');
  }
  const live={...entry,mode:'runtime'};
  check({controls:[live]});
  check({controls:[{...live,predicate:http}]},false);
  check({inactiveControls:[live]},false);
  for(const key of ['controls','inactiveControls']){
    for(const predicate of [http,browser])check({[key]:[{...entry,mode:'compiled',predicate}]});
    check({[key]:[{...entry,mode:'compiled',predicate:{...browser,cases:Array(2).fill(browser.cases[0])}}]},false);
  }
  for(const key of ['steps','inactive']){
    for(const action of [{storeText:{css:'output'}},{storeValue:{css:'input'}},{httpAssert:http}])
      check({[key]:[{id:'read',sourceHash:'x',outputHash:'y',provider:'native',actions:[action]}]});
    for(const rule of [browser,{...http,cases:[{...yes,value:false}]}])
      check({[key]:[{id:'read',sourceHash:'x',outputHash:'y',provider:'native',actions:[{httpAssert:rule}]}]},false);
  }
});

test('current readers decode the packaged AI, journey and shared flow examples',async t=>{
  const errors=value=>validate(id,'1.35.0',value);
  let projects=0,flows=0;
  for(const root of ['examples/ai','examples/api/journey']){
    for(const name of await readdir(root,{recursive:true})){
      if(!name.endsWith('.yaml')||name.endsWith('.lock.yaml'))continue;
      const source=parse(await readFile(join(root,name),'utf8'));
      if(source.scenarios){
        assert.deepEqual(errors(source),[],name);
        projects++;
      }else if(source.steps){
        assert.deepEqual(errors(project(source.steps)),[],name);
        flows++;
      }
    }
  }
  assert.ok(projects>=20&&flows>=6);
  t.diagnostic('Decoded '+projects+' projects and '+flows+' shared flow step lists.');
});
