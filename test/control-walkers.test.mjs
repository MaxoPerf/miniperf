// tier: integration
import {test} from 'node:test';
import {deepStrictEqual} from 'node:assert';
import {referencedToolNamespaces} from '../dist/journey/tool-pins.js';
import {reader} from './helpers-reader.mjs';

test('pins tools in every dormant switch case and nested loop',()=>{
  const steps=[{switch:{ai:'status?'},cases:{ready:[{call:'ready.go'}],pending:[{repeat:2,steps:[{call:'pending.go'}]}]}}];
  deepStrictEqual([...referencedToolNamespaces({}, {}, steps)],['ready','pending']);
  deepStrictEqual([...referencedToolNamespaces({}, {}, [{if:'true',then:[],otherwise:[{call:'legacy.go'}]}])],['legacy']);
});

test('validates CSV loop files in dormant cases', async()=>{
  const {loadLoopFiles}=await import('../dist/journey/data-loop.js');
  const steps=[{switch:{ai:'status?'},cases:{ready:[],pending:[{'for-each':{file:'${unsafe}.csv'},steps:[]}]}}];
  const cache={files:new Map(),remaining:1024};
  (await import('node:assert')).throws(()=>loadLoopFiles('.',steps,cache),/literal CSV loop file/);
});

test('breakpoints include each switch case and preserve legacy positions',async()=>{
  const {pausable,breakpoints}=await import('../dist/journey/breakpoints.js');
  const {PassThrough}=await import('node:stream');
  const steps=[{if:'${ready}',then:[{click:{css:'#old'}}],else:[]},
    {switch:{ai:'status?'},cases:{ready:[{click:{css:'#ready'},id:'ready'}],pending:[{repeat:2,steps:[{click:{css:'#later'},id:'later'}]}]}}];
  deepStrictEqual(pausable(steps).map(s=>s.position),['1.then.1','2.cases.ready.1','2.cases.pending.1.1']);
  const controller=breakpoints(['later'],{json:true,signal:new AbortController().signal,abort(){},input:new PassThrough(),output:new PassThrough()});
  try {controller.check([{name:'test',concurrency:1,browsers:['chromium'],steps}]);} finally {controller.close();}
});

