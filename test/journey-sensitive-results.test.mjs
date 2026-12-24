// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {PNG} from 'pngjs';
import {runJourney,startJourneyCoordinator} from '@maxoperf/miniperf';
import {connectShared} from '../dist/journey/coordinator.js';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const chrome={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};

// Runs one scenario and returns what the runtime evaluator was shown.
async function evidence(t,steps,project={}){
  const root=await mkdtemp(join(tmpdir(),'sensitive-'));
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://local');
    res.setHeader('content-type',url.pathname==='/page'?'text/html':'text/plain');
    res.end(url.pathname==='/page'?'<title>p</title><p id="code">q7x</p>':'seen '+url.searchParams.get('v'));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const bodies=[];
  const provider={async decideApi(_,observation){
    bodies.push(observation.response.body);
    return {schemaVersion:2,kind:'assertion',observationId:observation.observationId,outcome:'pass'};
  }};
  await writeFile(join(root,'tool.mjs'),'export const code=()=>"h4k";');
  const file=join(root,'journey.yaml');
  await writeFile(file,stringify({...project,config:{base},scenarios:{main:{steps}},execution:[{scenario:'main',executor:'http'}]}));
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider:provider,trustTools:true});
  return bodies;
}
const echo=name=>[{request:{url:'${config.base}/echo?v=${'+name+'}'}},{ai:{instruction:'The value was seen',mode:'runtime',action:'assert'}}];
const shared={variables:{shared:{token:'zz9'}}};
const awaitToken=extra=>[{await:{variable:'shared.token'},save:'token',...extra},...echo('token')];

test('a saved step result marked sensitive is masked in runtime evidence',async t=>{
  assert.deepEqual(await evidence(t,awaitToken(),shared),['seen zz9']);
  assert.deepEqual(await evidence(t,awaitToken({sensitive:true}),shared),['[REDACTED]']);
});

test('a hook result marked sensitive is masked',async t=>{
  const hooks={tools:{vault:'./tool.mjs'},hooks:{beforeUser:[{call:'vault.code',save:'user.code',sensitive:true}]}};
  assert.deepEqual(await evidence(t,echo('user.code'),hooks),['[REDACTED]']);
});

test('a browser read marked sensitive is masked',chrome,async t=>{
  const bodies=await evidence(t,[{go:'${config.base}/page'},{read:'#code',save:'code',sensitive:true},...echo('code')],
    {browser:{executablePath}});
  assert.deepEqual(bodies,['[REDACTED]']);
});

// Returns the element names and the screenshot the browser runtime evaluator was shown for one page.
async function screen(t,body,value,options={}){
  const root=await mkdtemp(join(tmpdir(),'sensitive-screen-'));
  const server=createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end('<title>p</title><style>body{margin:0;background:#fff;color:#000}p,div{font:40px monospace;margin:0;width:max-content}</style>'+body);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const seen=[];
  const provider={async decide(_,evidence){
    seen.push(evidence);
    return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};
  }};
  const file=join(root,'journey.yaml');
  await writeFile(file,stringify({browser:{executablePath},scenarios:{main:{steps:[
    {go:'http://127.0.0.1:'+server.address().port},...(value?[{read:'#code',save:'code',sensitive:true}]:[]),
    {ai:{instruction:'The page is ready',mode:'runtime',action:'assert'}}]}}}));
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider:provider,trustTools:true,...options});
  const image=PNG.sync.read(Buffer.from(seen[0].pngBase64,'base64'));
  // Black text on white has grey edges. A blacked-out box is a solid black run wider than any glyph stroke.
  let black=0;
  for(let i=0,run=0;i<image.data.length;i+=4){
    run=image.data[i]+image.data[i+1]+image.data[i+2]===0?run+1:0;
    black=Math.max(black,run);
  }
  return {names:seen[0].elements.map(item=>item.name),blacked:black>60};
}

test('a masked value is blacked out of browser runtime evidence however the page shows it',chrome,async t=>{
  const pages={
    plain:'<p id="code">q7x</p>',
    'split by markup':'<p id="code"><b>q</b><i>7</i>x</p>',
    'beside other text':'<div><span id="code" hidden>q7x</span>code q7x <button>Next</button></div>',
    'in a shadow root':'<span id="code" hidden>q7x</span><div id="host"></div><script>host.attachShadow({mode:"open"}).innerHTML="<p>q7x</p>"</script>',
  };
  for(const [name,body] of Object.entries(pages)){
    const {names,blacked}=await screen(t,body,true);
    assert.doesNotMatch(names.join('|'),/q7x/,name);
    assert.ok(blacked,name);
  }
  const labelled=await screen(t,'<span id="code" hidden>q7x</span><button aria-label="Copy q7x">Copy</button>',true);
  assert.deepEqual(labelled.names,['[REDACTED]']);
  const open=await screen(t,'<p>q7x</p>');
  assert.deepEqual(open,{names:['q7x'],blacked:false});
});

test('a secret is blacked out of browser runtime evidence',chrome,async t=>{
  const {names,blacked}=await screen(t,'<p>private-entry</p>',false,{secrets:{CODE:'private-entry'}});
  assert.doesNotMatch(names.join('|'),/private/);
  assert.ok(blacked);
});

test('sensitive needs a saved result',async t=>{
  await assert.rejects(evidence(t,[{request:{url:'${config.base}/echo'},sensitive:true}]),/Add save/);
});

test('marks travel with published, refreshed and queued values to the other runner',
  {timeout:30000,skip:process.platform==='win32'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'marks-'));
  const runnerIds=['a','b'];
  const hub=await startJourneyCoordinator({runId:'run',runnerIds,directory:root});
  t.after(async()=>{await hub.close();await rm(root,{recursive:true,force:true});});
  const heard=[[],[]];
  const [first,second]=await Promise.all(runnerIds.map((runnerId,index)=>connectShared(
    {path:hub.path,token:hub.tokens[index]},{runId:'run',runnerId,partition:{index,count:2}},'0'.repeat(64),{},t.signal,
    values=>heard[index].push(...values))));
  const take=()=>heard[1].splice(0);
  const waiting=second.apply({action:'await',name:'token',timeoutMs:5000});
  await first.apply({action:'publish',name:'token',value:'Bearer p1',sensitive:['p1']});
  assert.equal(await waiting,'Bearer p1');
  assert.deepEqual(take(),['p1']);
  assert.deepEqual(await second.apply({action:'snapshot'}),{token:'Bearer p1'});
  assert.deepEqual(take(),['p1']);
  await first.apply({action:'push',name:'queue',value:{id:'q2'},sensitive:['q2']});
  assert.deepEqual(await second.apply({action:'pop',name:'queue',timeoutMs:5000}),{id:'q2'});
  assert.deepEqual(take(),['q2']);
  await first.apply({action:'push',name:'queue',value:'public'});
  assert.equal(await second.apply({action:'pop',name:'queue',timeoutMs:5000}),'public');
  await first.apply({action:'publish',name:'token',value:'public'});
  await second.apply({action:'snapshot'});
  assert.deepEqual(take(),[]);
  await Promise.all([first.finish(),second.finish()]);
  assert.deepEqual(heard[0],[]);
});
