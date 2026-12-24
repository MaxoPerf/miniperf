// tier: integration
// The built-in journey parts are entries of the built-in plugin, and the engine takes them from the registry.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney,loadParts,runJourney} from '../dist/journey/api.js';
import {journeyRegistry} from '../dist/journey/builtin-parts.js';
import {controlHandlers} from '../dist/journey/declarations.js';
import {executeProject} from '../dist/journey/engine.js';
import {pluginRefs,skippedPartWarnings} from '../dist/journey/engine-parts.js';
import {parseProject} from '../dist/journey/project.js';
import {loadPlugins} from '../dist/plugins.js';
import {registeredParts} from '../dist/plugin-register.js';

for(const name of Object.keys(process.env))if(name.startsWith('MAXOPERF_'))delete process.env[name];

const traffic=[];
const server=createServer((request,response)=>{
  let body='';
  request.on('data',chunk=>{body+=chunk;});
  request.on('end',()=>{
    traffic.push(request.method+' '+request.url+' '+body);
    response.setHeader('content-type','application/json');
    const {pathname,searchParams}=new URL(request.url,'http://127.0.0.1');
    // A new order on each POST, and a lookup that needs it: what a compile links.
    if(pathname==='/orders')return response.writeHead(201).end('{"orders":[{"id":"order-'+traffic.length+'"}]}');
    if(pathname==='/orders/lookup'&&!searchParams.get('ref')?.startsWith('order-'))return response.writeHead(400).end('{"error":"missing query parameter ref"}');
    response.end('{"token":"t-1234","items":[{"id":17}]}');
  });
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
server.unref();
const url='http://127.0.0.1:'+server.address().port;

const pacing='scheduler: {plugin: "miniperf:pacing"}',transport='transport: {plugin: "miniperf:http"}';
function journey({named=false,row='iterations: 2',scenario='',top='',steps,executor=''}={}){
  return `${top}
execution:
- scenario: buy
  concurrency: 4
  ${row}
  ${executor}
  ${named?pacing:''}
scenarios:
  buy:
    ${named?transport:''}
    ${scenario}
    steps:
${steps??`    - request: {url: "${url}/login", method: POST, json: {user: "\${user.id}"}, extract: {token: $.token}}
    - request: {url: "${url}/items", headers: {Authorization: "Bearer \${token}"}, assert: [{contains: items}]}`}
`;
}
function project(t,yaml){
  const root=mkdtempSync(join(tmpdir(),'builtin-journey-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'buy.yaml'),yaml);
  return root;
}
/** What a run sent and saved, without times. */
async function observe(t,yaml,options={},entry=run){
  const root=project(t,yaml),samples=[];
  traffic.length=0;
  const report=await entry(root,{directory:join(root,'out'),sample:row=>samples.push([row.sampleKind,row.label,row.outcome].join(' ')),...options});
  return {requests:[...traffic].sort(),samples:samples.sort(),
    totals:[report.users,report.completed,report.failed],cores:report.cores};
}
const run=(root,options)=>runJourney(join(root,'buy.yaml'),{signal:AbortSignal.timeout(30000),...options});
/** The entry point of core workers, `runtime serve` and the debuggers: no loaded parts. */
const engine=(root,options)=>executeProject(parseProject(readFileSync(join(root,'buy.yaml'),'utf8'),join(root,'buy.yaml')),
  {signal:AbortSignal.timeout(30000),...options});

test('the registry lists every built-in journey part and nothing else',async()=>{
  const {registry}=await loadPlugins({projectDir:process.cwd(),packages:[]});
  const names=kind=>registeredParts(registry).filter(part=>part.kind===kind).map(part=>part.id.replace(/^miniperf:/,'')).sort();
  const source=file=>readFileSync(new URL('../src/journey/'+file,import.meta.url),'utf8');
  const found=(text,expression)=>[...text.matchAll(expression)].map(match=>match[1]);
  const http=source('http.ts');
  const extraction=http.slice(http.indexOf('const extraction ='),http.indexOf('const extractionName'));
  const selectors=new Set([...found(extraction,/z\.strictObject\(\{(\w+):/g),...found(source('http-extract.ts'),/\{kind:'(\w+)'/g)]);
  const subjects=found(http,/subject:z\.enum\(\[([^\]]+)\]/g)[0].split(',').map(name=>name.slice(1,-1));
  const kinds=found(source('variables.ts'),/\[((?:'\w+',?)+)\]\.filter\(k=>Object\.hasOwn/g)[0].split(',').map(name=>name.slice(1,-1));
  // Containers run child steps, which no plugin contract can do, and `plugin` runs an external step type.
  const host=['transaction','if','switch','while','repeat','for-each','use','plugin'];
  assert.deepEqual(names('schedulers'),['pacing']);
  assert.deepEqual(names('transports'),['http']);
  const leaves=Object.keys(controlHandlers).filter(key=>!host.includes(key))
    .map(key=>key.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase()));
  assert.deepEqual(names('steps'),[...leaves,'shared','browser'].sort());
  assert.deepEqual(names('extractors'),[...selectors].sort());
  assert.deepEqual(names('checks'),['status','jsonpath',...subjects].sort());
  assert.deepEqual(names('dataSources'),kinds.filter(name=>name!=='generate'&&name!=='plugin').sort());
  for(const [key,part] of journeyRegistry().host)assert.ok(await part.load(),key);
});

const profiles={
  'iterations without a duration':'iterations: 2',
  'a ramp-up':'iterations: 2\n  rampUp: 100ms',
  'an arrival rate':'iterations: 2\n  arrivalRate: 100',
};
for(const [name,row] of Object.entries(profiles))test('the two names give the same run with '+name,async t=>{
  const plain=await observe(t,journey({row}));
  assert.equal(plain.requests.length,16);
  assert.deepEqual(await observe(t,journey({row,named:true})),plain);
});

test('the two names change nothing on two cores, without consent and without loaded parts',async t=>{
  const plain=await observe(t,journey());
  assert.deepEqual(await observe(t,journey({named:true})),plain);
  const cores=await observe(t,journey(),{cores:2});
  assert.equal(cores.cores,2);
  assert.deepEqual(await observe(t,journey({named:true}),{cores:2}),cores);
  assert.deepEqual(await observe(t,journey({named:true}),{cores:'auto'}),await observe(t,journey(),{cores:'auto'}));
  assert.deepEqual(await observe(t,journey({named:true}),{},engine),await observe(t,journey(),{},engine));
  const yaml=journey({named:true});
  const bundle=parseProject(yaml,join(project(t,yaml),'buy.yaml'));
  assert.deepEqual(pluginRefs(bundle),[]);
  assert.deepEqual((await loadParts(bundle,{assignment:{}})).plugins,[]);
});

test('a managed assignment accepts the two names',async t=>{
  const managed=async yaml=>observe(t,yaml,{},(root,options)=>{
    const manifestPath=join(root,'assignment.json');
    writeFileSync(manifestPath,JSON.stringify({version:1,scenarios:[
      {executor:'journey',executionIndex:0,scenarioId:'scn-0000000000',scenarioRef:'buy',artifactStem:'00-scn-0000000000'}]}));
    return run(root,{...options,assignment:{runId:'run-1',runnerId:'worker-1',manifestPath}});
  });
  const options={executor:'executor: journey'};
  assert.deepEqual(await managed(journey({...options,named:true})),await managed(journey(options)));
});

test('the default transport keeps response correlation in a compile',async t=>{
  const compile=async named=>{
    const root=project(t,`execution: [{executor: http, scenario: shop, iterations: 1}]
scenarios:
  shop:
    ${named?transport:''}
    steps:
    - ai: Create an order at ${url}/orders and expect 201
    - ai: Check that order at ${url}/orders/lookup and expect 200
`);
    const provider={
      async compile(instruction){
        const create=/create/i.test(instruction);
        return [{request:{method:create?'POST':'GET',url:url+(create?'/orders':'/orders/lookup'),status:create?201:200}}];
      },
      async proposeLink(){return {parameter:'ref',producer:'step-1',path:'$.orders[0].id'};},
    };
    const {linked}=await compileJourney(join(root,'buy.yaml'),{provider,signal:AbortSignal.timeout(20000),correlation:{force:true}});
    return linked.summary;
  };
  const plain=await compile(false);
  assert.match(plain[0],/^Linked steps\[0\]/);
  assert.deepEqual(await compile(true),plain);
});

test('other built-in names and options of the two names are refused before traffic',async t=>{
  const short=name=>`${name} is built in and has a short form. See https://miniperf.io/library/guide-engine-plugins.html`;
  const request=extra=>`    - request: {url: "${url}/items"${extra}}`;
  const cases=[
    [journey({steps:request(', extract: {id: {plugin: "miniperf:jsonpath"}}')}),'scenarios.buy.steps[0].request.extract.id',short('miniperf:jsonpath')],
    [journey({steps:request(', assert: [{plugin: "miniperf:status"}]')}),'scenarios.buy.steps[0].request.assert[0]',short('miniperf:status')],
    [journey({steps:'    - plugin: miniperf:request'}),'scenarios.buy.steps[0]',short('miniperf:request')],
    [journey({top:'datasets:\n  users: {plugin: "miniperf:file", with: {path: users.csv}}'}),'datasets.users',short('miniperf:file')],
    [journey().replace('scenario: buy','scenario: buy\n  scheduler: {plugin: "miniperf:pacing", with: {}}'),'execution[0].scheduler',
      'miniperf:pacing takes no options. Use concurrency, rampUp, arrivalRate and pacing.'],
    [journey({scenario:'transport: {plugin: "miniperf:http", with: {timeout: 1s}}'}),'scenarios.buy.transport',
      'miniperf:http takes no options. Use headers, headerRules and the request keys.'],
  ];
  traffic.length=0;
  for(const [yaml,path,reason] of cases){
    const root=project(t,yaml);
    await assert.rejects(run(root,{directory:join(root,'out')}),error=>{
      assert.match(error.message.slice(path.length),/^ \(buy\.yaml:\d+\): /,error.message);
      assert.ok(error.message.startsWith(path)&&error.message.endsWith('): '+reason),error.message);
      return true;
    });
  }
  assert.deepEqual(traffic,[]);
  // A built-in name in the wrong place, or one that does not exist, is an unknown part.
  for(const name of ['miniperf:pacing','miniperf:nope']){
    const root=project(t,journey({scenario:`transport: {plugin: "${name}"}`}));
    await assert.rejects(run(root,{directory:join(root,'out')}),new RegExp('^Error: Unknown transport "'+name+'"'));
  }
});

test('a scheduler or transport of a native driver stays refused',async t=>{
  const yaml=journey({executor:'executor: http\n  driver: k6',scenario:transport});
  assert.throws(()=>parseProject(yaml,join(project(t,yaml),'buy.yaml')),/Engine plugins need the built-in engine\. Remove driver: k6/);
});

test('the default transport gives no warning about steps that a transport would skip',()=>{
  const steps='    - websocket: {url: "ws://127.0.0.1:1/", send: hi}';
  const plans=scenario=>parseProject(journey({scenario,steps}),'buy.yaml');
  assert.deepEqual(skippedPartWarnings(plans(transport)),[]);
  assert.equal(skippedPartWarnings(plans('transport: {plugin: "x:t"}')).length,1);
});

test('no other plugin can provide a host part for a journey kind',async t=>{
  process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
  const manifest={id:'x',packageVersion:'0.0.0',sdkVersion:'^0.1.0',configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]};
  for(const kind of ['transports','schedulers','extractors','checks','steps','dataSources'])
    await assert.rejects(loadPlugins({projectDir:process.cwd(),packages:[],
      files:[{name:'./x.mjs',load:async()=>({manifest,contributions:{[kind]:{y:{load:()=>1}}}})}]}),/contribution y requires/,kind);
});

test('parts are looked up while the run is prepared, never per request',async t=>{
  const lookups=t.mock.method(journeyRegistry().host,'get');
  let started;
  const result=await observe(t,journey({row:'iterations: 125',named:true}),{onExecutionStart(){started=lookups.mock.callCount();}},engine);
  assert.equal(result.requests.length,1000);
  assert.ok(started>0);
  assert.equal(lookups.mock.callCount(),started);
});
