// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {parse} from 'yaml';
import {flowCommand} from '../dist/editor/cli.js';
import {compileJourney} from '../dist/journey/api.js';
import {exchangeCommand} from '../dist/journey/exchange.js';
import {recordCommand} from '../dist/journey/record.js';
import {initCommand} from '../dist/journey/starter.js';

const zero='0'.repeat(64);

/** A project folder that is also the current directory. `json` runs one command and reads what it printed. */
async function folder(t,files={}) {
  const dir=await mkdtemp(join(tmpdir(),'project-flags-')),cwd=process.cwd(),lines=[];
  process.chdir(dir);
  t.after(()=>{process.chdir(cwd);return rm(dir,{recursive:true,force:true});});
  const write=async(name,text)=>{await mkdir(dirname(name),{recursive:true});await writeFile(name,text);};
  for(const [name,text] of Object.entries(files))await write(name,text);
  t.mock.method(console,'log',line=>lines.push(line));
  t.mock.method(console,'error',()=>{});
  const run=async(command,...args)=>{lines.length=0;const code=await command(args);return {code,text:lines.join('\n')};};
  const json=async(command,...args)=>JSON.parse((await run(command,...args,'--json')).text);
  return {dir,write,run,json,project:(...args)=>json(exchangeCommand,...args),read:name=>readFile(name,'utf8')};
}

// feature: cliFlags/type cliFlags/url cliFlags/output cliFlags/json cliFlags/help
test('init writes the chosen type and URL to --output',async t=>{
  const {run,json,read,dir}=await folder(t);
  assert.deepEqual(await json(initCommand,'--type','browser','--url','https://shop.example/a','--output','first.yaml'),
    {file:join(dir,'first.yaml'),type:'browser'});
  assert.match(await read('first.yaml'),/baseURL: https:\/\/shop\.example\n[^]*go: \/a\n/);
  await assert.rejects(run(initCommand,'--type','desktop'),/--type/);
  await assert.rejects(run(initCommand,'--url','ftp://shop.example','--output','second.yaml'),/http/i);
  await assert.rejects(run(initCommand,'--url','https://shop.example','--output','plan.txt'),/--output FILE/);
  const help=await run(initCommand,'--help','--output','third.yaml');
  assert.match(help.text,/miniperf init/);
  assert.deepEqual(await readdir('.'),['first.yaml'],'--help writes nothing');
});

// feature: cliFlags/from cliFlags/example
test('record --from chooses the importer and --example the request',async t=>{
  const {run,read}=await folder(t,{'api.json':JSON.stringify({openapi:'3.0.3',info:{title:'Shop',version:'1'},servers:[{url:'https://shop.example'}],
    paths:Object.fromEntries(['one','two'].map(id=>['/'+id,{get:{operationId:id,parameters:[{name:'q',in:'query',examples:{[id]:{value:id}}}]}}]))})});
  const record=(...args)=>run(recordCommand,'api.json','--output','out.yaml',...args);
  await assert.rejects(record('--from','postman'),/Unknown --from/);
  await assert.rejects(record('--from','openapi'),/--example/);
  await assert.rejects(record('--from','openapi','--example','three'),/three/);
  await record('--from','openapi','--example','two');
  assert.equal(parse(await read('out.yaml')).scenarios.recorded.steps[0].request.url,'https://shop.example/two?q=two');
});

// feature: cliFlags/scenario cliFlags/steps cliFlags/name cliFlags/write
test('flow extract takes the named steps of one scenario and writes only with --write',async t=>{
  const source='scenarios:\n  a:\n    steps: [{ai: Zero}]\n  b:\n    steps:\n      - ai: One\n      - ai: Two\n      - ai: Three\n';
  const {json,read}=await folder(t,{'p.yaml':source});
  const extract=(change={})=>json(flowCommand,'extract','p.yaml',...Object.entries({scenario:'b',steps:'2-3',name:'buy',...change}).flatMap(([key,value])=>['--'+key,value]));
  await assert.rejects(extract({scenario:'c'}),/c/);
  await assert.rejects(extract({steps:'3-9'}),/step/i);
  await assert.rejects(extract({name:'../buy'}),/name/i);
  assert.equal((await extract()).written,false);
  assert.equal(await read('p.yaml'),source);
  await json(flowCommand,'extract','p.yaml','--scenario','b','--steps','2-3','--name','buy','--write');
  assert.deepEqual(parse(await read('flows/buy.yaml')).steps.map(step=>step.ai),['Two','Three']);
  assert.deepEqual(parse(await read('p.yaml')).scenarios.b.steps,[{ai:'One'},{use:'buy'}]);
});

