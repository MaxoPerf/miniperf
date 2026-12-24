// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {inflateSync} from 'node:zlib';
import {probeJourneyProvider} from '@maxoperf/miniperf';

async function fixture(t,respond){
  const requests=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const part of req)chunks.push(part);
    const body=JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const result=await respond(body.messages[1].content,req,res);
    if(!res.writableEnded)res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const options={provider:'local',model:'test',endpoint:'http://127.0.0.1:'+server.address().port,signal:AbortSignal.timeout(15000)};
  const run=(...flags)=>promisify(execFile)(process.execPath,['dist/cli.js','ai','probe','--provider','local','--model','test','--endpoint',options.endpoint,'--json',...flags],{env:{...process.env,PROBE_CREDENTIAL:'private-credential'}});
  return {options,requests,run};
}

// feature: cliFlags/api-key-env cliFlags/send
test('probe previews send nothing, explicit parallel probes bind both fresh responses',async t=>{
  let active=0,peak=0;
  const {options,requests,run}=await fixture(t,async(data,req)=>{
    assert.equal(req.headers.authorization,'Bearer private-credential');
    peak=Math.max(peak,++active);
    await new Promise(r=>setTimeout(r,150));
    active--;
    return {steps:[{click:{css:JSON.parse(data).instruction.split(' ').at(-1)}}]};
  });
  assert.equal((await probeJourneyProvider(options,'tools')).status,'preview');
  const preview=await run('--check','parallel');
  assert.equal(JSON.parse(preview.stdout).maxTurns,2);
  assert.equal(requests.length,0);
  const result=await run('--check','parallel','--api-key-env','PROBE_CREDENTIAL','--send');
  assert.equal(JSON.parse(result.stdout).status,'passed');
  assert.equal(requests.length,2);
  assert.equal(peak,2);
  assert.doesNotMatch(JSON.stringify(requests)+result.stdout,/private-credential/);
});

test('probe requires opposite visual outcomes bound to the synthetic PNG and observation ID',async t=>{
  const colors=[];
  const {options}=await fixture(t,([meta,image])=>{
    const bytes=Buffer.from(image.image_url.url.split(',')[1],'base64');
    const start=bytes.indexOf('IDAT');
    const pixels=inflateSync(bytes.subarray(start+4,start+4+bytes.readUInt32BE(start-4)));
    const red=pixels[1]===255;
    assert.equal(pixels[3],red?0:255);
    colors.push(red);
    return {decision:{schemaVersion:2,observationId:JSON.parse(meta.text).evidence.observationId,kind:'assertion',outcome:red?'pass':'fail'}};
  });
  assert.equal((await probeJourneyProvider(options,'vision',true)).status,'passed');
  assert.equal(new Set(colors).size,2);
  assert.equal(colors.length,2);
  assert.equal((await probeJourneyProvider({...options,provider:'agy',endpoint:undefined},'vision')).status,'preview');
});

