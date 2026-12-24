// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProvider} from '../dist/journey/provider.js';

const decision={observationId:'obs1',schemaVersion:2,kind:'assertion',outcome:'pass'};
const evidence={observationId:'obs1',pngBase64:'iVBORw0KGgo='};
const agent=String.raw`#!/usr/bin/env node
const {appendFileSync}=require('node:fs');
const {createInterface}=require('node:readline');
const send=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}));
const sessionId='local';
const config=currentValue=>[{id:'id-model',category:'model',type:'select',currentValue,
  options:[{group:'Vision',options:[{value:'vision'}]}]}];
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  const mode=process.env.CURSOR_API_KEY;
  const update=(sessionUpdate,session=sessionId)=>send({method:'session/update',params:{sessionId:session,update:{
    sessionUpdate,content:{type:'text',text:JSON.stringify(${JSON.stringify(decision)})}}}});
  appendFileSync(process.env.HOME+'/record',method+'\n');
  if(method==='initialize'){
    if(mode==='missing-id')return send({id:'stale',result:{}});
    return send({id,result:{protocolVersion:mode==='version'?2:1,agentCapabilities:{promptCapabilities:{image:true}}}});
  }
  if(method==='session/new'){
    if(mode==='login')return send({id,error:{code:-32000,message:'private'}});
    if(mode==='legacy')return send({id,result:{sessionId,models:{availableModels:[{modelId:'vision'}],currentModelId:'other'}}});
    return send({id,result:{sessionId,configOptions:config('other')}});
  }
  if(method==='session/set_model' && params.modelId==='vision')return send({id,result:{}});
  if(method==='session/set_config_option' && params.configId==='id-model' && params.value==='vision')
    return send({id,result:{configOptions:config(mode==='stale-model'?'other':'vision')}});
  if(method!=='session/prompt')process.exit(2);
  if(mode==='forbidden')return send({id,error:{code:403,message:'private'}});
  if(mode==='bad-error')return send({id,error:{code:'429',message:'private'}});
  if(mode==='ambiguous')return send({id,error:{code:401,message:'private'},result:{stopReason:'end_turn'}});
  if(mode==='hang')return;
  if(mode==='disconnect')process.exit(0);
  if(mode==='busy'){
    appendFileSync(process.env.HOME+'/active',process.pid+'\n');
    return;
  }
  const chunk=(sessionUpdate,text)=>send({method:'session/update',params:{sessionId,update:{sessionUpdate,content:{type:'text',text}}}});
  if(mode==='long-line')return console.log('x'.repeat(1100000));
  if(mode==='oversize'){for(let i=0;i<3;i++)chunk('agent_message_chunk',' '.repeat(50000));return send({id,result:{stopReason:'end_turn'}});}
  if(mode==='endless'){for(let i=0;i<10;i++)chunk('agent_thought_chunk','x'.repeat(900000));return;}
  if(mode==='thoughts')for(let i=0;i<1000;i++)chunk('agent_thought_chunk','thinking '.repeat(30));
  if(mode==='permission')send({id:'agent',method:'session/request_permission',params:{sessionId}});
  if(mode==='tool')update('tool_call');
  update('agent_message_chunk',mode==='foreign'?'another':sessionId);
  send({id,result:{stopReason:mode==='partial'?'max_tokens':'end_turn'}});
});`;

test('ACP verifies the selected model and refuses unsafe or incomplete replies', {skip:process.platform==='win32'}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'acp-'));
  const {PATH,HOME}=process.env;
  t.after(async()=>{
    process.env.PATH=PATH;
    if(HOME===undefined)delete process.env.HOME;else process.env.HOME=HOME;
    await rm(root,{recursive:true,force:true});
  });
  await writeFile(join(root,'cursor-agent'),agent,{mode:0o700});
  process.env.PATH=root+':'+PATH;
  process.env.HOME=root;
  for(const [mode,expected] of Object.entries({
    grouped:null,legacy:null,thoughts:null,unknown:'unsupported_operation','stale-model':'invalid_response',
    version:'incompatible_version','missing-id':'invalid_response',login:'unauthorized',
    forbidden:'unauthorized','bad-error':'invalid_response',ambiguous:'invalid_response',
    permission:'refused',tool:'refused',foreign:'invalid_response',partial:'invalid_response',
    oversize:'limit_exceeded','long-line':'limit_exceeded',endless:'limit_exceeded',disconnect:'unavailable',hang:'timeout'
  })){
    await t.test(mode,async()=>{
      await writeFile(join(root,'record'),'');
      const client=createProvider({provider:'cursor',model:mode==='unknown'?'absent':'vision',
        apiKey:mode,signal:new AbortController().signal,timeoutMs:mode==='hang'?900:6000});
      const result=client.decide('Check status',evidence);
      if(expected)await assert.rejects(result,{code:expected});
      else assert.deepEqual(await result,decision);
      const log=await readFile(join(root,'record'),'utf8');
      if(['unknown','stale-model','version','missing-id','login'].includes(mode))assert.doesNotMatch(log,/session\/prompt/);
      if(!expected)assert.match(log,mode==='legacy'?/session\/set_model/:/session\/set_config_option/);
      assert.deepEqual(await readdir(join(root,'.cache/miniperf/agents')),[]);
    });
  }

  await t.test('four pending sessions consume capacity and cancellation releases every child',async()=>{
    const active=join(root,'active');
    await writeFile(active,'');
    const control=new AbortController();
    const provider=createProvider({provider:'cursor',apiKey:'busy',signal:control.signal,timeoutMs:15000});
    const waiting=Promise.allSettled(Array.from({length:4},()=>provider.decide('Check status',evidence)));
    let pids=[];
    try {
      for(let attempt=0;attempt<200;attempt++){
        pids=(await readFile(active,'utf8')).trim().split('\n').filter(Boolean).map(Number);
        if(pids.length===4)break;
        await delay(25);
      }
      assert.equal(pids.length,4);
      await assert.rejects(provider.decide('Too many',evidence),{code:'rate_limited'});
    } finally {control.abort();}
    for(const result of await waiting){
      assert.equal(result.status,'rejected');
      assert.equal(result.reason.code,'cancelled');
    }
    for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    assert.deepEqual(await readdir(join(root,'.cache/miniperf/agents')),[]);
    const next=createProvider({provider:'cursor',apiKey:'grouped',signal:AbortSignal.timeout(6000)});
    assert.deepEqual(await next.decide('Check status',evidence),decision);
  });
});
