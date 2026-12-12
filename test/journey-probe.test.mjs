import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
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
  assert.equal((await probeJourneyProvider({...options,provider:'agy',endpoint:undefined},'vision',true)).status,'unsupported_operation');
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
