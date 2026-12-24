// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {k6RuntimePlugin} from '../dist/executors/load/k6-runtime-plugin.js';

// The generated k6 module reaches k6 only through its imports. Run its control
// walker under Node with those imports stubbed, so exhaustion reporting is the real code.
function load(){
  const code=k6RuntimePlugin([],1000,true).replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\nreturn {runControls};';
  const frames=[],aborts=[];
  const answers=[];
  const http={CookieJar:class{},post(_url,body){
    const frame=JSON.parse(body);
    frames.push(frame);
    const reply=frame.kind==='observation'?{schemaVersion:3,kind:'decision',observationId:frame.observationId,value:answers.shift()}
      :{schemaVersion:3,kind:'acknowledgement'};
    return {status:200,body:JSON.stringify(reply)};
  }};
  const metric='checks{miniperf_internal:runtime}';
  const exec={test:{abort:reason=>aborts.push(reason),options:{thresholds:{[metric]:['rate==1']}}},vu:{idInTest:1},
    scenario:{iterationInTest:0,name:'shop'}};
  const build=new Function('http','exec','encoding','crypto','check','fail','sleep','__ENV',code);
  const {runControls}=build(http,exec,{b64encode:value=>Buffer.from(value).toString('base64')},
    {randomBytes:size=>randomBytes(size)},()=>true,message=>{throw Error(message);},()=>{},
    {MINIPERF_RUNTIME_PORT:'4321',MINIPERF_RUNTIME_TOKEN:'t'.repeat(40),MINIPERF_RUNTIME_PROTOCOL:'3'});
  return {runControls,frames,aborts,answers};
}
const response={status:200,body:'{}',headers:{},request:{headers:{}}};
const node=kind=>({kind,id:kind,path:'steps[0]',maxAttempts:2,timeoutMs:5000,intervalMs:1,
  refresh:{method:'GET',url:'https://shop.example/status'},children:kind==='waitFor'?{}:{steps:[]}});

for(const [kind,answers,bodyCount] of [['waitFor',[false,false],0],['until',[false,false],2],['while',[true,true],2]])
  test('a '+kind+' that reaches its attempt limit closes with an exhausted terminal',()=>{
    const run=load();
    run.answers.push(...answers);
    run.runControls([node(kind)],1,1,()=>response);
    const terminal=run.frames.filter(frame=>frame.kind==='terminal');
    assert.equal(terminal.length,1);
    assert.equal(terminal[0].outcome,'operational_failure');
    assert.equal(terminal[0].exhausted,true);
    assert.equal(terminal[0].bodyCount,bodyCount);
    assert.equal(run.frames.filter(frame=>frame.kind==='observation').length,2);
    assert.deepEqual(run.aborts,['MiniPerf runtime control failed']);
  });

test('a wait that becomes true on its last attempt passes without an exhausted flag',()=>{
  const run=load();
  run.answers.push(false,true);
  run.runControls([node('waitFor')],1,1,()=>response);
  const terminal=run.frames.filter(frame=>frame.kind==='terminal');
  assert.equal(terminal.length,1);
  assert.equal(terminal[0].outcome,'passed');
  assert.ok(!('exhausted' in terminal[0]));
  assert.deepEqual(run.aborts,[]);
});
