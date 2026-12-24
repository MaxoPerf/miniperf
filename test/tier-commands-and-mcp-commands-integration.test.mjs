// tier: integration
// Each command function runs in this process against real project files and a real local peer.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {PassThrough,Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {parse} from 'yaml';
import {runAssistantCommand} from '../dist/assistant/cli.js';
import {connectCommand} from '../dist/connect.js';
import {checkCommand,flowCommand} from '../dist/editor/cli.js';
import {serveLanguage} from '../dist/editor/lsp.js';
import {runImport} from '../dist/import-cli.js';
import {runInspect} from '../dist/inspect.js';
import {frozenControlProject} from '../dist/journey/api.js';
import {ciCommand} from '../dist/journey/ci.js';
import {journeyCommand} from '../dist/journey/cli.js';
import {cloudCommand} from '../dist/journey/cloud.js';
import {doctorCommand} from '../dist/journey/doctor.js';
import {exchangeCommand} from '../dist/journey/exchange.js';
import {judgeCommand} from '../dist/journey/judge-cli.js';
import {nativeControlExport} from '../dist/journey/native-control-export.js';
import {probeCommand} from '../dist/journey/probe.js';
import {recordCommand} from '../dist/journey/record.js';
import {runtimeCommand} from '../dist/journey/runtime-serve.js';
import {resolveSecrets,secretCommand} from '../dist/journey/secret-defaults.js';
import {browserCommand} from '../dist/journey/session-cli.js';
import {initCommand} from '../dist/journey/starter.js';
import {serveMcpHttp} from '../dist/mcp.js';
import {monitorSourceRegistry} from '../dist/monitor-registry.js';
import {replayMonitoring} from '../dist/monitor-replay.js';
import {runPluginCommand} from '../dist/plugin-registry.js';
import {runPluginTool} from '../dist/plugin-tool.js';
import {SDK_VERSION} from '../packages/sdk/dist/index.js';
import {sdkCommand} from '../packages/sdk/bin/commands.mjs';
import {Client} from './mcp-client.mjs';

const root=process.cwd(),cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url)),quiet={interactive:false};
const project=(...steps)=>({scenarios:{shop:{steps}}});
const get=(url,status=200)=>({request:{url,status}});
const local=origin=>['--provider','local','--model','fixture','--endpoint',origin+'/v1'];
const run=(...args)=>journeyCommand('run',[...args,'--json'],quiet);
const failure=/HTTP assertion failed: status (?:404|500)/;
/** Saves one plugin package below the project folder. The packages are unsigned. */
async function plugin(file,name,contributions){
  process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
  await file('package.json',{private:true});
  await file('node_modules/'+name+'/package.json',{name,version:'1.0.0',type:'module',exports:'./index.js'});
  await file('node_modules/'+name+'/index.js',`export default {manifest:{id:'${name}',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},contributions:${contributions}};`);
}

