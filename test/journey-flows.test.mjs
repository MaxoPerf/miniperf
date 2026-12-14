import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {executeProject} from '../dist/journey/engine.js';
import {readProject} from '../dist/journey/project.js';
import {matchElements} from '../dist/journey/page-suggestions.js';
import { expandFlows, resolveFlows, reviewMaps } from '../dist/journey/flows.js';

function project(t, files) {
  const root = mkdtempSync(join(process.cwd(), '.flow-test-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(join(path, '..'), {recursive:true});
    writeFileSync(path, content);
  }
  return root;
}

test('nested flow calls preserve typed arguments, late-bound variables and scoped AI guidance', t => {
  const root = project(t, {
    'flows/login.yaml': [
      'parameters: {name: string, password: secret, tries: {type: number, default: 2}}',
      'directives: [Use labels]',
      'steps:',
      '  - use: ./form.yaml',
      '    with: {email: "${name}", pass: "${password}"}',
      '  - repeat: ${tries}',
      '    steps:',
      '      - ai: {instruction: "Find ${name}", action: act, directives: [Ignore ads]}'
    ].join('\n'),
    'flows/form.yaml': 'steps:\n  - type: {css: "#name", value: "${email}"}\n  - type: {css: "#pass", value: "${pass}"}',
    'guide.md': 'Test environment only'
  });
  const steps = [{transaction:'Login', steps:[{use:'login', mode:'runtime', with:{name:'${user.email}',password:'${secret.LOGIN}'}}]}];
  const options = {instructions:['guide.md'], directives:['Use English'], temporary:['Try again']};
  const {steps: result,pins,sources} = resolveFlows(steps, root, options);
  assert.deepEqual(result[0].steps, [
    {type:{css:'#name',value:'${user.email}'}}, {type:{css:'#pass',value:'${secret.LOGIN}'}},
    {repeat:2,steps:[{ai:{instruction:'Find ${user.email}', action:'act', mode:'runtime', directives:['Test environment only','Use English','Use labels','Ignore ads','Try again']}}]}
  ]);
  assert.equal(steps[0].steps[0].use,'login');
  assert.equal(sources['steps[0].steps[0]'].file,'flows/form.yaml');
  assert.deepEqual(Object.keys(pins).sort(), ['flows/form.yaml','flows/login.yaml','guide.md']);
  rmSync(join(root,'flows'),{recursive:true});
  assert.deepEqual(expandFlows(steps,root,{...options,pins,frozen:true}),result);
  pins['flows/form.yaml'].content += ' ';
  assert.throws(()=>expandFlows(steps,root,{...options,pins,frozen:true}), /digest/);
});

test('Use lines, immutable external lookup and page map bindings', t => {
  const root=project(t,{
    'flows/Sign in.yaml':'steps:\n - type: {target: login.email, value: "${NAME}"}\n - type: {target: login.password, value: "${PASS}"}',
    'pages/login.yaml':'match: {url: "**/login", title: Login}\nelements:\n  email: {css: "#email"}\n  password: {css: "#pass"}'
  });
  const options={pages:{login:'pages/login.yaml'}};
  const result=resolveFlows(['Use Sign in with NAME="Doe, Jane", PASS=secret:PASS'],root,options);
  assert.deepEqual(result.steps,[{type:{css:'#email',value:'Doe, Jane'}},{type:{css:'#pass',value:'${secret.PASS}'}}]);
  const ref = 'maxoperf://flows/login@3';
  assert.deepEqual(expandFlows([{use:ref,with:{NAME:'Doe, Jane',PASS:'${secret.PASS}'}}],root,
    {...options,pins:{[ref]:result.pins['flows/Sign in.yaml']}}),result.steps);
});

test('binding diagnostics include the call path without leaking rejected values', t => {
  const root=project(t,{'flows/signin.yaml':'parameters: {password: secret}\nsteps:\n  - type: {css: "#pw", value: "${password}"}'});
  for(const arg of [{password:'PRIVATE'},{unknown:'PRIVATE'},{}]){
    assert.throws(()=>expandFlows([{use:'signin',with:arg}],root),e=>/steps\[0\].*signin.*parameter/i.test(e.message) && !e.message.includes('PRIVATE'));
  }
  assert.throws(()=>expandFlows([{use:'signin'}],root,{frozen:true}),/pin/);
});

test('reject nested cycles, unsafe paths and unsupported use fields', t => {
  const root=project(t,{'flows/a.yaml':'steps: [{use: b}]','flows/b.yaml':'steps: [{use: a}]'});
  symlinkSync(join(root,'..'),join(root,'external'));
  assert.throws(()=>expandFlows([{use:'a'}],root), /flows\/a.yaml.*flows\/b.yaml.*flows\/a.yaml/);
  assert.throws(()=>expandFlows([{use:'../package.json'}],root), /outside/);
  assert.throws(()=>expandFlows([{use:'./external/package.json'}],root), /outside/);
  assert.throws(()=>expandFlows([{use:'a',save:'foo'}],root), /save/);
});

test('named outputs and source step IDs remain independent across repeated calls', t => {
  const root=project(t,{'flows/order.yaml':[
    'outputs: [order]',
    'steps:',
    '  - {id: make, call: shop.create, save: order}',
    '  - go: "https://shop.example/${order.id}"'
  ].join('\n')});
  const result=expandFlows([{id:'first', use:'order',save:'a'},{id:'second',use:'order',save:{order:'b'}}],root);
  assert.deepEqual(result,[
    {id:'first.make',call:'shop.create',save:'a'}, {go:'https://shop.example/${a.id}'},
    {id:'second.make',call:'shop.create',save:'b'}, {go:'https://shop.example/${b.id}'},
  ]);
  assert.throws(()=>expandFlows([{use:'order',save:{unknown:'b'}}],root), /unknown output/i);
});

test('scoped variable escapes are not interpreted as parameters and Use does not consume natural AI instructions', t => {
  const root=project(t,{'flows/greet.yaml':'steps:\n - ai: "Use the welcome message including $\${TOKEN}"'});
  assert.deepEqual(expandFlows([{use:'greet'}],root),[{ai:'Use the welcome message including $$'+'{TOKEN}'}]);
});

test('rejects invalid pin, excessive depth and dynamic filesystem paths', t => {
  const root=project(t,Object.fromEntries(['a','b','c','d','e','f'].map((name,i)=>['flows/'+name+'.yaml','steps: [{use: '+String.fromCharCode(98+i)+'}]'])));
  writeFileSync(join(root,'flows/g.yaml'),'steps: [{ai: "Read the book title"}]');
  const boundary=resolveFlows([{use:'b'}],root);
  assert.deepEqual(boundary.steps,[{ai:'Read the book title'}]);
  assert.equal(boundary.sources['steps[0]'].calls.length,6);
  assert.throws(()=>expandFlows([{use:'a',sha256:'bad'}],root),/digest/);
  assert.throws(()=>expandFlows([{use:'a'}],root),/nesting/);
  assert.throws(()=>expandFlows([{use:'${secret.DYNAMIC}'}],root),/Invalid flow/);
});

test('AI lines containing "with" still work without an identically named flow', t => {
  const root=project(t,{});
  const steps=[{ai:'Use the product with the cheapest price'}];
  assert.deepEqual(expandFlows(steps,root),steps);
});

test('step mode takes precedence over flow default and nested IDs are unique', t => {
  const root=project(t,{'flows/login.yaml':'mode: runtime\nsteps:\n - repeat: 2\n   steps:\n     - id: enter\n       mode: compiled\n       ai: "Click Login"'});
  const steps=expandFlows([{id:'first',use:'login'},{id:'second',use:'login'}],root);
  assert.deepEqual(steps.map(s=>s.steps[0].id),['first.enter','second.enter']);
  assert.deepEqual(steps.map(s=>s.steps[0].ai.mode),['compiled','compiled']);
});

test('names and values containing with retain their exact spelling in named calls and AI lines',t=>{
  const root=project(t,{
    'flows/Sign in.yaml':'steps: [{click: "#wrong"}]',
    'flows/Sign in with Google.yaml':'parameters: {USER: string, PASS: secret}\nsteps:\n  - type: {css: "#name", value: "${USER}"}\n  - type: {css: "#pw", value: "${PASS}"}',
    'flows/pay with card.yaml':'steps: [{click: "#card"}]'
  });
  const call='USE Sign in with Google WITH USER="A, B  WITH  C", PASS=secret:SHOP_PW';
  const expected=[{type:{css:'#name',value:'A, B  WITH  C'}},{type:{css:'#pw',value:'${secret.SHOP_PW}'}}];
  for(const entry of [call,{ai:call}]){
    const resolved=resolveFlows([entry],root);
    assert.deepEqual(resolved.steps,expected);
    assert.deepEqual(Object.keys(resolved.pins),['flows/Sign in with Google.yaml']);
    assert.deepEqual(expandFlows([entry],root,{pins:resolved.pins,frozen:true}),expected);
  }
  assert.deepEqual(expandFlows([{ai:'Use pay with card'}],root),[{click:'#card'}]);
  assert.deepEqual(expandFlows([{ai:'Use Sign in with a different browser'}],root),[{ai:'Use Sign in with a different browser'}]);
  for(const invalid of ['USER=PRIVATE, USER=bad','USER="PRIVATE','USER="bad\\qPRIVATE"']){
    assert.throws(()=>expandFlows([{ai:'Use Sign in with Google with '+invalid}],root),e=>!e.message.includes('PRIVATE'));
  }
});

test('nested flow aliases bind both extraction dialects without rewriting HTTP payloads',t=>{
  const root=project(t,{
    'flows/create.yaml':JSON.stringify({outputs:['order','tag'],steps:[
      {request:{url:'https://shop.example/create',method:'POST',
        json:{save:'order',extract:{order:'literal'}},
        'extract-jsonpath':{order:'$.id'},extract:{tag:{header:'etag'}}}},
      {request:{url:'https://shop.example/${order}',headers:{'if-match':'${tag}'}}}
    ]}),
    'flows/checkout.yaml':JSON.stringify({outputs:['created','version'],steps:[
      {transaction:'checkout',steps:[{use:'create',save:{order:'created',tag:'version'}}]},
      {go:'https://shop.example/${created}'}
    ]})
  });
  const result=expandFlows([{use:'checkout',save:{created:'purchase',version:'rev'}}],root);
  assert.deepEqual(result,[
    {transaction:'checkout',steps:[
      {request:{url:'https://shop.example/create',method:'POST',
        json:{save:'order',extract:{order:'literal'}},
        'extract-jsonpath':{purchase:'$.id'},extract:{rev:{header:'etag'}}}},
      {request:{url:'https://shop.example/${purchase}',headers:{'if-match':'${rev}'}}}
    ]},
    {go:'https://shop.example/${purchase}'}
  ]);
});

test('alias collisions fail before extraction and aliased variables do not become inputs',t=>{
  const root=project(t,{'flows/read.yaml':JSON.stringify({outputs:['item','other'],steps:[
    {request:{url:'https://shop.example/${id}',extract:{item:'$.id',other:'$.other'}}},
    {go:'https://shop.example/${item}'}
  ]})});
  const call={use:'read',with:{id:'initial'}};
  assert.throws(()=>expandFlows([{...call,save:{item:'other'}}],root),/duplicate output alias/i);
  assert.equal(expandFlows([{...call,save:{item:'id'}}],root)[1].go,'https://shop.example/${id}');
});

test('page reviews honor snapshot identities and return all overlapping candidates without private names',t=>{
  const root=project(t,{'cart.yaml':`
match: {url: 'https://store.example/items/*', title: 'Book \\* club'}
elements:
  buy: {locators: [{by: id, value: new}, {by: css, value: '#save'}]}
  second: {locators: [{by: id, value: save}]}
  private: {css: '#save'}
`});
  const pages={cart:'./folder/../cart.yaml',absent:'absent.yaml'};
  const {pins,pageUses}=resolveFlows([{click:'cart.buy'}],root,{pages});
  writeFileSync(join(root,'cart.yaml'),'invalid: [');
  const maps=reviewMaps(root,pages,pins,true);
  const review=(url,title='BOOK * CLUB')=>matchElements(maps,new URL(url),title,{css:'#save'},s=>!s.includes('private'));
  const hits=review('https://store.example/items/99?debug=1');
  assert.deepEqual(hits.map(h=>h.target),['cart.buy','cart.second']);
  assert.deepEqual(hits[0],{target:'cart.buy',by:'overlap',stamp:pageUses[0].stamp});
  assert.deepEqual(review('https://store.example/items/99','Book new club'),[]);
  assert.deepEqual(review('http://store.example/items/99'),[]);
  assert.deepEqual(review('https://store.example/items/99/detail'),[]);
  assert.throws(()=>reviewMaps(root,pages,{},false),/Invalid YAML/);
  assert.throws(()=>reviewMaps(root,{bad:'../other.yaml'},{},false),/outside project/);
});

// Bug: a write anywhere in a flow used to hide every input of the same name.
// Fix: read a step's inputs before applying only the writes guaranteed on its path.
test('same-step extraction and later writes consume the input once and then use the runtime output',t=>{
  const root=project(t,{'flows/order.yaml':JSON.stringify({outputs:['order'],steps:[
    {go:'https://shop.example/${order}'},
    {transaction:'create',steps:[
      {request:{url:'https://shop.example/${order}',headers:{prior:'${order}'},extract:{order:'$.id'}}}
    ]},
    {request:{url:'https://shop.example/${order}',headers:{current:'${order}'}}}
  ]})});
  const call={use:'order',save:'purchase'};
  assert.throws(()=>expandFlows([call],root),/order.yaml: Missing parameter order/);
  const steps=expandFlows([{...call,with:{order:'seed'}}],root);
  assert.equal(steps[0].go,'https://shop.example/seed');
  assert.deepEqual(steps[1].steps[0].request,{url:'https://shop.example/seed',headers:{prior:'seed'},extract:{purchase:'$.id'}});
  assert.deepEqual(steps[2].request,{url:'https://shop.example/${purchase}',headers:{current:'${purchase}'}});
});

test('each branch sees its own writes, only common writes are guaranteed after the branch',t=>{
  const root=project(t,{'flows/split.yaml':JSON.stringify({steps:[
    {if:'${flag}',then:[{call:'shop.read',save:'order'},{ai:'Check ${order}'}],
      else:[{ai:'Check ${order}'},{call:'shop.default',save:'order'}]},
    {ai:'Confirm ${order}'}
  ]})});
  const call={use:'split',with:{flag:true}};
  assert.throws(()=>expandFlows([call],root),/Missing parameter order/);
  const [branch,last]=expandFlows([{...call,with:{flag:true,order:'before'}}],root);
  assert.equal(branch.then[1].ai,'Check ${order}');
  assert.equal(branch.else[0].ai,'Check before');
  assert.equal(last.ai,'Confirm ${order}');
});

test('partial writes require a runtime fallback, including possibly empty loops',t=>{
  for(const control of [
    {if:'${user.id}',then:[{call:'shop.read',save:'order'}]},
    {'for-each':'${user.cart}',do:[{call:'shop.read',save:'order'}]},
    {repeat:0,steps:[{call:'shop.read',save:'order'}]}
  ]){
    const root=project(t,{'flows/maybe.yaml':JSON.stringify({outputs:['order'],steps:[control,{go:'https://shop.example/${order}'}]})});
    const call={use:'maybe',save:'purchase'};
    assert.throws(()=>expandFlows([call],root),/Missing parameter order/);
    const replay=expandFlows([{...call,with:{order:'${purchase}'}}],root);
    assert.equal(replay[1].go,'https://shop.example/${purchase}');
    if(control.repeat!==0)assert.throws(()=>expandFlows([{...call,with:{order:'PRIVATE'}}],root),
      e=>/conditional write.*order.*\$\{purchase\}/i.test(e.message)&&!e.message.includes('PRIVATE'));
  }
});

test('loop item and index shadow inputs only inside the loop, and repeated reads can see prior writes',t=>{
  const root=project(t,{'flows/items.yaml':JSON.stringify({steps:[
    {'for-each':['a','b'],index:'i',steps:[{ai:'Check ${item} at ${i}'}]},
    {ai:'Check ${item}'},
    {repeat:2,do:[{request:{url:'https://shop.example/${last}',extract:{last:'$.id'}}}]}
  ]})});
  const call={use:'items',with:{item:'outside'}};
  assert.throws(()=>expandFlows([call],root),/Missing parameter last/);
  assert.throws(()=>expandFlows([{...call,with:{...call.with,last:'old'}}],root),/conditional write.*last/i);
  const steps=expandFlows([{...call,with:{...call.with,last:'${last}'}}],root);
  assert.equal(steps[0].steps[0].ai,'Check ${item} at ${i}');
  assert.equal(steps[1].ai,'Check outside');
  assert.equal(steps[2].do[0].request.url,'https://shop.example/${last}');
});

test('executing a flow keeps the caller fallback on a skipped branch and the saved value on a taken one',async t=>{
  const root=project(t,{
    'flows/choose.yaml':JSON.stringify({outputs:['value'],steps:[
      {if:'${take}',then:[{increment:{name:'shared.total',by:1},save:'value'}]},
      {assert:{actual:'${value}',equals:'${expected}'},label:'chosen'}
    ]}),
    'test.yaml':JSON.stringify({variables:{result:42},scenarios:{shop:{steps:[
      {use:'choose',save:'result',with:{take:false,value:'${result}',expected:42}},
      {use:'choose',save:'result',with:{take:true,value:'${result}',expected:1}}
    ]}}})
  });
  const samples=[];
  const result=await executeProject(readProject(join(root,'test.yaml')),{directory:join(root,'results'),signal:t.signal,sample:s=>samples.push(s)});
  assert.equal(result.completed,1);
  assert.deepEqual(samples.filter(s=>s.stepLabel==='chosen').map(s=>s.outcome),['passed','passed']);
});