// feature: cliFlags/module cliFlags/package cliFlags/python cliFlags/command cliFlags/arg cliFlags/http cliFlags/function
test('tools add turns each source flag into one declaration',async t=>{
  const {project,read}=await folder(t,{'p.yaml':'scenarios: {}\n','tool.mjs':'export const go=()=>1;\n','tool.py':'def go(): pass\n'});
  const add=(name,...args)=>project('tools','add',name,'p.yaml','--function','go:sku,count',...args);
  const functions={go:{parameters:['sku','count']}};
  for(const [flag,args,declaration,bad] of [
    ['module',['--module','tool.mjs'],{module:'tool.mjs'},['--module','../tool.mjs']],
    ['package',['--package','shop-tools'],{package:'shop-tools'},['--package','../shop']],
    ['python',['--python','tool.py'],{python:'tool.py'},['--python','missing.py']],
    ['command',['--command','node'],{command:'node'},['--command','node','--module','tool.mjs']],
    ['arg',['--command','node','--arg','one','--arg','two'],{command:'node',args:['one','two']},['--module','tool.mjs','--arg','one']],
    ['http',['--http','https://shop.example/tool'],{http:'https://shop.example/tool'},['--http','https://user:pass@shop.example']],
  ])await t.test('--'+flag,async()=>{
    assert.deepEqual((await add(flag,...args)).declaration,{...declaration,functions});
    await assert.rejects(add(flag,...bad));
  });
  await assert.rejects(project('tools','add','x','p.yaml','--module','tool.mjs'),/--function/);
  await assert.rejects(project('tools','add','x','p.yaml','--module','tool.mjs','--function','go:a:b'),/--function/);
  assert.equal(await read('p.yaml'),'scenarios: {}\n','a preview writes nothing');
});

// feature: cliFlags/args cliFlags/trust-tools cliFlags/descriptions
test('tools try passes --args only with --trust-tools, and --descriptions lists more',async t=>{
  const {project,run}=await folder(t,{'p.yaml':'tools:\n  shop: {module: tool.mjs, description: Read stock, functions: {go: {description: Count one item}}}\nscenarios: {}\n',
    'tool.mjs':'export const go=input=>({got:input.sku});\n'});
  const attempt=(...args)=>project('tools','try','shop.go','p.yaml',...args);
  await assert.rejects(attempt('--args','{"sku":"b"}'),/--trust-tools/);
  await assert.rejects(attempt('--trust-tools','--args','[1]'),/JSON object/);
  assert.deepEqual((await attempt('--trust-tools','--args','{"sku":"b"}')).result,{got:'b'});
  assert.doesNotMatch((await run(exchangeCommand,'tools','p.yaml')).text,/Count one item/);
  assert.match((await run(exchangeCommand,'tools','p.yaml','--descriptions')).text,/Count one item/);
});