test('frozen compilation rejects changed dormant flow, tool, CSV and upload files',async t=>{
  const {mkdtemp,writeFile,mkdir,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {compileJourney,runJourney}=await import('../dist/journey/api.js');
  const {createServer}=await import('node:http');
  let hits=0;
  const server=createServer((_req,res)=>{hits++;res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const root=await mkdtemp(join(process.cwd(),'.walkers-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const write=(name,body)=>writeFile(join(root,name),body);
  await mkdir(join(root,'flows'));
  await mkdir(join(root,'libraries','inventory'),{recursive:true});
  const files={'flows/hidden.yaml':'steps: [{call: stock.read}]','stock.mjs':'export function read(){return 1;}','rows.csv':'name\nfirst\n','receipt.txt':'first','libraries/inventory/read.mjs':'export function read(){return 1;}'};
  for(const [name,body] of Object.entries(files))await write(name,body);
  const file=join(root,'trip.yaml');
  await writeFile(file,JSON.stringify({tools:{stock:'./stock.mjs',inventory:'./libraries/inventory/read.mjs'},scenarios:{trip:{steps:[
    {go:'http://127.0.0.1:'+server.address().port+'/'},
    {switch:{ai:'status?'},cases:{ready:[],pending:[{use:'hidden'},{call:'inventory.read'},
      {'for-each':{file:'rows.csv'},as:'row',steps:[{upload:{css:'#file',file:'receipt.txt'}}]}]}}
  ]}}}));
  const options={signal:new AbortController().signal};
  for(const [name,body] of Object.entries(files)){
    await compileJourney(file,options);
    await write(name,body+'\n');
    await (await import('node:assert/strict')).default.rejects(compileJourney(file,{...options,frozen:true}),/stale|drift/i,name);
    await (await import('node:assert/strict')).default.rejects(runJourney(file,{...options,frozen:true,directory:join(root,'out'),trustTools:true}),/stale|drift/i,name);
    deepStrictEqual(hits,0);
    await write(name,body);
  }
});

test('dormant case pins only its referenced configuration and rejects drift',async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {readProject}=await import('../dist/journey/project.js');
  const {authoredInputs}=await import('../dist/journey/authored-inputs.js');
  const {compileJourney,runJourney}=await import('../dist/journey/api.js');
  const {createServer}=await import('node:http');
  let hits=0,decisions=0;
  const server=createServer((_req,res)=>{hits++;res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done)); t.after(()=>server.close());
  const assert=(await import('node:assert/strict')).default;
  const root=await mkdtemp(join(process.cwd(),'.walkers-inputs-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  const project={config:{target:'#before',unused:'one'},scenarios:{trip:{steps:[
    {switch:{ai:'status?'},cases:{ready:[],pending:[{click:{css:'${config.target}'}}]}},
    {go:'http://127.0.0.1:'+server.address().port+'/'}
  ]}}};
  const save=()=>writeFile(file,JSON.stringify(project));
  const inputs=()=>{const bundle=readProject(file);return authoredInputs(bundle,bundle.plans[0]);};
  await save();
  const original=inputs();
  assert.ok(original.stepInputs['steps[0].cases.pending[0]']);
  const options={signal:new AbortController().signal};
  await compileJourney(file,options);
  project.config.unused='two'; await save();
  deepStrictEqual(inputs(),original);
  await compileJourney(file,{...options,frozen:true});
  project.config.target='#after'; await save();
  assert.notEqual(inputs().stepInputs['steps[0].cases.pending[0]'],original.stepInputs['steps[0].cases.pending[0]']);
  await assert.rejects(compileJourney(file,{...options,frozen:true}),/stale|drift/i);
  await assert.rejects(runJourney(file,{...options,frozen:true,directory:join(root,'out'),runtimeProvider:{decide:async()=>{decisions++;return false;}}}),/stale|drift/i);
  deepStrictEqual([hits,decisions],[0,0]);
});

test('workspace flows in dormant cases acquire pinned children and reject a changed snapshot',async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {createServer}=await import('node:http');
  const {fetchFlowSources}=await import('../dist/journey/flow-sources.js');
  const {previewFlowSnapshot,pinJourneyFlows}=await import('../dist/journey/pin-flows.js');
  const {compileJourney,runJourney}=await import('../dist/journey/api.js');
  const assert=(await import('node:assert/strict')).default;
  const root=await mkdtemp(join(process.cwd(),'.walkers-workspace-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const prevCache=process.env.MINIPERF_FLOW_CACHE,prevToken=process.env.WALKERS_FLOW_TOKEN;
  process.env.MINIPERF_FLOW_CACHE=join(root,'cache'); process.env.WALKERS_FLOW_TOKEN='test-token';
  t.after(()=>{if(prevCache===undefined)delete process.env.MINIPERF_FLOW_CACHE;else process.env.MINIPERF_FLOW_CACHE=prevCache;
    if(prevToken===undefined)delete process.env.WALKERS_FLOW_TOKEN;else process.env.WALKERS_FLOW_TOKEN=prevToken;});
  const base='/v1/workspaces/wsp_1/flows',requests=[];
  const routes={
    [base+'?q=parent&pageSize=200']:{items:[{id:'p',name:'parent'}]},
    [base+'?q=child&pageSize=200']:{items:[{id:'c',name:'child'}]},
    [base+'/p/versions/1']:{source:[{lineId:'a',text:'If true:'},{lineId:'b',text:'Use child',depth:1}],params:[],flowPins:[{flowId:'c',name:'child',version:1}]},
    [base+'/p/versions/2']:{source:[{lineId:'a',text:'If true:'},{lineId:'b',text:'Use child',depth:1}],params:[],flowPins:[{flowId:'c',name:'child',version:2}]},
    [base+'/c/versions/1']:{source:[{lineId:'c',text:'Click #old'}],params:[],flowPins:[]},
    [base+'/c/versions/2']:{source:[{lineId:'c',text:'Click #new'}],params:[],flowPins:[]},
  };
  const server=createServer((req,res)=>{requests.push(req.url);const data=routes[req.url];res.writeHead(data?200:404,{'content-type':'application/json'}).end(JSON.stringify(data??{}));});
  await new Promise(done=>server.listen(0,'127.0.0.1',done)); t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const file=join(root,'trip.yaml'),project={scenarios:{trip:{steps:[{switch:{ai:'status?',mode:'runtime'},cases:{ready:[],pending:[{use:'maxoperf://team@1/flows/parent.yaml'}]}}]}}};
  await writeFile(join(root,'flow-sources.yaml'),JSON.stringify({version:1,sources:{team:{maxoperf:origin,account:'acc_1',workspace:'wsp_1',tokenEnv:'WALKERS_FLOW_TOKEN'}}}));
  const save=()=>writeFile(file,JSON.stringify(project));
  const options={signal:new AbortController().signal};
  await save();
  const first=await fetchFlowSources(file,'trip',{tokens:{WALKERS_FLOW_TOKEN:origin}});
  deepStrictEqual(first.files.map(f=>f.path),['maxoperf://team@1/flows/child.yaml','maxoperf://team@1/flows/parent.yaml']);
  let review=previewFlowSnapshot(file,'trip'); await pinJourneyFlows(file,'trip',review.revision);
  await compileJourney(file,{...options,provider:reader});
  // Reacquire the same version from a fresh cache after the upstream child changes.
  routes[base+'/c/versions/1'].source[0].text='Click #new';
  process.env.MINIPERF_FLOW_CACHE=join(root,'new-cache');
  const second=await fetchFlowSources(file,'trip',{tokens:{WALKERS_FLOW_TOKEN:origin}});
  deepStrictEqual(second.files.map(f=>f.path),first.files.map(f=>f.path));
  assert.notEqual(second.files[0].sha256,first.files[0].sha256);
  review=previewFlowSnapshot(file,'trip'); await pinJourneyFlows(file,'trip',review.revision);
  const count=requests.length;
  await assert.rejects(compileJourney(file,{...options,frozen:true}),/stale|drift/i);
  await assert.rejects(runJourney(file,{...options,frozen:true,directory:join(root,'out')}),/stale|drift/i);
  deepStrictEqual(requests.length,count);
});

test('AI controls pin the executor as an authored input',async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {readProject}=await import('../dist/journey/project.js');
  const {authoredInputs}=await import('../dist/journey/authored-inputs.js');
  const {notEqual}=await import('node:assert/strict');
  const root=await mkdtemp(join(process.cwd(),'.walkers-executor-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml');
  await writeFile(file,JSON.stringify({scenarios:{trip:{steps:[{decide:{ai:'Ready?'},save:'ready'}]}}}));
  const bundle=readProject(file),plan=bundle.plans[0];
  notEqual(authoredInputs(bundle,{...plan,executor:'browser'}).global,authoredInputs(bundle,{...plan,executor:'http'}).global);
});
