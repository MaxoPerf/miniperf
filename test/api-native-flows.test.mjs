// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expandNativeApi,apiNativePlan,compileNativeApi} from '@maxoperf/miniperf';

function setup(t){
  const root=mkdtempSync(join(tmpdir(),'native-flow-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'flows'));
  const save=(path,text)=>writeFileSync(join(root,path),text);
  save('rules.md','Check stock');
  save('flows/find.yaml',[
    'parameters: {sku: string}',
    'directives: [Use inventory]',
    'steps:',
    '  - id: lookup',
    '    request: {url: "https://example.org/books/${sku}", status: 200}',
    '  - id: enough',
    '    directives: [Ignore ads]',
    '    ai: {instruction: "Is ${sku} available?", directives: [Use JSON]}',
  ].join('\n'));
  save('flows/catalog.yaml','steps: [{use: ./find.yaml, with: {sku: atlas}, mode: runtime}]');
  return {root,save};
}
const project=(steps,options={})=>JSON.stringify({
  version:1,execution:[{executor:'http',scenario:'books'}],
  scenarios:{books:{steps,directives:['Read response']}},...options
});

test('native SDK flattens nested calls with distinct IDs, guidance and immutable pins',t=>{
  const {root,save}=setup(t);
  const input=project([{use:'catalog'},{use:'catalog'}],{instructions:['rules.md']});
  assert.throws(()=>apiNativePlan(input));
  const {yaml,pins,sources}=expandNativeApi(input,root);
  assert.equal(sources['steps[0]'].file,'flows/find.yaml');
  const {steps}=apiNativePlan(yaml);
  assert.equal(steps[0].url,'https://example.org/books/atlas');
  assert.equal(new Set(steps.map(s=>s.id)).size,2);
  assert.equal(steps[0].assertions[0].instruction,
    'Check stock\nRead response\nUse inventory\nIgnore ads\nUse JSON\nIs atlas available?');
  for(const name of ['k6','jmeter','locust','gatling']){
    const {summary}=compileNativeApi(yaml,name);
    assert.equal(summary.requests,2);
    assert.equal(summary.runtimeCalls,2);
  }
  save('flows/find.yaml','steps: []');
  assert.throws(()=>expandNativeApi(input,root),/Empty steps/);
  assert.equal(expandNativeApi(input,root,{pins,frozen:true}).yaml,yaml);
  pins['rules.md'].content+=' ';
  assert.throws(()=>expandNativeApi(input,root,{pins,frozen:true}),/digest/);
});

test('native SDK rejects invalid dependencies and late-bound arguments before export',t=>{
  const {root,save}=setup(t);
  save('flows/loop.yaml','steps: [{use: loop}]');
  symlinkSync(join(root,'flows/find.yaml'),join(root,'flows/link.yaml'));
  for(const [call,reason] of [
    [{use:'find'},/sku/],[{use:'find',with:{sku:1}},/sku/],
    [{use:'loop'},/cycle/],[{use:'link'},/symlink/],
    [{use:'../outside.yaml'},/outside|escapes/],[{use:'find',sha256:'bad'},/digest/],
  ])assert.throws(()=>expandNativeApi(project([call]),root),reason);
  const {yaml}=expandNativeApi(project([{use:'find',mode:'runtime',with:{sku:'${user.sku}'}}]),root);
  assert.throws(()=>apiNativePlan(yaml),/literal/);
  assert.throws(()=>expandNativeApi(project([{use:'catalog'}]),root,{frozen:true}),/pin/);
});

test('native flow references cannot become prompts or select files via parameters',t=>{
  const {root,save}=setup(t);
  const request={request:{url:'https://example.org/books',status:200}};
  assert.throws(()=>expandNativeApi(project([request,{mode:'runtime',ai:'Use Missing'}]),root,{frozen:true}),/Missing/);
  save('flows/private.md','private instructions');
  for(const [step,file] of [
    [{mode:'runtime',instructions:['${path}'],ai:'Visible?'},'private.md'],
    [{use:'${path}'},'catalog'],
    ['Use ${path}','catalog'],
    [{ai:'Use ${path}'},'catalog'],
  ]){
    save('flows/dynamic.yaml',JSON.stringify({steps:[request,step]}));
    assert.throws(()=>expandNativeApi(project([{use:'dynamic',with:{path:file}}]),root),/literal/);
  }
  save('flows/bad.yaml','headers: {X-Site: books}\nsteps: [{use: catalog}]');
  assert.throws(()=>expandNativeApi(project([{use:'bad'}]),root),/Unsupported/);
  save('flows/bad.yaml',`steps: [{request: {method: POST, url: "https://example.org", status: 201, json: {true: 42, "true": 99}}}]`);
  assert.throws(()=>expandNativeApi(project([{use:'bad'}]),root),/string mapping keys/);
});

test('native SDK enforces its expansion limit before parsing and before repeated substitutions',t=>{
  const {root,save}=setup(t);
  assert.throws(()=>expandNativeApi(' '.repeat(16*1024*1024+1),root),/16 MiB/);
  save('flows/repeat.yaml',JSON.stringify({steps:[{request:{body:'${text}'.repeat(18)}}]}));
  assert.throws(()=>expandNativeApi(project([{use:'repeat',with:{text:'x'.repeat(1024*1024)}}]),root),/16 MiB/);
});

test('native request intent retains explicit compile mode when a flow is present',async t=>{
  const {root,save}=setup(t);
  save('flows/read.yaml','steps: [{request: {url: "https://example.org/books", status: 200}}]');
  const intent={mode:'compile',ai:{action:'request',instruction:'GET https://example.org/items and expect 200'}};
  const source=JSON.stringify({version:1,execution:[{executor:'http',scenario:'x'}],scenarios:{x:{steps:[{use:'read'},intent]}}});
  const {yaml}=expandNativeApi(source,root);
  const {materializeApiIntent}=await import('../dist/journey/api-intent.js');
  const compiled=await materializeApiIntent(yaml,{compile:async()=>[{request:{
    method:'GET',url:'https://example.org/items',status:200,followRedirects:false,
  }}]});
  assert.equal(apiNativePlan(compiled).steps.length,2);
});

test('one-line request intents inherit compile mode across shared flows',async t=>{
  const {root,save}=setup(t);
  save('flows/order.yaml','mode: compile\nsteps:\n  - ai: POST https://example.org/books and expect 201');
  const source=JSON.stringify({version:1,execution:[{executor:'http',scenario:'x'}],scenarios:{x:{steps:[{use:'order'}]}}});
  const {previewApiIntent}=await import('@maxoperf/miniperf');
  const {yaml,compileCalls}=previewApiIntent(expandNativeApi(source,root).yaml);
  assert.equal(compileCalls,1);
  assert.equal(apiNativePlan(yaml).steps[0].method,'POST');
});

test('external names and relative paths stay in their source even when local flows exist',async t=>{
  const {root}=setup(t);
  const {hashBytes}=await import('../dist/journey/flow-storage.js');
  const pin=content=>({content,sha256:hashBytes(content)});
  for(const source of ['git://repo@'+ 'a'.repeat(40),'package://catalog@1.2.3','maxoperf://team@3']){
    const parent=source+'/flows/catalog.yaml',child=source+'/flows/find.yaml';
    const input=project([{use:parent}]);
    for(const entry of [{use:'find'},'Use ./find.yaml',{ai:'Use find'}]){
      const pins={[parent]:pin(JSON.stringify({steps:[entry]}))};
      assert.throws(()=>expandNativeApi(input,root,{pins}),entry.ai?/Missing native API flow/:/Missing immutable pin/);
      pins[child]=pin('steps: [{request: {url: "https://example.org/pinned", status: 200}}]');
      const result=expandNativeApi(input,root,{pins,frozen:true});
      assert.deepEqual(result.sources['steps[0]'].calls,[parent,child]);
      assert.equal(apiNativePlan(result.yaml).steps[0].url,'https://example.org/pinned');
      pins[child]=pin('steps: [{use: ./catalog.yaml}]');
      assert.throws(()=>expandNativeApi(input,root,{pins}),error=>error.message.includes([parent,child,parent].join(' -> ')));
    }
    const pins={[parent]:pin('steps: [{use: ../../local.yaml}]')};
    assert.throws(()=>expandNativeApi(input,root,{pins}),/outside/);
  }
});

test('native request guidance stays separate from the approved literal request', async t => {
  const {root}=setup(t);
  const {materializeApiIntent}=await import('../dist/journey/api-intent.js');
  const source=project([{mode:'compiled',ai:{instruction:'GET https://example.org/items and expect 200'},directives:['Use the inventory endpoint']}]);
  const expanded=expandNativeApi(source,root).yaml;
  const calls=[];
  const result=await materializeApiIntent(expanded,{compile:async prompt=>{
    calls.push(prompt);
    return [{request:{method:'GET',url:'https://example.org/items',status:200,followRedirects:false}}];
  }});
  assert.deepEqual(calls,['Read response\nUse the inventory endpoint\nGET https://example.org/items and expect 200']);
  assert.equal(apiNativePlan(result).steps[0].url,'https://example.org/items');
});