// feature: cliFlags/connect cliFlags/tunnel
test('tools --connect asks the MCP server behind the --tunnel origin which methods it has',async t=>{
  const {project}=await folder(t,{'p.yaml':'tools: {shop: {mcp: stock, functions: {find: {parameters: [sku]}}}}\n'+
    'mcp: {servers: {stock: {tunnel: stock, path: /mcp}}}\nscenarios: {}\n'});
  process.env.STOCK_ORIGIN='https://stock.example';
  t.after(()=>{delete process.env.STOCK_ORIGIN;});
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const message=init.body&&JSON.parse(init.body);
    calls.push([String(url),message?.method]);
    if(message?.id===undefined)return new Response(null,{status:message?202:405});
    const result=message.method==='initialize'?{protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'stock',version:'7'}}:
      {tools:[{name:'find',inputSchema:{type:'object',properties:{sku:{type:'string'}}}}]};
    return Response.json({jsonrpc:'2.0',id:message.id,result});
  });
  const connect=(...args)=>project('tools','p.yaml',...args);
  await assert.rejects(connect('--connect','shop'),/--trust-tools/);
  await assert.rejects(connect('--tunnel','stock=STOCK_ORIGIN'),/--connect/);
  await assert.rejects(connect('--connect','shop','--trust-tools','--tunnel','stock=UNSET_ORIGIN'),/stock/);
  await assert.rejects(connect('--connect','other','--trust-tools'),/declared MCP namespace/);
  assert.deepEqual(calls,[]);
  const {server}=await connect('--connect','shop','--trust-tools','--tunnel','stock=STOCK_ORIGIN');
  assert.deepEqual([server.version,server.methods.map(method=>method.name)],['7',['shop.find']]);
  assert.deepEqual([...new Set(calls.map(([url])=>url))],['https://stock.example/mcp']);
});

// feature: cliFlags/server cliFlags/as cliFlags/method cliFlags/apply cliFlags/revision
test('import-mcp declares the chosen server, namespace and methods after the revision is confirmed',async t=>{
  const source='scenarios:\n  a:\n    steps:\n      - assert: 1 == 1\n';
  const {project,read}=await folder(t,{'p.yaml':source,'.mcp.json':JSON.stringify({mcpServers:{stock:{type:'http',url:'https://stock.example/mcp'}}})});
  const load=(...args)=>project('import-mcp',join(process.cwd(),'p.yaml'),...args);
  assert.deepEqual((await load()).servers.map(row=>row.name),['stock']);
  await assert.rejects(load('--server','other','--method','find'),/supported workspace server/);
  await assert.rejects(load('--server','stock'),/import-mcp/);
  await assert.rejects(load('--server','stock','--method','find','--as','no spaces'),/import-mcp/);
  const select=['--server','stock','--as','shop','--method','find','--method','count'];
  const {revision}=await load(...select);
  await assert.rejects(load(...select,'--apply'),/import-mcp/);
  await assert.rejects(load(...select,'--apply','--revision',zero),/changed/i);
  assert.equal(await read('p.yaml'),source);
  await load(...select,'--apply','--revision',revision);
  const saved=parse(await read('p.yaml'));
  assert.deepEqual([Object.keys(saved.tools),Object.keys(saved.tools.shop.functions).sort()],[['shop'],['count','find']]);
});

// feature: cliFlags/library
test('add-library --library reads the named version from the workspace',async t=>{
  const {project,read}=await folder(t,{'p.yaml':'scenarios: {}\n'});
  const code='export const go=()=>1;\n',calls=[];
  Object.assign(process.env,{MAXOPERF_API_KEY:'k',MAXOPERF_ACCOUNT_ID:'a',MAXOPERF_API_URL:'https://cloud.example'});
  t.after(()=>{for(const name of ['API_KEY','ACCOUNT_ID','API_URL'])delete process.env['MAXOPERF_'+name];});
  t.mock.method(globalThis,'fetch',async url=>{
    const {pathname}=new URL(url);
    calls.push(pathname);
    return Response.json(pathname==='/v1/libraries'?{libraries:[{libraryId:'lib-0123456789',name:'pages',latestVersion:5}]}:
      {version:3,files:[{path:'go.mjs',sha256:createHash('sha256').update(code).digest('hex'),contentBase64:Buffer.from(code).toString('base64')}]});
  });
  await assert.rejects(project('add-library','shop','p.yaml','--library','pages@latest'),/NAME@VERSION/);
  assert.deepEqual(calls,[]);
  const {revision}=await project('add-library','shop','p.yaml','--library','pages@3');
  assert.equal(calls[1],'/v1/libraries/lib-0123456789/versions/3/files');
  await project('add-library','shop','p.yaml','--library','pages@3','--apply','--revision',revision);
  assert.equal(await read('libraries/shop/go.mjs'),code);
});

