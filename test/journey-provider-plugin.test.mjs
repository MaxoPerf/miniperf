// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {createProvider} from '../dist/journey/provider.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

const pngBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const evidence={mode:'assert',observationId:'obs1',schemaVersion:2,pngBase64};
const decision={observationId:'obs1',schemaVersion:2,kind:'assertion',outcome:'pass'};
const key='opaque-plugin-key';

// Inside the checkout so the fixture resolves the SDK like an installed peer.
async function plugin(t,capabilities) {
  const dir=await mkdtemp(resolve('.provider-plugin-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const home=join(dir,'node_modules','journey-probe');
  await mkdir(home,{recursive:true});
  await writeFile(join(home,'package.json'),'{"name":"journey-probe","version":"1.0.0","type":"module","exports":"./index.js"}');
  await writeFile(join(home,'index.js'),`
const provider={version:'1.0',capabilities:${JSON.stringify(capabilities)},
  async *stream(request,{post}){
    const {reply}=await post({operation:request.operation,model:request.model,prompt:request.prompt,context:request.context,image:request.image});
    yield {type:'text',text:reply.slice(0,3)};yield {type:'text',text:reply.slice(3)};yield {type:'complete'};
  }};
export default {manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
  hooks:['stream'],controls:[],sampleKinds:[],capabilities:['assistant:inference']},contributions:{inferenceProviders:{chat:provider}}};
`);
  return dir;
}
async function server(t,respond) {
  const calls=[];
  const http=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    calls.push({headers:req.headers,body:JSON.parse(raw)});
    const reply=respond(calls.at(-1).body,res);
    if(reply!==undefined)res.end(JSON.stringify(reply));
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  t.after(()=>{http.closeAllConnections();http.close();});
  return {calls,http,endpoint:'http://127.0.0.1:'+http.address().port+'/v1/chat/completions'};
}
const all={operations:['compile','runtime'],maxInputBytes:65536,toolProposals:false,vision:true};
const base={provider:'plugin:journey-probe#probe:chat',model:'m',apiKey:key,signal:new AbortController().signal};

// integration feature: pluginContributions/inferenceProviders
test('SDK plugin provider compiles, decides on pixels and uses host tools',async t=>{
  const pluginDir=await plugin(t,all);
  const steps=[{click:{css:'#order'}}];
  const {calls,endpoint}=await server(t,(body)=>{
    if(body.operation==='runtime')return {reply:JSON.stringify(decision)};
    const sent=JSON.parse(body.context);
    return {reply:JSON.stringify(sent.tools&&!sent.toolResults.length?{tool:{name:'probe.button',args:{}}}:{steps})};
  });
  const provider=createProvider({...base,endpoint,pluginDir});
  assert.deepEqual(await provider.compile('click #order'),steps);
  assert.deepEqual(await provider.decide('Is it visible?',evidence),decision);
  assert.deepEqual(await provider.compile('click it',{names:['probe.button'],call:async()=>({css:'#order'})}),steps);
  assert.deepEqual(calls.map(c=>c.body.operation),['compile','runtime','compile','compile']);
  assert.equal(calls[1].body.image,pngBase64);
  assert.ok(!calls[1].body.context.includes(pngBase64));
  assert.equal(calls[0].headers.authorization,'Bearer '+key);
  assert.ok(!JSON.stringify(calls.map(c=>c.body)).includes(key));
});

test('plugin without the operation or vision is refused before any request; echoed credentials are rejected',async t=>{
  const pluginDir=await plugin(t,{operations:['runtime','compile'],maxInputBytes:65536,toolProposals:false});
  const {calls,endpoint}=await server(t,()=>({reply:JSON.stringify({steps:[{click:{css:key}}]})}));
  const provider=createProvider({...base,endpoint,pluginDir});
  await assert.rejects(provider.decide('Is it visible?',evidence),/unsupported_operation/);
  assert.equal(calls.length,0);
  await assert.rejects(provider.compile('click'),/invalid_response/);
  const authorOnly=createProvider({...base,endpoint,pluginDir:await plugin(t,{operations:['author'],maxInputBytes:65536,toolProposals:false})});
  await assert.rejects(authorOnly.compile('click'),/unsupported_operation/);
});

test('plugin cancellation aborts the host request',async t=>{
  const pluginDir=await plugin(t,all);
  const {http,endpoint}=await server(t,()=>undefined);
  const control=new AbortController();
  const pending=createProvider({...base,endpoint,pluginDir,signal:control.signal}).compile('click');
  const [request,response]=await once(http,'request');
  const closed=once(response,'close');
  control.abort();
  await assert.rejects(pending,/cancelled/);
  await closed;
  assert.equal(request.headers.authorization,'Bearer '+key);
});

test('a gateway header replaces bearer authorization',async t=>{
  const steps=[{click:{css:'#order'}}];
  const {calls,endpoint}=await server(t,()=>({choices:[{message:{content:JSON.stringify({steps})}}]}));
  const options={...base,provider:'local',endpoint,apiKeyHeader:'x-gateway-key'};
  assert.deepEqual(await createProvider(options).compile('click #order'),steps);
  assert.equal(calls[0].headers['x-gateway-key'],key);
  assert.equal(calls[0].headers.authorization,undefined);
  const pluginDir=await plugin(t,all);
  const other=await server(t,()=>({reply:JSON.stringify({steps})}));
  await createProvider({...base,endpoint:other.endpoint,pluginDir,apiKeyHeader:'api-key'}).compile('click #order');
  assert.equal(other.calls[0].headers['api-key'],key);
  assert.equal(other.calls[0].headers.authorization,undefined);
  for(const bad of [{apiKeyHeader:'bad header'},{apiKeyHeader:'Content-Type'},{apiKey:undefined}])
    assert.throws(()=>createProvider({...options,...bad}),/invalid_request/);
  assert.throws(()=>createProvider({...base,provider:'codex',apiKeyHeader:'api-key'}),/unsupported_operation/);
});

// feature: cliFlags/api-key-header pluginContributions/inferenceProviders
test('CLI compiles a journey lock through an installed plugin with a gateway header',async t=>{
  const pluginDir=await plugin(t,all);
  const {calls,endpoint}=await server(t,()=>({reply:JSON.stringify({steps:[{click:{css:'#order'}}]})}));
  await writeFile(join(pluginDir,'miniperf.yaml'),JSON.stringify({scenarios:{main:{steps:[{go:'http://127.0.0.1:1/'},{ai:'Proceed with the order'}]}}}));
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','--provider','plugin:journey-probe#probe:chat',
    '--model','m','--endpoint',endpoint,'--api-key-env','GATEWAY_KEY','--api-key-header','api-key','--json'],
    {cwd:pluginDir,env:{...process.env,GATEWAY_KEY:key},timeout:30000});
  assert.equal(JSON.parse(stdout).steps,2);
  assert.equal(calls[0].headers['api-key'],key);
  assert.equal(calls[0].headers.authorization,undefined);
  const lock=await readFile(join(pluginDir,'miniperf.lock.yaml'),'utf8');
  assert.match(lock,/#order/);
  assert.ok(!lock.includes(key)&&!stdout.includes(key));
});

test('HTTP and browser decisions require a runtime-capable plugin before sharing evidence',async t=>{
  const {calls,endpoint}=await server(t,()=>({reply:JSON.stringify({decision:{
    schemaVersion:3,kind:'decision',observationId:'shop',value:false
  }})}));
  const shop={mode:'decide',observationId:'shop',response:{status:202,body:'awaiting review'}};
  const page={mode:'decide',observationId:'shop',pngBase64};
  const create=async capabilities=>createProvider({...base,endpoint,pluginDir:await plugin(t,capabilities)});
  const compiler=await create({...all,operations:['compile']});
  for(const input of [shop,page])
    await assert.rejects(compiler.decideControl('Confirmed?',input,t.signal),/unsupported_operation/);
  assert.equal(calls.length,0);
  const runtime=await create({...all,operations:['runtime'],vision:false});
  assert.equal((await runtime.decideControl('Confirmed?',shop,t.signal)).value,false);
  await assert.rejects(runtime.decideControl('Confirmed?',page,t.signal),/unsupported_operation/);
  assert.equal(calls.length,1);
  const vision=await create({...all,operations:['runtime']});
  assert.equal((await vision.decideControl('Confirmed?',page,t.signal)).value,false);
  assert.deepEqual(calls.map(({body})=>[body.operation,body.image]),[['runtime',undefined],['runtime',pngBase64]]);
});

test('plugin predicate translation validates structured and duplicate-key replies',async t=>{
  const pluginDir=await plugin(t,all);
  let reply=JSON.stringify({predicate:{version:1,domain:'http',cases:[{test:{kind:'status',equals:202},value:true}]}});
  const {calls,endpoint}=await server(t,()=>({reply}));
  const provider=createProvider({...base,endpoint,pluginDir});
  const request={domain:'http',question:'Is the status 202?',guidance:[],mode:'compiled',signal:base.signal};
  assert.equal((await provider.compilePredicate(request)).predicate.cases[0].test.equals,202);
  assert.equal(calls[0].body.operation,'compile');
  reply='{"predicate":null,"predicate":null}';
  await assert.rejects(provider.compilePredicate(request),/invalid_response/);
});
