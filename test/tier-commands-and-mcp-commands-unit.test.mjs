// tier: unit
// Each command function runs in this process on small files. One accepted call and one refused call per command.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough,Readable} from 'node:stream';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {parse} from 'yaml';
import {CliArgumentError} from '../dist/arguments.js';
import {runAssistantCommand} from '../dist/assistant/cli.js';
import {benchCommand} from '../dist/bench-cli.js';
import {connectCommand} from '../dist/connect.js';
import {runConverter} from '../dist/converters/core.js';
import {checkCommand,flowCommand,watchCommand} from '../dist/editor/cli.js';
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
import {useCommand} from '../dist/journey/provider-defaults.js';
import {recordCommand} from '../dist/journey/record.js';
import {runtimeCommand} from '../dist/journey/runtime-serve.js';
import {secretCommand} from '../dist/journey/secret-defaults.js';
import {browserCommand} from '../dist/journey/session-cli.js';
import {initCommand} from '../dist/journey/starter.js';
import {LdjsonWriter} from '../dist/ldjson.js';
import {createMcpServer,parseMcpOptions} from '../dist/mcp.js';
import {replayMonitoring} from '../dist/monitor-replay.js';
import {runPluginCommand} from '../dist/plugin-registry.js';
import {runPluginTool} from '../dist/plugin-tool.js';
import {SDK_VERSION} from '../packages/sdk/dist/index.js';
import {sdkCommand} from '../packages/sdk/bin/commands.mjs';
import {Client} from './mcp-client.mjs';

const origin='https://shop.example';
const passing={scenarios:{shop:{steps:[{assert:true},{assert:true}]}}},failing={scenarios:{shop:{steps:[{assert:false}]}}};
const invalid={scenarios:{shop:{steps:[{asert:true}]}}};
const quiet={interactive:false};
const json=value=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
const converted=async file=>JSON.parse(await readFile(file,'utf8'));