async function acpProbe(t,image,errorCode){
  const root=await mkdtemp(resolve('.probe-acp-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  // Isolate executable lookup and credentials even when a real agent is installed.
  await symlink(process.execPath,join(root,'node'));
  const trace=join(root,'trace.jsonl');
  await writeFile(trace,'');
  await writeFile(join(root,'agy'),String.raw`#!/usr/bin/env node
    const {appendFileSync}=process.getBuiltinModule('node:fs');
    const {createInterface}=process.getBuiltinModule('node:readline');
    const {inflateSync}=process.getBuiltinModule('node:zlib');
    const record=value=>appendFileSync(${JSON.stringify(trace)},JSON.stringify(value)+'\n');
    const send=value=>console.log(JSON.stringify({jsonrpc:'2.0',...value}));
    record({method:'spawn',args:process.argv.slice(2)});
    createInterface({input:process.stdin}).on('line',line=>{
      const request=JSON.parse(line);
      record(request);
      const {id,method,params}=request;
      if(method==='initialize'){
        send({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:${image}}}}});
      }else if(method==='session/new'){
        send({id,result:{sessionId:'tile-session'}});
      }else if(method==='session/prompt'){
        const failure=${JSON.stringify(errorCode)};
        if(failure)return send({id,error:{code:failure,message:'private-detail',data:'private-context'}});
        const [text,png]=params.prompt;
        const {observationId}=JSON.parse(text.text.trim().split('\n').at(-1)).evidence;
        const bytes=Buffer.from(png.data,'base64');
        const start=bytes.indexOf('IDAT');
        const pixels=inflateSync(bytes.subarray(start+4,start+4+bytes.readUInt32BE(start-4)));
        const outcome=pixels[1]===255?'pass':'fail';
        const answer=JSON.stringify({schemaVersion:2,observationId,kind:'assertion',outcome});
        send({method:'session/update',params:{sessionId:'tile-session',
          update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:answer}}}});
        send({id,result:{stopReason:'end_turn'}});
      }else if(id!==undefined)send({id,error:{code:-32601,message:'Unexpected method'}});
    });
  `,{mode:0o700});
  const run=(...flags)=>promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'ai','probe','--provider','agy','--check','vision','--json',...flags
  ],{cwd:root,env:{HOME:root,PATH:root},timeout:15000});
  const calls=async()=> (await readFile(trace,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  return {run,calls};
}

test('ACP vision preview stays offline and explicit probe sends both synthetic tiles',{skip:process.platform==='win32'},async t=>{
  const {run,calls}=await acpProbe(t,true);
  assert.equal(JSON.parse((await run()).stdout).status,'preview');
  assert.deepEqual(await calls(),[]);
  const {stdout}=await run('--send');
  assert.equal(JSON.parse(stdout).status,'passed');
  const messages=await calls();
  const prompts=messages.filter(m=>m.method==='session/prompt');
  assert.equal(prompts.length,2);
  assert.equal(new Set(prompts.map(m=>m.params.prompt[1].data)).size,2);
  for(const {params} of prompts){
    assert.equal(params.sessionId,'tile-session');
    assert.deepEqual(params.prompt.map(block=>block.type),['text','image']);
    assert.equal(params.prompt[1].mimeType,'image/png');
    assert.match(params.prompt[1].data,/^iVBORw0KGgo/);
    assert.doesNotMatch(params.prompt[0].text,/iVBORw0KGgo/);
  }
  assert.doesNotMatch(stdout,/iVBORw0KGgo|observationId/);
});

test('ACP vision rejects missing image capability before sharing a prompt',{skip:process.platform==='win32'},async t=>{
  const {run,calls}=await acpProbe(t,false);
  await assert.rejects(run('--send'),error=>{
    assert.equal(error.code,1);
    assert.equal(JSON.parse(error.stdout).status,'unsupported_operation');
    return true;
  });
  const messages=await calls();
  assert.deepEqual(messages.map(m=>m.method),['spawn','initialize']);
  assert.equal(messages[1].params.protocolVersion,1);
  assert.doesNotMatch(JSON.stringify(messages),/iVBORw0KGgo|observationId|Assert that the image is red/);
});

test('ACP vision probes report the provider status once without exposing diagnostics',{skip:process.platform==='win32'},async t=>{
  for(const [code,status] of [[429,'rate_limited'],[401,'unauthorized']]){
    const {run,calls}=await acpProbe(t,true,code);
    await assert.rejects(run('--send'),error=>{
      assert.equal(error.code,1);
      assert.equal(JSON.parse(error.stdout).status,status);
      assert.doesNotMatch(error.stdout+error.stderr,/private-detail|private-context/);
      return true;
    });
    assert.equal((await calls()).filter(message=>message.method==='session/prompt').length,1);
  }
});

test('synthetic tool check needs both the tool call and its exact returned value',async t=>{
  const {options,requests}=await fixture(t,data=>{
    const {tools,toolResults}=JSON.parse(data);
    assert.deepEqual(tools,['probe.button']);
    if(!toolResults.length)return {tool:{name:'probe.button',args:{}}};
    return {steps:[{click:{css:toolResults[0].result.css}}]};
  });
  assert.equal((await probeJourneyProvider(options,'tools',true)).status,'passed');
  assert.equal(requests.length,2);
});

test('failure codes are bounded, private and never trigger retries or fallback',async t=>{
  const {options,requests,run}=await fixture(t,(_data,_req,res)=>{
    if(requests.length===1)return {steps:[{click:{css:'#guessed'}}]};
    res.writeHead(401).end('private-response');
  });
  assert.equal((await probeJourneyProvider(options,'compile',true)).status,'invalid_response');
  await assert.rejects(run('--check','compile','--send'),e=>{
    assert.equal(JSON.parse(e.stdout).status,'unauthorized');
    assert.doesNotMatch(e.stdout+e.stderr,/private-response/);
    return true;
  });
  assert.equal((await probeJourneyProvider({...options,signal:AbortSignal.abort()},'parallel',true)).status,'cancelled');
  assert.equal(requests.length,2);
});

test('a valid-looking answer without host tool use never qualifies the model',async t=>{
  const {options,requests}=await fixture(t,()=>({steps:[{click:{role:'button',name:'probe.button'}}]}));
  assert.equal((await probeJourneyProvider(options,'tools','false')).status,'preview');
  const result=await probeJourneyProvider(options,'tools',true);
  assert.equal(result.status,'invalid_response');
  assert.equal(result.toolCalled,false);
  assert.equal(requests.length,1);
});

test('runtime tool probe requires a fresh host call for both visual decisions',async t=>{
  const {options,requests,run}=await fixture(t,content=>{
    const {evidence,toolResults}=JSON.parse(content[0].text);
    if(!toolResults.length)return {tool:{name:'probe.expected',args:{}}};
    return {decision:{schemaVersion:2,kind:'assertion',observationId:evidence.observationId,
      outcome:toolResults[0].result.color==='red'?'pass':'fail'}};
  });
  const preview=await probeJourneyProvider(options,'runtime-tools');
  assert.equal(preview.status,'preview');
  assert.equal(preview.maxTurns,4);
  assert.equal(requests.length,0);
  assert.equal(JSON.parse((await run('--check','runtime-tools','--send')).stdout).status,'passed');
  assert.equal(requests.length,4);
  const values=requests.map(r=>JSON.parse(r.messages[1].content[0].text));
  assert.deepEqual(values.map(v=>v.toolResults.length),[0,1,0,1]);
  assert.deepEqual(values.flatMap(v=>v.toolResults.map(t=>t.result.color)).sort(),['blue','red']);
  assert.notEqual(values[0].evidence.observationId,values[2].evidence.observationId);
});

test('a visual pass without the required reference lookup fails the runtime tool probe',async t=>{
  const {options,requests}=await fixture(t,content=>({decision:{schemaVersion:2,kind:'assertion',
    observationId:JSON.parse(content[0].text).evidence.observationId,outcome:'pass'}}));
  const result=await probeJourneyProvider(options,'runtime-tools',true);
  assert.equal(result.status,'invalid_response');
  assert.equal(result.toolCalled,false);
  assert.equal(requests.length,1);
});

test('asking the runtime tool but ignoring its answer cannot qualify a provider',async t=>{
  const {options,requests}=await fixture(t,content=>{
    const {evidence,toolResults}=JSON.parse(content[0].text);
    if(!toolResults.length)return {tool:{name:'probe.expected',args:{}}};
    return {decision:{schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'}};
  });
  const result=await probeJourneyProvider(options,'runtime-tools',true);
  assert.equal(result.status,'invalid_response');
  assert.equal(result.toolCalled,true);
  assert.ok([2,4].includes(requests.length));
});

test('authentication probe sends a negative control and cancellation probe observes the disconnect',async t=>{
  let closed=0,hang=false,enforce=true;
  const {options}=await fixture(t,(data,req,res)=>{
    if(hang){res.on('close',()=>closed++);return new Promise(()=>{});}
    if(enforce&&req.headers.authorization!=='Bearer good-key'){res.writeHead(401);res.end();return;}
    return {steps:[{click:{css:JSON.parse(data).instruction.split(' ').at(-1)}}]};
  });
  const keyed={...options,apiKey:'good-key'};
  const passed=await probeJourneyProvider(keyed,'auth',true,0.01);
  assert.equal(passed.status,'passed');
  assert.equal(passed.credentialRequired,true);
  assert.deepEqual(passed.estimate,{maxRequests:2,concurrentRequests:1,maxReplyBytes:131072,timeoutMs:60000,maxCostUsd:0.02});
  assert.equal((await probeJourneyProvider({...options,apiKey:'expired'},'auth',true)).status,'unauthorized');
  enforce=false;
  assert.equal((await probeJourneyProvider(keyed,'auth',true)).credentialRequired,false);
  assert.equal((await probeJourneyProvider(keyed,'cancel')).estimate.maxCostUsd,null);
  assert.equal((await probeJourneyProvider(keyed,'cancel',true)).status,'not_observed');
  hang=true;
  assert.equal((await probeJourneyProvider(keyed,'cancel',true)).status,'passed');
  await new Promise(r=>setTimeout(r,100));
  assert.equal(closed,1);
});