const flows={'flows/login.yaml':'steps: [{click: shop.buy}, {click: shop.name}]\n','page.yaml':'elements: {buy: {css: "#first"}, name: {css: "#name"}}\n',
  'p.yaml':'pages: {shop: page.yaml}\nscenarios:\n  a: {steps: [{use: login}]}\n  b: {steps: [{use: login}]}\n'};

// feature: cliFlags/show-source cliFlags/only cliFlags/element cliFlags/restore
test('pin-flows narrows the review with --only and --element, shows source and restores an earlier pin',async t=>{
  const {project,read,write}=await folder(t,flows);
  const pin=(...args)=>project('pin-flows','p.yaml','--scenario','a',...args);
  const first=await pin();
  await pin('--apply','--revision',first.revision);
  assert.equal(parse(await read('p.yaml')).scenarios.a.flowSnapshot,first.snapshot);
  assert.equal(parse(await read('p.yaml')).scenarios.b.flowSnapshot,undefined);
  await write('page.yaml','elements: {buy: {css: "#second"}, name: {css: "#other"}}\n');
  await write('flows/login.yaml','steps: [{click: shop.name}, {click: shop.buy}]\n');
  assert.deepEqual((await pin()).changed,['flows/login.yaml','page.yaml']);
  assert.deepEqual((await pin('--only','page.yaml')).changed,['page.yaml']);
  await assert.rejects(pin('--only','missing.yaml'),/pinned path/);
  const [source]=(await pin('--only','page.yaml','--show-source')).sources;
  assert.deepEqual([source.path,source.after],['page.yaml','elements: {buy: {css: "#second"}, name: {css: "#other"}}\n']);
  await assert.rejects(pin('--show-source','--apply','--revision',zero),/Review source separately/);
  const one=await pin('--element','shop.buy');
  assert.deepEqual([one.element,one.changed],['shop.buy',['page.yaml']]);
  await assert.rejects(pin('--element','shop.missing'),/element/);
  await pin('--element','shop.buy','--apply','--revision',one.revision);
  const second=parse(await read('p.yaml')).scenarios.a.flowSnapshot;
  assert.notEqual(second,first.snapshot);
  await assert.rejects(pin('--restore',zero),/snapshot|pin/i);
  const back=await pin('--restore',first.snapshot);
  await pin('--restore',first.snapshot,'--apply','--revision',back.revision);
  assert.equal(parse(await read('p.yaml')).scenarios.a.flowSnapshot,first.snapshot);
});

// feature: cliFlags/step
test('flow-detach copies only the call named by --step',async t=>{
  const {project,read}=await folder(t,{'flows/login.yaml':'steps: [{ai: Sign in}]\n',
    'p.yaml':'scenarios:\n  a:\n    steps:\n      - use: login\n      - use: login\n'});
  const detach=(...args)=>project('flow-detach','p.yaml','--scenario','a',...args);
  await assert.rejects(detach('--step','steps[7]'),/flow call/);
  const {revision}=await detach('--step','steps[1]');
  await detach('--step','steps[1]','--apply','--revision',revision);
  assert.deepEqual(parse(await read('p.yaml')).scenarios.a.steps,[{use:'login'},{ai:'Sign in'}]);
});