/** command → proof. `peer` keeps every request in `calls`; the paths of a shop are the default, `peer.answer` replaces it. */
const commands={
  async ai({peer,out}){
    peer.answer=({body})=>({choices:[{message:{content:JSON.stringify({steps:[{click:{css:/#probe-[0-9a-f]+/.exec(JSON.stringify(body))[0]}}]})}}]});
    const args=[...local(peer.origin),'--check','compile','--json'];
    assert.equal((await out(()=>probeCommand(args)))[0],0);
    assert.equal(peer.calls.length,0);
    const [code,text]=await out(()=>probeCommand([...args,'--send']));
    assert.equal(code,0);assert.equal(JSON.parse(text).status,'passed',text);
    assert.deepEqual([peer.calls.length,peer.calls[0].body.model],[1,'fixture']);
    peer.answer=()=>({choices:[{message:{content:'{"steps":[{"click":{"css":"#wrong"}}]}'}}]});
    assert.equal((await out(()=>probeCommand([...args,'--send'])))[0],1);
  },
  async assistant({dir,peer}){
    peer.answer=()=>'data: {"choices":[{"delta":{"content":"Slow database"}}]}\n\ndata: [DONE]\n\n';
    const ask=async(...extra)=>{let text='';const write=part=>{text+=part;};
      const code=await runAssistantCommand(['explain','--prompt','Why slow?','--endpoint',peer.origin+'/v1','--model','fixture',...extra],dir,{stdout:write,stderr:write,env:{}});
      return [code,text];};
    const [,preview]=await ask();
    const digest=/"(?:previewDigest|digest)":\s*"([^"]+)"/.exec(preview)[1];
    assert.notEqual((await ask('--send','--approve-digest','0'.repeat(64)))[0],0);
    assert.equal(peer.calls.length,0);
    const [code,text]=await ask('--send','--approve-digest',digest);
    assert.equal(code,0,text);assert.match(text,/Slow database/);
    assert.match(JSON.stringify(peer.calls[0].body),/Why slow\?/);
  },
  async browser({t,peer,out}){
    const row={id:'s1',runId:'run-1',browser:'chrome',protocols:{playwright:true,cdp:false,webdriver:false},state:'running',version:1,actions:['pause']};
    peer.answer=({method,headers})=>headers.authorization!=='Bearer peer-token'?403:method==='POST'?{...row,state:'paused',version:2}:{sessions:[row]};
    const names=['URL','RUN_ID','TOKEN'].map(name=>'MINIPERF_THIRD_PARTY_SESSIONS_'+name);
    [peer.origin,'run-1','peer-token'].forEach((value,i)=>{process.env[names[i]]=value;});
    t.after(()=>names.forEach(name=>delete process.env[name]));
    const [,text]=await out(()=>browserCommand(['sessions','third-party','pause','s1']));
    assert.equal(JSON.parse(text).state,'paused');
    assert.deepEqual(peer.calls.map(c=>c.method),['GET','POST']);
    process.env[names[2]]='other';
    await assert.rejects(browserCommand(['sessions','third-party','pause','s1']));
    assert.equal(peer.calls.filter(c=>c.method==='POST').length,1);
  },
  async check({file,out}){
    const a=await file('miniperf.yaml',project({use:'cart'}));
    await file('flows/other.yaml',{steps:[{assert:true}]});
    const check=async()=>{const [code,text]=await out(()=>checkCommand([a,'--json']));return [code,JSON.parse(text).diagnostics];};
    const [code,[problem]]=await check();
    assert.equal(code,1);assert.match(problem.message,/cart/);
    await file('flows/cart.yaml',{steps:[{assert:true}]});
    assert.deepEqual(await check(),[0,[]]);
  },
  async ci({dir,file,peer,out}){
    await file('ok.yaml',project(get(peer.origin+'/ok')));await file('red.yaml',project(get(peer.origin+'/missing')));
    assert.equal((await out(()=>ciCommand(['--tests','*.yaml','--format','junit','--output','out'])))[0],1);
    assert.deepEqual(peer.calls.map(c=>c.url),['/ok','/missing']);
    const [name]=(await readdir(join(dir,'out'))).filter(entry=>entry.endsWith('.xml'));
    const report=await readFile(join(dir,'out',name),'utf8');
    assert.equal(report.match(/<testcase /g).length,2);assert.match(report,/<testcase name="red\.yaml"[^>]*>\s*<(?:error|failure)/);assert.doesNotMatch(report,/<testcase name="ok\.yaml"[^>]*>\s*<[ef]/);
    peer.answer=()=>({});
    assert.equal((await out(()=>ciCommand(['--tests','*.yaml'])))[0],0);
  },
  async cloud({t,dir,file,peer,out}){
    process.env.MINIPERF_PEER_COMMAND='token';
    t.after(()=>{delete process.env.MINIPERF_PEER_COMMAND;});
    let saved;
    peer.answer=({method,url,headers,body})=>{
      if(headers.authorization!=='Bearer token'||headers['x-account-id']!=='a1')return 401;
      if(url!=='/v1/projects/p1/miniperf/e2e')return 404;
      if(method==='PUT'){const {revision}=body.payload;saved={revision,digest:revision,sequence:1,payload:body.payload};return {revision,digest:revision,sequence:1};}
      return saved??404;
    };
    const value=project({assert:true});
    await file('miniperf.yaml',value);
    const cloud=(...args)=>out(()=>cloudCommand([...args,'--origin',peer.origin,'--account','a1','--project','p1','--name','e2e','--token-env','MINIPERF_PEER_COMMAND','--json']));
    const {revision}=JSON.parse((await cloud('push'))[1]);
    assert.equal(saved,undefined);
    await assert.rejects(cloud('push','--apply','--base','new','--revision','b'.repeat(64)),/changed/);
    await cloud('push','--apply','--base','new','--revision',revision);
    assert.equal(saved.revision,revision);
    await cloud('pull','--apply','--revision',revision,'--output','copy');
    assert.deepEqual(parse(await readFile(join(dir,'copy/miniperf.yaml'),'utf8')),value);
  },
  async compile({dir,file,peer,out}){
    peer.answer=()=>({choices:[{message:{content:JSON.stringify({steps:[{click:{css:'#pay'}}],left:[]})}}]});
    const a=await file('miniperf.yaml',project({ai:{mode:'compiled',action:['click'],instruction:'Pay for the order'}}));
    const args=[a,'--compile-provider','local','--compile-model','fixture','--compile-endpoint',peer.origin+'/v1','--json'];
    assert.equal((await out(()=>journeyCommand('compile',args,quiet)))[0],0);
    assert.match(await readFile(join(dir,'miniperf.lock.yaml'),'utf8'),/#pay/);
    assert.match(JSON.stringify(peer.calls[0].body),/Pay for the order/);
    await out(()=>journeyCommand('compile',args,quiet));
    assert.equal(peer.calls.length,1);
    peer.answer=()=>500;
    await file('miniperf.yaml',project({ai:{mode:'compiled',action:['click'],instruction:'Open the cart'}}));
    await assert.rejects(out(()=>journeyCommand('compile',args,quiet)));
  },
  async connect({dir,file,peer,out}){
    const manifest=await file('connect.yaml',{version:1,capabilities:{shop:{app:peer.origin,paths:['/ok']},hidden:{app:peer.origin,paths:['/*']}}});
    let used;
    const [code,text]=await out(async printed=>{
      const ended=connectCommand([manifest,'--allow','shop','--ttl','2s','--token-dir',join(dir,'tokens'),'--json']);
      while(!printed().includes('"ready"'))await Promise.race([delay(20),ended]);
      const {capabilities}=JSON.parse(printed().split('\n').find(line=>line.includes('"ready"')));
      assert.deepEqual(capabilities.map(c=>c.name),['shop']);
      const [{origin,tokenFile}]=capabilities,token=(await readFile(tokenFile,'utf8')).trim();
      const ask=(path,bearer)=>fetch(origin+path,{headers:{authorization:'Bearer '+bearer}}).then(r=>r.status);
      used=[await ask('/ok',token),await ask('/other',token),await ask('/ok','wrong')];
      return ended;
    });
    assert.equal(code,0,text);
    assert.equal(used[0],200);assert.ok(used[1]>=400&&used[2]>=400,String(used));
    assert.deepEqual(peer.calls.map(c=>c.url),['/ok']);
  },
  async doctor({file,out}){
    const check=async executablePath=>{
      const a=await file('a.yaml',{browser:{executablePath},...project({go:'https://shop.example'})});
      const [code,text]=await out(()=>doctorCommand([a,'--json']));
      return [code,JSON.parse(text).checks.find(row=>row.name==='browser').status];
    };
    assert.deepEqual(await check(process.execPath),[0,'ok']);
    assert.deepEqual(await check('/missing/browser'),[1,'error']);
  },
  async flow({dir,file,peer,out}){
    const a=await file('miniperf.yaml',project(get(peer.origin+'/a'),get(peer.origin+'/b'),get(peer.origin+'/c')));
    const extract=()=>out(()=>flowCommand(['extract',a,'--scenario','shop','--steps','2-3','--name','rest','--write']));
    assert.equal((await extract())[0],0);
    assert.deepEqual(parse(await readFile(a,'utf8')).scenarios.shop.steps.at(-1),{use:'rest'});
    assert.equal(existsSync(join(dir,'flows/rest.yaml')),true);
    assert.equal((await out(()=>run(a)))[0],0);
    assert.deepEqual(peer.calls.map(c=>c.url),['/a','/b','/c']);
    await assert.rejects(extract());
  },
  async import({t,dir,file,out}){
    const {argv}=process;
    // The command starts its own command line again to load the results.
    process.argv=[argv[0],cli];
    t.after(()=>{process.argv=argv;});
    const jtl=await file('a.jtl','timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,25,cart,200,OK,true\n1700000001000,75,cart,500,No,false\n');
    const [code,text]=await out(()=>runImport([jtl,'--format','jmeter-csv','--output','saved','--json']));
    assert.equal(code,0,text);
    const {summary}=JSON.parse(text);
    assert.deepEqual([summary.count,summary.knownFailures],[2,1],text);
    assert.equal((await out(()=>runInspect([join(dir,'saved'),'--exclude-failed-transactions'])))[0],0);
    assert.notEqual((await out(()=>runImport([join(dir,'missing.jtl'),'--format','jmeter-csv','--output','none'])))[0],0);
  },
  async init({dir,peer,out}){
    const a=join(dir,'miniperf.yaml');
    assert.equal((await out(()=>initCommand(['--type','api','--url',peer.origin+'/ok','--output',a,'--json'])))[0],0);
    assert.equal((await out(()=>run(a)))[0],0);
    assert.deepEqual(peer.calls.map(c=>c.url),['/ok']);
    peer.answer=()=>500;
    await assert.rejects(out(()=>run(a)),failure);
  },
  async inspect({dir,file,peer,out}){
    const a=await file('a.yaml',{execution:[{scenario:'shop',concurrency:1,iterations:3}],...project(get(peer.origin+'/ok'))});
    await out(()=>run(a,'--output',join(dir,'one')));
    peer.answer=()=>500;
    await assert.rejects(out(()=>run(a,'--output',join(dir,'two'))),failure);
    const inspect=async(...args)=>JSON.parse((await out(()=>runInspect(args)))[1]);
    assert.deepEqual([(await inspect(join(dir,'one'))).summary].map(s=>[s.count,s.knownFailures]),[[3,0]]);
    assert.ok((await inspect(join(dir,'two'))).summary.knownFailures>0);
    await mkdir(join(dir,'none'));
    assert.notEqual(await out(()=>runInspect([join(dir,'none')])).then(([code])=>code,()=>1),0);
  },
  async judge({file,peer,out}){
    peer.answer=()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({judge:{score:1,verdict:'pass',reasoning:'ok'}})}}]});
    const row=(name,goldenVerdict)=>({name,evidence:{kind:'api',status:200,body:'ok'},judge:{rubric:'names the order'},goldenVerdict});
    const corpus=await file('cases.json',[row('same','pass'),row('other','fail')]);
    const report=JSON.parse((await out(()=>judgeCommand(['calibrate',corpus,...local(peer.origin)])))[1]);
    assert.deepEqual([report.cases,report.disagreements.length],[2,1]);
    assert.ok(peer.calls.length>=2&&peer.calls.every(c=>c.body.model==='fixture'));
    await assert.rejects(judgeCommand(['calibrate',corpus+'x',...local(peer.origin)]),{code:'ENOENT'});
  },
  async lsp({dir,file}){
    await file('flows/cart.yaml',{steps:[{assert:true}]});
    const text='scenarios:\n  shop:\n    steps:\n      - use: cart\n      - use: gone\n';
    const uri=pathToFileURL(await file('miniperf.yaml',text)).href,output=new PassThrough();
    const at=line=>({textDocument:{uri},position:{line,character:14}});
    const messages=[{method:'textDocument/didOpen',params:{textDocument:{uri,text}}},{id:1,method:'textDocument/definition',params:at(3)},
      {id:2,method:'textDocument/definition',params:at(4)},{id:3,method:'shutdown'},{method:'exit'}];
    assert.equal(await serveLanguage(Readable.from(messages.map(message=>{
      const body=JSON.stringify({jsonrpc:'2.0',...message});
      return Buffer.from('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
    })),output),0);
    const replies=output.read().toString().split(/Content-Length: \d+\r\n\r\n/).slice(1).map(part=>JSON.parse(part));
    const byId=id=>replies.find(r=>r.id===id).result;
    assert.deepEqual(byId(1).map(row=>row.uri),[pathToFileURL(join(dir,'flows/cart.yaml')).href]);
    assert.deepEqual(byId(2),[]);
    assert.ok(replies[0].params.diagnostics.some(d=>/gone/.test(d.message)));
  },
  async mcp({t,dir,file}){
    await file('a.yaml',project({assert:true}));
    const served=await serveMcpHttp({workspace:dir,http:{port:0,tokenEnv:'TOKEN'}},{TOKEN:'0123456789abcdef'});
    t.after(()=>served.close());
    const connect=async token=>{
      const client=new Client({name:'peer',version:'1'});
      await client.connect(new StreamableHTTPClientTransport(new URL(served.url),{requestInit:{headers:{authorization:'Bearer '+token}}}));
      return client;
    };
    await assert.rejects(connect('fedcba9876543210'));
    const client=await connect('0123456789abcdef');
    t.after(()=>client.close());
    const reply=await client.callTool({name:'project_validate',arguments:{schemaVersion:'1.0.0',path:'a.yaml'}});
    assert.equal(JSON.parse(reply.content[0].text).valid,true,reply.content[0].text);
    await assert.rejects(serveMcpHttp({workspace:dir,http:{port:0,tokenEnv:'TOKEN'}},{TOKEN:'short'}),/at least 16 characters/);
  },
  async monitor({dir,file}){
    await plugin(file,'acme-queue','{monitorSources:{depth:{create:()=>async()=>[]}}}');
    const ids=async names=>(await monitorSourceRegistry(dir,names)).sources.map(row=>row.origin+' '+row.id);
    assert.ok((await ids(['acme-queue'])).includes('plugin acme-queue:depth'));
    assert.ok((await ids([])).every(id=>id.startsWith('built-in ')));
    await assert.rejects(ids(['acme-gone']));
    const signal={source:'orders',metric:'lag'};
    const saved=await file('monitoring.json',{version:1,endMs:2000,services:[{module:'monitoring',criteria:[{...signal,above:'1s'}]}],
      events:[{service:0,sample:{...signal,ts:1,value:1001,unit:'milliseconds'}}]});
    assert.equal((await replayMonitoring(saved)).exitCode,3);
  },
  async plan({file,peer,out}){
    await file('flows/cart.yaml',{steps:[get(peer.origin+'/a'),get(peer.origin+'/b')]});
    const plan=async value=>JSON.parse((await out(async()=>journeyCommand('plan',[await file('miniperf.yaml',value),'--json'],quiet)))[1]);
    assert.equal((await plan(project({use:'cart'},{assert:true}))).scenarios[0].steps,3);
    assert.equal(peer.calls.length,0);
    await assert.rejects(plan(project({use:'gone'})),/gone/);
  },
  async plugin({dir,peer,out}){
    const entry={name:'cart-checks',package:'cart-checks',publisher:'acme',summary:'Checks carts',kinds:['checks'],capabilities:[],compatible:'^0.1.0',deprecated:false};
    peer.answer=()=>({schemaVersion:'1.0.0',generated:'2026-12-20T00:00:00Z',plugins:[entry]});
    const env={XDG_CACHE_HOME:join(dir,'cache'),MINIPERF_PLUGIN_REGISTRY_URL:peer.origin+'/index.json'};
    const search=async(...args)=>JSON.parse((await out(()=>runPluginCommand(['search','cart','--json',...args],dir,env)))[1]).map(p=>p.name);
    assert.deepEqual(await search(),['cart-checks']);
    peer.answer=()=>503;
    await assert.rejects(search(),/HTTP 503/);
    assert.deepEqual(await search('--offline'),['cart-checks']);
    assert.deepEqual(peer.calls.map(c=>c.url),['/index.json','/index.json']);
  },
  async project({dir,file,peer,out}){
    await file('flows/cart.yaml',{steps:[get(peer.origin+'/a')]});
    const a=await file('miniperf.yaml',project({use:'cart'})),bundle=join(dir,'e2e.json');
    const {revision}=JSON.parse((await out(()=>exchangeCommand(['pack',a,'--json'])))[1]);
    await out(()=>exchangeCommand(['pack',a,'--output',bundle,'--revision',revision]));
    await out(()=>exchangeCommand(['unpack',bundle,'--output',join(dir,'copy'),'--revision',revision]));
    assert.equal((await out(()=>run(join(dir,'copy/miniperf.yaml'))))[0],0);
    assert.deepEqual(peer.calls.map(c=>c.url),['/a']);
    const bad=await file('bad.json',(await readFile(bundle,'utf8')).replace(/"revision":"./,'"revision":"g'));
    await assert.rejects(out(()=>exchangeCommand(['unpack',bad,'--output',join(dir,'bad'),'--revision',revision])));
    assert.equal(existsSync(join(dir,'bad')),false);
  },
  async record({dir,file,peer,out}){
    const entry=(method,path)=>({request:{method,url:peer.origin+path,headers:[],cookies:[]},response:{status:200,headers:[],content:{mimeType:'application/json',text:'{}'}}});
    const har=await file('in.har',{log:{version:'1.2',entries:[entry('GET','/cart'),entry('DELETE','/cart/1')]}}),target=join(dir,'out.yaml');
    assert.equal((await out(()=>recordCommand(['--from','har',har,'--output',target])))[0],0);
    assert.equal(peer.calls.length,0);
    assert.equal((await out(()=>run(target)))[0],0);
    assert.deepEqual(peer.calls.map(c=>c.method+' '+c.url),['GET /cart','DELETE /cart/1']);
    await assert.rejects(recordCommand(['--from','har',join(dir,'gone.har'),'--output',join(dir,'b.yaml')]));
  },
  async run({file,peer,out}){
    const [code,text]=await out(async()=>run(await file('a.yaml',project(get(peer.origin+'/ok')))));
    assert.deepEqual([code,JSON.parse(text).completed],[0,1]);
    const b=await file('b.yaml',project(get(peer.origin+'/missing'),get(peer.origin+'/never')));
    await assert.rejects(out(()=>run(b)),failure);
    assert.deepEqual(peer.calls.map(c=>c.url),['/ok','/missing']);
  },
  async sdk({dir,file,out}){
    await out(()=>sdkCommand(['scaffold',join(dir,'acme-pack'),'--monitor']));
    const lock=await file('lock.json',{packages:{'node_modules/@maxoperf/miniperf-sdk':{version:SDK_VERSION},'node_modules/acme-pack':{version:'0.1.0'}}});
    await file('orders.txt','7');
    const check=()=>out(()=>sdkCommand(['check',join(dir,'acme-pack/index.js'),'--lock',lock,'--allow-monitor','acme-pack:file']));
    assert.match((await check())[1],/conformance passed/i);
    await file('lock.json',{packages:{}});
    await assert.rejects(check(),/Lockfile versions differ/);
  },
  async secret({t,dir,file,out}){
    const {XDG_CONFIG_HOME:home}=process.env,stdin=Object.getOwnPropertyDescriptor(process,'stdin');
    process.env.XDG_CONFIG_HOME=join(dir,'config');
    t.after(()=>{if(home===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=home;Object.defineProperty(process,'stdin',stdin);});
    Object.defineProperty(process,'stdin',{configurable:true,value:Readable.from(['shopper-value\n'])});
    const value=project({go:'https://shop.example'},{type:{css:'#password',value:'${secret.SHOPPER}'}});
    const mine=await file('a.yaml',value),other=await file('b.yaml',value);
    await out(()=>secretCommand(['set','SHOPPER','--for',mine]));
    assert.deepEqual(await resolveSecrets(mine),{SHOPPER:'shopper-value'});
    await assert.rejects(resolveSecrets(other),/Missing secret SHOPPER for this project/);
    await out(()=>secretCommand(['rm','SHOPPER']));
    await assert.rejects(resolveSecrets(mine),/Missing secret SHOPPER/);
  },
  async tool({dir,file,peer,out}){
    await plugin(file,'acme-ping',`{tools:{ping:{run:async([url],{signal})=>(await fetch(url,{signal})).ok?0:4}}}`);
    const ping=path=>out(()=>runPluginTool(['--plugin','acme-ping','acme-ping:ping',peer.origin+path],dir)).then(([code])=>code);
    assert.deepEqual([await ping('/ok'),await ping('/missing')],[0,4]);
    assert.deepEqual(peer.calls.map(c=>c.url),['/ok','/missing']);
  },
  async watch({t,file}){
    const a=await file('miniperf.yaml',project({assert:true}));
    // Its checks print to the inherited output, so the function runs in a process of its own.
    const child=spawn(process.execPath,['--input-type=module','-e',`import {watchCommand} from ${JSON.stringify(new URL('../dist/editor/cli.js',import.meta.url).href)};
      process.exitCode=await watchCommand([${JSON.stringify(a)},'--json']);`],{stdio:['ignore','pipe','inherit']});
    t.after(()=>child.kill('SIGKILL'));
    let text='';
    child.stdout.on('data',chunk=>{text+=chunk;});
    const reports=async count=>{while(text.split('\n').length<=count)await delay(30);return text.trim().split('\n').map(line=>JSON.parse(line).valid);};
    assert.deepEqual(await reports(1),[true]);
    await file('miniperf.yaml',project({asert:true}));
    assert.equal((await reports(2)).at(-1),false);
    const ended=once(child,'exit');
    child.kill('SIGINT');
    assert.deepEqual(await ended,[0,null]);
  },
};

async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-command-peer-'));
  const peer={calls:[],answer:({url})=>url==='/missing'?404:{state:'ok'}};
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req)raw+=part;
    const call={method:req.method,url:req.url,headers:req.headers,body:raw?JSON.parse(raw):undefined};
    peer.calls.push(call);
    const reply=peer.answer(call),status=typeof reply==='number'?reply:200;
    if(typeof reply==='string')return res.writeHead(200,{'content-type':'text/event-stream'}).end(reply);
    res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(status===200?reply:{}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  peer.origin='http://127.0.0.1:'+server.address().port;
  process.chdir(dir);
  t.after(async()=>{process.chdir(root);server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const file=async(path,value)=>{const target=join(dir,path);await mkdir(dirname(target),{recursive:true});
    await writeFile(target,typeof value==='string'?value:JSON.stringify(value));return target;};
  /** Keeps what the command prints. The test runner itself writes buffers to the same stream. */
  async function out(call){
    let text='';
    const {write}=process.stdout;
    process.stdout.write=(chunk,...rest)=>typeof chunk==='string'?(text+=chunk,true):write.call(process.stdout,chunk,...rest);
    try{return [await call(()=>text),text];}finally{process.stdout.write=write;}
  }
  return {t,dir,peer,file,out};
}

for(const [name,prove] of Object.entries(commands))
// feature: commands/ai commands/assistant commands/browser commands/check commands/ci commands/cloud commands/compile
// feature: commands/connect commands/doctor commands/flow commands/import commands/init commands/inspect commands/judge
// feature: commands/lsp commands/mcp commands/monitor commands/plan commands/plugin commands/project commands/record
// feature: commands/run commands/sdk commands/secret commands/tool commands/watch
test(name+' works with real files and a real peer',{timeout:60000},async t=>prove(await setup(t)));

// feature: commands/runtime
test('runtime serve runs a reviewed k6 export and answers its decision with the model',
  {skip:!process.env.MINIPERF_K6_PATH&&'MINIPERF_K6_PATH is not set',timeout:60000},async t=>{
  const {dir,peer,file,out}=await setup(t);
  peer.answer=({url,body})=>{
    if(!url.startsWith('/v1/'))return {state:'paid'};
    const {evidence}=JSON.parse([body.messages[1].content].flat().map(part=>part.text??part)[0]);
    return {choices:[{message:{content:JSON.stringify({decision:{schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true}})},finish_reason:'stop'}]};
  };
  const request=id=>({id,...get(peer.origin+'/'+id)});
  const a=await file('shop.yaml',{version:1,execution:[{scenario:'shop',executor:'http',driver:'k6'}],
    ...project(request('order'),{if:{ai:'Is the order paid?'},then:[request('ship')],else:[request('hold')]})});
  await out(()=>journeyCommand('compile',[a,'--json'],quiet));
  const {files}=nativeControlExport(await frozenControlProject(a,t.signal));
  for(const [name,text] of Object.entries(files))await file('scripts/'+name,text);
  const args=['serve','--frozen',a,'--export',join(dir,'scripts'),'--allow-generated','--json'];
  await assert.rejects(runtimeCommand(args),/explicit --runtime-provider/);
  assert.equal(peer.calls.length,0);
  const [code,text]=await out(()=>runtimeCommand([...args,...local(peer.origin).map(arg=>arg.replace(/^--/,'--runtime-'))]));
  assert.equal(code,0);
  assert.deepEqual(peer.calls.map(c=>c.url),['/order','/v1/chat/completions','/ship'],text);
  const [name]=Object.keys(files);
  await file('scripts/'+name,files[name]+'\n');
  await assert.rejects(runtimeCommand([...args,...local(peer.origin).map(arg=>arg.replace(/^--/,'--runtime-'))]));
  assert.equal(peer.calls.length,3);
});
