// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {k6BrowserRuntimePlugin} from '../dist/executors/load/k6-browser-runtime-plugin.js';

const origin='https://shop.example';
const question={kind:'if',node:{id:'ready',path:'steps[0]'},then:[{kind:'click',selector:'#buy'}]};

/** Runs the generated k6 program under Node. The k6 modules and the page are stubs; `broken` names what fails. */
async function execute(broken){
  const code=k6BrowserRuntimePlugin([question],origin,'snapshot').replace(/^import .*$/gm,'')
    .replace('export const options','const options').replace('export default async function()','return async function()');
  const fail=name=>{if(broken===name)throw Error('private '+name);};
  const frames=[],clicks=[],aborts=[],png=new Uint8Array(32);
  png[19]=1;png[23]=1;
  const page={
    async evaluate(_work,arg){
      if(arg?.source){fail('snapshot');return {metadata:{viewport:{width:1,height:1},elements:[],masks:[]},destinations:[],ids:[]};}
      if(arg?.maskId)fail('mask');
      return true;
    },
    async screenshot(){fail('screenshot');return png;},
    locator:selector=>({click:async()=>{fail('click');if(broken==='timeout')throw Error('RUNTIME_AI_TIMEOUT');clicks.push(selector);}}),
    mainFrame:()=>({url:()=>origin+'/'}),
    context:()=>({pages:()=>[page],close:async()=>{}}),
  };
  const http={post(_url,body){
    const frame=JSON.parse(body);
    frames.push(frame);
    return {status:200,body:JSON.stringify(frame.kind==='observation'
      ?{schemaVersion:3,kind:'decision',observationId:frame.observationId,value:true}
      :{schemaVersion:3,kind:'acknowledgement'})};
  }};
  const main=new Function('browser','http','encoding','crypto','sleep','execution','Counter','open','__ENV',code)(
    {newPage:async()=>page},http,{b64encode:bytes=>Buffer.from(bytes).toString('base64')},{randomBytes:size=>randomBytes(size)},
    ()=>{},{test:{abort:reason=>aborts.push(reason)}},class{add(){}},()=>'[]',
    {MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_RUNTIME_PORT:'4321',MINIPERF_RUNTIME_TOKEN:'token'});
  await main();
  return {frames,clicks,aborts};
}

test('a k6 browser control clicks its reviewed branch and aborts nothing',async()=>{
  const {frames,clicks,aborts}=await execute();
  assert.deepEqual([frames.at(-1).outcome,clicks,aborts],['passed',['#buy'],[]]);
  assert.equal('reasonCode' in frames.at(-1),false);
});

// feature: errorCodes/RUNTIME_AI_PAGE_SNAPSHOT_FAILED errorCodes/RUNTIME_AI_MASK_OVERLAY_FAILED errorCodes/RUNTIME_AI_SCREENSHOT_FAILED errorCodes/RUNTIME_AI_BROWSER_FAILED
for(const [broken,code,observed] of [
  ['snapshot','PAGE_SNAPSHOT_FAILED',false],
  ['mask','MASK_OVERLAY_FAILED',false],
  ['screenshot','SCREENSHOT_FAILED',false],
  // Any other failure of the page keeps its text private.
  ['click','BROWSER_FAILED',true],
])test('a failed '+broken+' aborts k6 with RUNTIME_AI_'+code,async()=>{
  const {frames,clicks,aborts}=await execute(broken);
  assert.deepEqual(aborts,['RUNTIME_AI_'+code]);
  assert.equal(frames.some(frame=>frame.kind==='observation'),observed);
  assert.equal(frames.at(-1).outcome,'operational_failure');
  assert.equal(frames.at(-1).reasonCode,'RUNTIME_AI_'+code);
  assert.deepEqual(clicks,[]);
  assert.doesNotMatch(JSON.stringify(frames),/private/);
});

// A timeout and a changed page are decided by the host, so the frame carries no code for them.
test('a timed out control aborts k6 and sends no reason code',async()=>{
  const {frames,aborts}=await execute('timeout');
  assert.deepEqual(aborts,['RUNTIME_AI_TIMEOUT']);
  assert.equal(frames.at(-1).outcome,'operational_failure');
  assert.equal('reasonCode' in frames.at(-1),false);
});
