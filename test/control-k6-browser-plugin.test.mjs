// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {k6BrowserRuntimePlugin} from '../dist/executors/load/k6-browser-runtime-plugin.js';

// k6 is not needed to check the host protocol: the generated module only touches
// k6 through its imports. Run it under Node with those imports stubbed, so the
// frame parser, protocol gate, terminal handling and deadlines are the real code.
const origin='https://shop.example';
const ack={schemaVersion:3,kind:'acknowledgement'};
const decide={kind:'decide',node:{id:'ready',path:'steps[0]',destination:'ready'}};

async function execute(program,{protocol='3',reply=()=>undefined}={}){
  const source=k6BrowserRuntimePlugin(program,origin,'snapshot');
  const code=source.replace(/^import .*$/gm,'').replace('export const options','const options')
    .replace('export default async function()','async function main()')+'\nreturn main;';
  const frames=[],gotos=[],aborts=[],added=[];
  const png=new Uint8Array(32);
  png[19]=1;png[23]=1;
  const page={
    evaluate:async(_work,arg)=>arg?.source?{metadata:{viewport:{width:1,height:1},elements:[],masks:[]},destinations:[],ids:[]}:undefined,
    screenshot:async()=>png,
    goto:async(url,options={})=>{gotos.push({url,...options});},
    mainFrame:()=>({url:()=>origin+'/'}),
    context:()=>({pages:()=>[page],close:async()=>{}}),
  };
  const http={post(_url,body,params){
    const request=JSON.parse(body);
    frames.push({...request,timeout:Number.parseInt(params.timeout)});
    const custom=reply(request);
    if(custom!==undefined)return typeof custom==='string'||custom.status===undefined?{status:200,body:custom}:custom;
    if(request.kind==='observation')return {status:200,body:JSON.stringify({schemaVersion:3,kind:'decision',observationId:request.observationId,value:true})};
    return {status:200,body:JSON.stringify(ack)};
  }};
  class Counter{add(value){added.push(value);}}
  const env={MINIPERF_RUNTIME_PROTOCOL:protocol,MINIPERF_RUNTIME_PORT:'4321',MINIPERF_RUNTIME_TOKEN:'token'};
  const build=new Function('browser','http','encoding','crypto','sleep','execution','Counter','open','__ENV',code);
  const main=build({newPage:async()=>page},http,{b64encode:bytes=>Buffer.from(bytes).toString('base64')},
    {randomBytes:size=>randomBytes(size)},()=>{},{test:{abort:reason=>aborts.push(reason)}},Counter,()=>'[]',env);
  await main();
  return {frames,gotos,aborts,added};
}

test('the generated k6 browser module refuses any protocol but v3 before contacting the host',async()=>{
  for(const protocol of ['2','',null])
    await assert.rejects(execute([decide],{protocol}),/Invalid runtime protocol/);
  const {frames,aborts,added}=await execute([decide]);
  assert.deepEqual(frames.map(frame=>frame.kind),['handshake','visit-start','observation','acknowledgement','terminal']);
  assert.equal(frames.at(-1).outcome,'passed');
  assert.deepEqual(aborts,[]);
  assert.deepEqual(added,[0,1]);
});

const id=request=>JSON.stringify(request.observationId);
const malformed=[
  ['a duplicate value',request=>'{"schemaVersion":3,"kind":"decision","observationId":'+id(request)+',"value":false,"value":true}'],
  ['a duplicate key spelled with an escape',request=>'{"schemaVersion":3,"kind":"decision","observationId":'+id(request)+',"value":false,"\\u0076alue":true}'],
  ['a duplicate nested in an extra object',request=>'{"schemaVersion":3,"kind":"decision","observationId":'+id(request)+',"value":true,"extra":{"a":1,"a":2}}'],
  ['an extra field',request=>JSON.stringify({schemaVersion:3,kind:'decision',observationId:request.observationId,value:true,extra:1})],
  ['a string for a boolean',request=>JSON.stringify({schemaVersion:3,kind:'decision',observationId:request.observationId,value:'true'})],
  ['another observation',()=>JSON.stringify({schemaVersion:3,kind:'decision',observationId:'other',value:true})],
  ['a missing value',request=>JSON.stringify({schemaVersion:3,kind:'decision',observationId:request.observationId,extra:true})],
];
for(const [name,body] of malformed)
  test('a decision with '+name+' is refused before acknowledgement and closes the visit once',async()=>{
    const {frames,aborts,added}=await execute([decide],{reply:request=>request.kind==='observation'?body(request):undefined});
    const kinds=frames.map(frame=>frame.kind);
    assert.ok(!kinds.includes('acknowledgement'),kinds.join());
    assert.equal(kinds.filter(kind=>kind==='terminal').length,1);
    assert.equal(frames.at(-1).outcome,'operational_failure');
    assert.equal(aborts.length,1);
    assert.deepEqual(added,[0]);
  });

test('a rejected passed terminal is not followed by a second terminal',async()=>{
  const {frames,aborts}=await execute([decide],{reply:request=>request.kind==='terminal'?{status:500,body:''}:undefined});
  assert.equal(frames.filter(frame=>frame.kind==='terminal').length,1);
  assert.equal(aborts.length,1);
});

test('every control step inside a bounded visit inherits its deadline',async()=>{
  const inner={kind:'decide',node:{id:'inner',path:'steps[0].steps[0]',destination:'inner'}};
  const loop={kind:'until',node:{id:'loop',path:'steps[0]',maxAttempts:2,timeoutMs:300,intervalMs:1},bodySlot:'steps',
    steps:[{kind:'go',url:origin+'/next'},inner]};
  const {frames,gotos,aborts}=await execute([loop]);
  assert.deepEqual(aborts,[]);
  assert.equal(gotos.length,1);
  assert.ok(Number.isFinite(gotos[0].timeout)&&gotos[0].timeout<=300,JSON.stringify(gotos));
  // The loop's own visit-start precedes its clock. Every later frame is bounded by it.
  const bounded=frames.filter(item=>item.kind!=='handshake'&&!(item.kind==='visit-start'&&item.nodeId==='loop'));
  assert.ok(bounded.some(item=>item.nodeId==='inner'));
  for(const frame of bounded)assert.ok(frame.timeout<=300,frame.kind+' '+frame.timeout);
});

test('a visit that expires while the host decides is not acknowledged',async()=>{
  const loop={kind:'until',node:{id:'loop',path:'steps[0]',maxAttempts:2,timeoutMs:50,intervalMs:1},bodySlot:'steps',steps:[]};
  const {frames,aborts}=await execute([loop],{reply:request=>{
    if(request.kind==='observation'){for(const end=Date.now()+80;Date.now()<end;);}
  }});
  const kinds=frames.map(frame=>frame.kind);
  assert.ok(!kinds.includes('acknowledgement'),kinds.join());
  assert.equal(frames.at(-1).outcome,'operational_failure');
  assert.deepEqual(aborts,['RUNTIME_AI_TIMEOUT']);
});