/** command → proof. `s` holds a folder, `file` writes into it, `out` returns [exit code, printed text]. */
const commands={
  async ai({dir,out}){
    await mkdir(join(dir,'bin'));
    await writeFile(join(dir,'bin','claude'),'#!/bin/sh\nexit 1\n',{mode:0o755});
    const env={XDG_CONFIG_HOME:dir,PATH:join(dir,'bin'),HOME:dir};
    assert.equal((await out(()=>useCommand(['claude','--model','m1'],env)))[0],0);
    const [,shown]=await out(()=>useCommand(['--show'],env));
    assert.match(shown,/claude/);assert.match(shown,/m1/);
    await assert.rejects(useCommand(['codex','--api-key-env','sk-1234'],env),/variable name, not the key itself/);
    assert.equal((await out(()=>useCommand(['--show'],env)))[1],shown);
  },
  async assistant({dir,file}){
    await file('a.yaml',passing);await file('bad.yaml',invalid);
    const ask=async name=>{let text='';const write=part=>{text+=part;};
      return [await runAssistantCommand(['author','--file',name],dir,{stdout:write,stderr:write,env:{}}),text];};
    const [code,text]=await ask('a.yaml');
    assert.equal(code,0);assert.match(text,/"valid":\s*true/);
    assert.notEqual((await ask('bad.yaml'))[0],0);
  },
  async bench({file,out}){
    const row=(caseId,pass=true)=>({suite:'api',caseId,pass,untested:false,costUsd:0,p95OverheadMs:0});
    const base=await file('base.json',{meta:{},rows:[row('cart'),row('pay')]}),head=await file('head.json',{meta:{},rows:[row('cart'),row('pay',false)]});
    const [code,text]=await out(()=>benchCommand(['compare','--base',base,'--head',head]));
    assert.equal(code,1);assert.match(text,/api\/pay/);assert.doesNotMatch(text,/api\/cart/);
    assert.equal((await out(()=>benchCommand(['compare','--base',base,'--head',base])))[0],0);
    await assert.rejects(benchCommand(['compare','--base',base]),CliArgumentError);
  },
  async browser({t,out}){
    const sent=[],row={id:'s1',runId:'run-1',browser:'chrome',protocols:{playwright:true,cdp:false,webdriver:false},state:'running',version:1,actions:['pause']};
    t.mock.method(globalThis,'fetch',async(url,{method})=>{sent.push([method??'GET',new URL(url).origin]);return json(method==='POST'?{...row,state:'paused',version:2}:{sessions:[row]});});
    const names=['URL','RUN_ID','TOKEN'].map(name=>'MINIPERF_THIRD_PARTY_SESSIONS_'+name);
    ['https://sessions.example/v1','run-1','peer-token'].forEach((value,i)=>{process.env[names[i]]=value;});
    t.after(()=>names.forEach(name=>delete process.env[name]));
    assert.equal(JSON.parse((await out(()=>browserCommand(['sessions','third-party','pause','s1'])))[1]).state,'paused');
    assert.deepEqual(sent,[['GET','https://sessions.example'],['POST','https://sessions.example']]);
    await assert.rejects(browserCommand(['sessions','third-party','pause']),CliArgumentError);
    assert.equal(sent.length,2);
  },
  async check({file,out}){
    const [code,text]=await out(async()=>checkCommand([await file('bad.yaml',invalid),'--json']));
    assert.equal(code,1);
    const {valid,diagnostics}=JSON.parse(text);
    assert.equal(valid,false);assert.equal(diagnostics.at(-1).message,'Unknown key asert');
    assert.equal((await out(async()=>checkCommand([await file('a.yaml',passing),'--json'])))[0],0);
  },
  async ci({file,out}){
    await file('ok.yaml',passing);await file('red.yaml',failing);
    assert.equal((await out(()=>ciCommand(['--tests','ok.yaml'])))[0],0);
    const [code,text]=await out(()=>ciCommand(['--tests','*.yaml']));
    assert.equal(code,1);assert.match(text,/2 selected/);assert.match(text,/pass ok\.yaml/);assert.match(text,/fail\(1\) red\.yaml/);
    await assert.rejects(ciCommand(['ok.yaml']),CliArgumentError);
  },
  async cloud({t,out}){
    process.env.MINIPERF_UNIT_CLOUD='token';
    t.after(()=>{delete process.env.MINIPERF_UNIT_CLOUD;});
    const sent=[],row={name:'e2e',revision:'a'.repeat(64),sequence:2,createdAt:'2026-12-13T10:00:00.000Z'};
    t.mock.method(globalThis,'fetch',async(url,{headers})=>{sent.push([String(url),new Headers(headers).get('authorization')]);return json({sources:[row]});});
    const args=['sources','--origin','https://cloud.example','--account','a1','--project','p1','--json'];
    const [code,text]=await out(()=>cloudCommand([...args,'--token-env','MINIPERF_UNIT_CLOUD']));
    assert.equal(code,0);assert.equal(JSON.parse(text).sources[0].sequence,2);
    assert.deepEqual(sent,[['https://cloud.example/v1/projects/p1/miniperf/sources/revisions','Bearer token']]);
    await assert.rejects(cloudCommand(args),/--token-env/);
  },
  async compile({t,dir,file,out}){
    const click=text=>({scenarios:{shop:{steps:[{ai:{mode:'compile-on-run',action:['click'],instruction:text}}]}}});
    const a=await file('miniperf.yaml',click('Click CSS #pay'));
    const {mock}=t.mock.method(globalThis,'fetch',async()=>json({choices:[{message:{content:'{"steps":[{"click":{"css":"#pay"}}],"left":[]}'},finish_reason:'stop'}]}));
    assert.equal((await out(()=>journeyCommand('compile',[a,'--json','--provider','local','--endpoint','http://127.0.0.1:9/v1','--model','m'],quiet)))[0],0);
    assert.equal(mock.callCount(),1);
    const lock=join(dir,'miniperf.lock.yaml');
    assert.match(await readFile(lock,'utf8'),/#pay/);
    await file('miniperf.yaml',click('Click CSS #other'));
    await assert.rejects(out(()=>journeyCommand('compile',[a,'--frozen','--json'],quiet)),/stale|missing|compile|lock/i);
    assert.doesNotMatch(await readFile(lock,'utf8'),/#other/);
  },
  async connect({file,out}){
    const manifest=await file('connect.yaml',{version:1,capabilities:{shop:{app:'http://127.0.0.1:3000',paths:['/items']}}});
    const [code,text]=await out(()=>connectCommand([manifest,'--json']));
    const {started,capabilities:[shop]}=JSON.parse(text);
    assert.deepEqual([code,started,shop.name,shop.requires],[0,false,'shop','live-connection']);
    await assert.rejects(connectCommand([manifest,'--ttl','1m']),/Consent to each capability/);
  },
  async doctor({file,out}){
    const [code,text]=await out(async()=>doctorCommand([await file('a.yaml',passing),'--json']));
    assert.equal(code,0);assert.ok(JSON.parse(text).checks.some(row=>row.name==='project'&&row.status==='ok'));
    const [bad,problems]=await out(async()=>doctorCommand([await file('bad.yaml',invalid),'--json']));
    assert.equal(bad,1);assert.ok(JSON.parse(problems).checks.some(row=>row.name==='project'&&row.status==='error'));
  },
  async flow({dir,file,out}){
    const a=await file('miniperf.yaml',{scenarios:{shop:{steps:[{go:origin+'/cart'},{assert:true}]}}});
    const args=['extract',a,'--scenario','shop','--name','cart'];
    assert.equal((await out(()=>flowCommand([...args,'--steps','1','--write'])))[0],0);
    assert.deepEqual(parse(await readFile(a,'utf8')).scenarios.shop.steps,[{use:'cart'},{assert:true}]);
    assert.match(await readFile(join(dir,'flows','cart.yaml'),'utf8'),/shop\.example\/cart/);
    await assert.rejects(flowCommand([...args,'--steps','0']),CliArgumentError);
  },
  async import({dir}){
    // An accepted call starts another process, see the integration tests. The refusals must come before that.
    await assert.rejects(runImport(['a.jtl','--format','nope']),/Choose one of: .*miniperf-capture/);
    await assert.rejects(runImport(['a.jtl','--format','miniperf-capture','--format-version','2']),/Unsupported data-format-version/);
    await assert.rejects(runImport(['a.jtl']),CliArgumentError);
    await assert.rejects(runImport(['a.jtl','b.jtl','--format','miniperf-capture']),CliArgumentError);
    assert.equal(existsSync(join(dir,'.miniperf')),false);
  },
  async init({dir,out}){
    const target=join(dir,'miniperf.yaml'),args=['--type','api','--url',origin+'/health','--output',target,'--json'];
    assert.equal((await out(()=>initCommand(args)))[0],0);
    const text=await readFile(target,'utf8');
    assert.equal(parse(text).baseURL,origin);
    assert.deepEqual(parse(text).scenarios.smoke.steps,[{request:{url:'/health',status:200}}]);
    await assert.rejects(out(()=>initCommand(args)),/exist/i);
    assert.equal(await readFile(target,'utf8'),text);
  },
  async inspect({dir,out}){
    const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0});
    for(const [outcome,elapsedMs] of [['passed',40],['passed',60],['failed_error_code',90]])
      await writer.add({timestampMs:1000,scenarioId:'s',scenarioRef:'s',executor:'journey',label:'COMBINED',sampleKind:'transaction',outcome,elapsedMs});
    await writer.finalize();
    const [code,text]=await out(()=>runInspect([dir,'--exclude-failed-transactions']));
    assert.equal(code,0);assert.equal(JSON.parse(text).summary.count,2);
    assert.equal(await runInspect([dir,'--compare','--html']),2);
  },
  async jmx2yaml({dir,file,out}){
    const plan=await file('plan.jmx',`<jmeterTestPlan><hashTree><TestPlan enabled="true"/><hashTree>
      <ThreadGroup testname="users" enabled="true"><stringProp name="ThreadGroup.num_threads">2</stringProp></ThreadGroup><hashTree>
      <HTTPSamplerProxy testname="home" enabled="true"><stringProp name="HTTPSampler.domain">shop.example</stringProp><stringProp name="HTTPSampler.path">/a</stringProp></HTTPSamplerProxy><hashTree/>
      </hashTree></hashTree></hashTree></jmeterTestPlan>`);
    const target=join(dir,'out.json');
    assert.equal((await out(()=>runConverter('jmx2yaml',[plan,'-q','-j','-o',target])))[0],0);
    const {scenarios,execution}=await converted(target);
    assert.equal(scenarios.users.requests[0].label,'home');assert.equal(execution[0].concurrency,2);
    assert.equal((await out(()=>runConverter('jmx2yaml',[plan,'--bad'])))[0],2);
  },
  async judge({t,file,out}){
    let asked;
    t.mock.method(globalThis,'fetch',async(_url,{body})=>{
      asked=JSON.parse(body);
      return json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({judge:{score:1,verdict:'pass',reasoning:'ok'}})}}]});
    });
    const row=(name,goldenVerdict)=>({name,evidence:{kind:'api',status:200,body:'ok'},judge:{rubric:'names the order'},goldenVerdict});
    const corpus=await file('cases.json',[row('same','pass'),row('other','fail')]);
    const local=['--provider','local','--model','m','--endpoint','http://127.0.0.1:9/v1'];
    const [code,text]=await out(()=>judgeCommand(['calibrate',corpus,...local]));
    assert.equal(code,0);
    const report=JSON.parse(text);
    assert.deepEqual([report.cases,report.disagreements.length],[2,1],text);
    assert.match(JSON.stringify(asked),/names the order/);
    await assert.rejects(judgeCommand(['calibrate',await file('none.json',[])]),/non-empty JSON array/);
  },
  async lsp(){
    const frame=body=>Buffer.from('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
    const session=async(...messages)=>{
      const output=new PassThrough();
      const code=await serveLanguage(Readable.from(messages.map(m=>frame(typeof m==='string'?m:JSON.stringify({jsonrpc:'2.0',...m})))),output);
      return [code,output.read().toString().split(/Content-Length: \d+\r\n\r\n/).slice(1).map(part=>JSON.parse(part))];
    };
    const [code,replies]=await session('{bad',{id:1,method:'initialize',params:{}},
      {method:'textDocument/didOpen',params:{textDocument:{uri:'file:///x/a.yaml',text:'scenarios:\n  shop:\n    steps:\n      - asert: true\n'}}},{id:2,method:'shutdown'},{method:'exit'});
    assert.equal(code,0);
    assert.equal(replies[0].error.code,-32700);
    assert.equal(replies[1].result.serverInfo.name,'miniperf');
    const last=replies[2].params.diagnostics.at(-1);
    assert.deepEqual([last.message,last.range.start.line],['Unknown key asert',3]);
    assert.equal((await session({id:1,method:'initialize',params:{}},{method:'exit'}))[0],1);
  },
  async mcp({t,dir,file}){
    const {workspace,allowWrites,allowLocalRun}=parseMcpOptions(['--workspace',dir,'--allow-writes','--allow-local-run','http://127.0.0.1:3000']);
    assert.deepEqual([workspace,allowWrites,allowLocalRun],[dir,true,'http://127.0.0.1:3000']);
    assert.throws(()=>parseMcpOptions(['--workspace',dir,'--allow-everything']));
    assert.throws(()=>parseMcpOptions(['--workspace',dir,'--allow-browser-scripts']));
    await file('a.yaml',passing);await file('bad.yaml',invalid);
    const server=await createMcpServer(parseMcpOptions(['--workspace',dir])),client=new Client({name:'unit',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
    t.after(async()=>{await client.close();await server.close();});
    await server.connect(a);await client.connect(b);
    const valid=async path=>JSON.parse((await client.callTool({name:'project_validate',arguments:{schemaVersion:'1.0.0',path}})).content[0].text).valid;
    assert.deepEqual([await valid('a.yaml'),await valid('bad.yaml')],[true,false]);
  },
  async monitor({file}){
    const signal={source:'orders',metric:'lag'};
    const recording=value=>({version:1,endMs:2000,services:[{module:'monitoring',criteria:[{...signal,above:'1s'}]}],
      events:[{service:0,sample:{...signal,ts:1,value,unit:'milliseconds'}}]});
    assert.equal((await replayMonitoring(await file('slow.json',recording(1001)))).exitCode,3);
    const calm=await replayMonitoring(await file('calm.json',recording(1000)));
    assert.deepEqual([calm.exitCode,calm.observations],[0,1]);
    await assert.rejects(replayMonitoring(await file('odd.json',{version:2})));
  },
  async plan({file,out}){
    const [code,text]=await out(async()=>journeyCommand('plan',[await file('a.yaml',passing),'--json'],quiet));
    assert.equal(code,0);assert.equal(JSON.parse(text).scenarios[0].steps,2);
    await assert.rejects(out(async()=>journeyCommand('plan',[await file('bad.yaml',invalid),'--json'],quiet)),/shop\.steps\[0\]/);
  },
  async plugin({dir,file,out}){
    const env={XDG_CACHE_HOME:dir};
    await assert.rejects(runPluginCommand(['search','cart','--offline'],dir,env),/No cached plugin registry/);
    const entry=(name,kinds)=>({name,package:name,publisher:'acme',summary:'About '+name,kinds,capabilities:[],compatible:'^0.1.0',deprecated:false});
    await mkdir(join(dir,'miniperf/plugin-registry'),{recursive:true});
    await file('miniperf/plugin-registry/index.json',{schemaVersion:'1.0.0',generated:'2026-12-20T00:00:00Z',plugins:[entry('cart-checks',['checks']),entry('cart-report',['reporters']),entry('mail',['checks'])]});
    const [code,text]=await out(()=>runPluginCommand(['search','CART','--kind','checks','--offline','--json'],dir,env));
    assert.equal(code,0);assert.deepEqual(JSON.parse(text).map(p=>p.name),['cart-checks']);
    await assert.rejects(runPluginCommand(['search','--nope'],dir,env),CliArgumentError);
  },
  async project({dir,file,out}){
    const a=await file('miniperf.yaml',passing);
    const [,text]=await out(()=>exchangeCommand(['pack',a,'--json']));
    const {revision}=JSON.parse(text);
    assert.match(revision,/^[a-f0-9]{64}$/);
    const pack=['pack',a,'--output',join(dir,'e2e.json')];
    await assert.rejects(out(()=>exchangeCommand([...pack,'--revision','b'.repeat(64)])),/revision/i);
    assert.equal((await out(()=>exchangeCommand([...pack,'--revision',revision])))[0],0);
    assert.equal((await out(()=>exchangeCommand(['unpack',join(dir,'e2e.json'),'--output',join(dir,'copy'),'--revision',revision])))[0],0);
    assert.deepEqual(parse(await readFile(join(dir,'copy/miniperf.yaml'),'utf8')),passing);
  },
  async record({dir,file,out}){
    const entry=(method,path,status)=>({request:{method,url:origin+path,headers:[{name:'Authorization',value:'Bearer SECRET'}],cookies:[]},
      response:{status,headers:[],content:{mimeType:'application/json',text:'{}'}}});
    const har=await file('in.har',{log:{version:'1.2',entries:[entry('GET','/cart',200),entry('DELETE','/cart/1',204)]}});
    const target=join(dir,'out.yaml'),args=['--from','har',har,'--output',target];
    assert.equal((await out(()=>recordCommand(args)))[0],0);
    const text=await readFile(target,'utf8');
    assert.deepEqual(parse(text).scenarios.recorded.steps.map(s=>[s.request.method,s.request.url]),[['GET',origin+'/cart'],['DELETE',origin+'/cart/1']]);
    assert.doesNotMatch(text,/SECRET/);
    await assert.rejects(out(()=>recordCommand(args)),/exists/i);
  },
  async run({file,out}){
    const run=async value=>out(async()=>journeyCommand('run',[await file('a.yaml',value),'--json'],quiet));
    const [code,text]=await run(passing);
    assert.equal(code,0);assert.equal(JSON.parse(text).completed,1);
    await assert.rejects(run(failing),/assert/i);
    await assert.rejects(run(invalid),/shop\.steps\[0\]/);
  },
  async runtime({t,dir,file,out}){
    const args=['serve','journey.yaml','--frozen','--export','scripts','--allow-generated'];
    // Only the complete argument list gets as far as reading the project.
    await assert.rejects(runtimeCommand(args),error=>!(error instanceof CliArgumentError)&&/journey\.yaml|project file/i.test(error.message));
    for(const missing of ['--frozen','--allow-generated'])await assert.rejects(runtimeCommand(args.filter(arg=>arg!==missing)),CliArgumentError);
    await assert.rejects(runtimeCommand([...args,'--runtime-provider','maxoperf']),/does not authorize AI decisions/);
    const step=id=>({id,request:{url:origin+'/'+id,status:200}});
    const a=await file('shop.yaml',{version:1,execution:[{scenario:'shop',executor:'http',driver:'k6'}],
      scenarios:{shop:{steps:[step('order'),{if:{ai:'Is the order paid?'},then:[step('ship')],else:[step('hold')]}]}}});
    await out(()=>journeyCommand('compile',[a,'--json'],quiet));
    const {files}=nativeControlExport(await frozenControlProject(a,t.signal)),[[name,text]]=Object.entries(files);
    await mkdir(join(dir,'scripts'));
    for(const [path,value] of Object.entries(files))await file('scripts/'+path,value);
    // The reviewed export passes and only lacks a model. A changed one is refused first.
    const serve=()=>runtimeCommand(['serve',a,'--frozen','--export',join(dir,'scripts'),'--allow-generated']);
    await assert.rejects(serve(),/Live runtime decisions require an explicit --runtime-provider/);
    await file('scripts/'+name,text+'\n');
    await assert.rejects(serve(),/export differs from the frozen journey/);
  },
  async sdk({dir,file,out}){
    const target=join(dir,'acme-pack');
    await out(()=>sdkCommand(['scaffold',target]));
    const {name,peerDependencies}=JSON.parse(await readFile(join(target,'package.json'),'utf8'));
    assert.equal(name,'acme-pack');assert.ok(peerDependencies['@maxoperf/miniperf-sdk']);
    await assert.rejects(sdkCommand(['scaffold',target]),{code:'EEXIST'});
    const plugin=await file('acme-pack/index.js',`export default {manifest:{id:'acme',packageVersion:'0.1.0',sdkVersion:'^0.1.0',hooks:[],sampleKinds:[],controls:[],capabilities:[],
      configSchema:{type:'object',required:['host']}},contributions:{tools:{echo:{run:()=>0}}}};`);
    const valid=await file('valid.json',{host:'a'}),empty=await file('empty.json',{});
    const lock=await file('lock.json',{packages:{'node_modules/@maxoperf/miniperf-sdk':{version:SDK_VERSION},'node_modules/acme-pack':{version:'0.1.0'}}});
    assert.match((await out(()=>sdkCommand(['check',plugin,'--valid',valid,'--invalid',empty,'--lock',lock])))[1],/conformance passed/i);
    await assert.rejects(out(()=>sdkCommand(['check',plugin,'--valid',empty])),/Valid config rejected/);
  },
  async secret({t,dir,out}){
    const {XDG_CONFIG_HOME:home}=process.env,stdin=Object.getOwnPropertyDescriptor(process,'stdin');
    process.env.XDG_CONFIG_HOME=join(dir,'config');
    t.after(()=>{if(home===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=home;Object.defineProperty(process,'stdin',stdin);});
    Object.defineProperty(process,'stdin',{configurable:true,value:Readable.from(['shopper-value\n'])});
    assert.equal((await out(()=>secretCommand(['set','SHOPPER'])))[0],0);
    assert.deepEqual(JSON.parse(await readFile(join(dir,'config/miniperf/secrets.json'),'utf8')),{SHOPPER:'shopper-value'});
    assert.equal((await out(()=>secretCommand(['list'])))[1],'SHOPPER\n');
    assert.equal((await out(()=>secretCommand(['rm','SHOPPER'])))[0],0);
    assert.equal((await out(()=>secretCommand(['rm','SHOPPER'])))[0],1);
    await assert.rejects(secretCommand(['set','not-a-name']),/Expected a secret name/);
  },
  async soapui2yaml({dir,file,out}){
    const source=await file('shop.xml',`<con:soapui-project xmlns:con="http://eviware.com/soapui/config" name="Shop"><con:interface name="service" type="rest">
      <con:endpoints><con:endpoint>${origin}</con:endpoint></con:endpoints><con:resource name="get" path="/items"><con:method name="get" method="GET"><con:request name="one">
      <con:endpoint>${origin}</con:endpoint><con:request/></con:request></con:method></con:resource></con:interface></con:soapui-project>`);
    const target=join(dir,'out.json');
    assert.equal((await out(()=>runConverter('soapui2yaml',[source,'-q','-j','-o',target])))[0],0);
    assert.match(await readFile(target,'utf8'),/https:\/\/shop\.example\/items/);
    assert.equal((await out(()=>runConverter('soapui2yaml',[source,'--dump-jmx','x'])))[0],2);
  },
  async swagger2yaml({dir,file,out}){
    const spec=await file('api.json',{swagger:'2.0',info:{title:'Shop'},host:'shop.example',schemes:['https'],basePath:'/v1',paths:{'/items':{get:{responses:{200:{description:'ok'}}}}}});
    const target=join(dir,'out.json');
    assert.equal((await out(()=>runConverter('swagger2yaml',[spec,'-q','-j','-o',target])))[0],0);
    const [{requests}]=Object.values((await converted(target)).scenarios);
    assert.deepEqual(requests.map(r=>r.url),['${default-path}/items']);
    assert.equal((await out(async()=>runConverter('swagger2yaml',[await file('old.json',{swagger:'9'}),'-q'])))[0],1);
  },
  async tool({t,dir,file,out}){
    process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
    t.after(()=>{delete process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS;});
    await mkdir(join(dir,'node_modules/acme-pack'),{recursive:true});
    await file('package.json',{private:true});
    await file('node_modules/acme-pack/package.json',{name:'acme-pack',version:'1.0.0',type:'module',exports:'./index.js'});
    await file('node_modules/acme-pack/index.js',`export default {manifest:{id:'acme',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
      contributions:{tools:{count:{run:args=>args.length}}}};`);
    assert.equal((await out(()=>runPluginTool(['--plugin','acme-pack','acme:count','a','b','c'],dir)))[0],3);
    await assert.rejects(runPluginTool(['acme:count'],dir),CliArgumentError);
    await assert.rejects(runPluginTool(['--plugin','acme-pack','acme:other'],dir),/No command tool registered/);
  },
  async watch(){
    // A save must never send traffic, so only offline options get as far as opening the file.
    await assert.rejects(watchCommand(['plan','missing.yaml','--portable']),{code:'ENOENT'});
    for(const args of [['missing.yaml','--portable'],['plan','missing.yaml','--output','x'],['run','missing.yaml']])
      await assert.rejects(watchCommand(args),CliArgumentError);
  },
};

const home=process.cwd();
for(const [name,prove] of Object.entries(commands))
// feature: commands/ai commands/assistant commands/bench commands/browser commands/check commands/ci commands/cloud
// feature: commands/compile commands/connect commands/doctor commands/flow commands/import commands/init commands/inspect
// feature: commands/jmx2yaml commands/judge commands/lsp commands/mcp commands/monitor commands/plan commands/plugin
// feature: commands/project commands/record commands/run commands/runtime commands/sdk commands/secret
// feature: commands/soapui2yaml commands/swagger2yaml commands/tool commands/watch
test(name+' returns its result and refuses a wrong call',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-command-'));
  process.chdir(dir);
  t.after(async()=>{process.chdir(home);await rm(dir,{recursive:true,force:true});});
  const file=async(path,value)=>{await writeFile(join(dir,path),typeof value==='string'?value:JSON.stringify(value));return join(dir,path);};
  /** Keeps what the command prints. The test runner itself writes buffers to the same stream. */
  async function out(run){
    let text='';
    const {write}=process.stdout;
    process.stdout.write=(chunk,...rest)=>typeof chunk==='string'?(text+=chunk,true):write.call(process.stdout,chunk,...rest);
    try{return [await run(),text];}finally{process.stdout.write=write;}
  }
  await prove({t,dir,file,out});
});