// feature: cliFlags/offline cliFlags/check-updates cliFlags/allow-token
test('fetch-flows sends the granted token, reports updates and stays offline with --offline',async t=>{
  const {project,dir}=await folder(t,{'p.yaml':'scenarios: {a: {steps: [{use: "maxoperf://team@1/flows/login.yaml"}]}}\n',
    'flow-sources.yaml':JSON.stringify({version:1,sources:{team:{maxoperf:'https://cloud.example',account:'acc_1',workspace:'wsp_1',tokenEnv:'TIER_FLOW_TOKEN'}}})});
  Object.assign(process.env,{MINIPERF_FLOW_CACHE:join(dir,'cache'),TIER_FLOW_TOKEN:'flow-secret'});
  t.after(()=>{delete process.env.MINIPERF_FLOW_CACHE;delete process.env.TIER_FLOW_TOKEN;});
  const calls=[],base='/v1/workspaces/wsp_1/flows';
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const {pathname}=new URL(url);
    calls.push([pathname,new Headers(init.headers).get('authorization')]);
    return Response.json(pathname===base?{items:[{id:'flw-1',name:'login',compileMode:'runtime',latestVersion:4}]}:
      {source:[{lineId:'a',text:'Click Sign in'}],params:[],flowPins:[],compileMode:'runtime'});
  });
  const load=(...args)=>project('fetch-flows','p.yaml','--scenario','a',...args),grant=['--allow-token','TIER_FLOW_TOKEN=https://cloud.example'];
  await assert.rejects(load(),/--allow-token/);
  await assert.rejects(load('--allow-token','TIER_FLOW_TOKEN=https://other.example'),/--allow-token/);
  await assert.rejects(load('--offline'),/offline/i);
  assert.deepEqual(calls,[]);
  assert.equal((await load(...grant)).acquired,1);
  assert.deepEqual([...new Set(calls.map(([,token])=>token))],['Bearer flow-secret']);
  assert.equal((await load(...grant)).updates,undefined);
  assert.equal((await load(...grant,'--check-updates')).updates[0].latest,4);
  await assert.rejects(load('--offline','--check-updates'),/--offline/);
  calls.length=0;
  assert.equal((await load('--offline')).files.length,1);
  assert.deepEqual(calls,[]);
});

// feature: cliFlags/backup
test('activate saves the replaced lock under --backup',async t=>{
  const {project,read}=await folder(t,{'miniperf.yaml':'scenarios:\n  a:\n    steps:\n      - ai: Choose a book\n'});
  const compile=css=>compileJourney('miniperf.yaml',{signal:t.signal,compileProvider:{compile:async()=>[{click:{css}}]}});
  await compile('#one');
  await project('pack','--output','one.json','--revision',(await project('pack')).revision);
  await rm('miniperf.lock.yaml');
  await compile('#two');
  const {revision}=await project('activate','one.json');
  await assert.rejects(project('activate','one.json','--apply','--revision',revision),/--backup/);
  await project('activate','one.json','--apply','--revision',revision,'--backup','two.json');
  assert.match(await read('miniperf.lock.yaml'),/#one/);
  const saved=JSON.parse(await read('two.json')).files['miniperf.lock.yaml'];
  assert.match(Buffer.from(saved,'base64').toString(),/#two/);
});

// feature: cliFlags/frozen cliFlags/workers cliFlags/worker-groups cliFlags/regions
test('a frozen inspection splits the users over workers, groups and regions',async t=>{
  const {project}=await folder(t,{'p.yaml':'execution: [{executor: jmeter, scenario: a, concurrency: 9, iterations: 1}]\nscenarios: {a: {requests: ["https://shop.example"]}}\n'});
  const {revision}=await project('pack','p.yaml');
  await project('pack','p.yaml','--output','p.json','--revision',revision);
  const groups=[{count:2,weight:2},{count:1,weight:1}],regions=groups.map((group,i)=>({...group,region:['us-east-1','eu-west-1'][i]}));
  const users=async(...args)=>(await project('inspect','p.json',...args)).workers?.map(worker=>worker.users);
  assert.equal(await users('--frozen'),undefined);
  assert.deepEqual(await users('--frozen','--workers','3'),[3,3,3]);
  assert.deepEqual(await users('--frozen','--worker-groups',JSON.stringify(groups)),[3,3,3]);
  assert.deepEqual(await users('--frozen','--worker-groups',JSON.stringify(groups.map(group=>({...group,weight:1})))),[3,2,4]);
  assert.deepEqual(await users('--frozen','--regions',JSON.stringify(regions)),[3,3,3]);
  await assert.rejects(users('--workers','3'),/--frozen/);
  await assert.rejects(users('--frozen','--workers','0'));
  await assert.rejects(users('--frozen','--worker-groups','{}'),/JSON array/);
  await assert.rejects(users('--frozen','--regions',JSON.stringify(groups)));
});
