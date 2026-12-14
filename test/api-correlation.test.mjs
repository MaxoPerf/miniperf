import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stringify} from 'yaml';
import {discoverApiCorrelation} from '../dist/journey/api-correlation.js';

const base='https://books.test';
const plan=(steps)=>stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps}}});
const read={id:'read',request:{url:base+'/books',status:200}};
const add={id:'add',request:{url:base+'/cart?quantity=2',status:201,method:'POST'}};
const yaml=plan([read,add]);
const row=(step,body='',query='')=>({id:step.id,url:step.request.url+query,status:step.request.status,body});
const recording=(value,body={book:{id:value}},parameter='item')=>[
  row(read,JSON.stringify(body)),row(add,'{}','&'+parameter+'='+encodeURIComponent(value))
];
const recordings=[recording('red & +'),recording('blue 🦉')];

test('discovery binds source and all ordered observations without disclosing any values',()=>{
  const discovery=discoverApiCorrelation(yaml,recordings);
  assert.equal(discovery.version,1);
  assert.match(discovery.digest,/^[0-9a-f]{64}$/);
  assert.equal(discovery.candidates.length,1);
  const [{id}]=discovery.candidates;
  assert.match(id,/^c-[0-9a-f]{64}$/);
  assert.deepEqual(discovery.candidates,[{id,producer:'read',path:'$.book.id',consumer:'add',parameter:'item',ambiguous:false}]);
  assert.doesNotMatch(JSON.stringify(discovery),/red |blue|quantity|books\.test/);
  const reordered=recordings.map(rows=>rows.map(({body,url,id,status})=>({status,id,body,url})));
  assert.deepEqual(discoverApiCorrelation(yaml,reordered),discovery);
  assert.notEqual(discoverApiCorrelation(yaml+'# edited\n',recordings).digest,discovery.digest);
  const changed=structuredClone(recordings);
  changed[1][1].body='{"unrelated":true}';
  assert.notEqual(discoverApiCorrelation(yaml,changed).digest,discovery.digest);
  assert.deepEqual(discoverApiCorrelation(yaml,changed).candidates,discovery.candidates);
  assert.notEqual(discoverApiCorrelation(yaml,[...recordings].reverse()).digest,discovery.digest);
});

test('only earlier same-origin matches that rotate and agree in every recording qualify',()=>{
  const wrong=recording('one',{book:{id:'two'}});
  for(const rows of [[recordings[0],recordings[0]],[...recordings,wrong],[...recordings,recording('three',{})],
    [...recordings,recording('three',undefined,'other')],[recording('a',{book:[{id:'a'}]}),recording('b',{book:[null,{id:'b'}]})]]){
    assert.deepEqual(discoverApiCorrelation(yaml,rows).candidates,[]);
  }
  const other={...add,request:{...add.request,url:'https://other.test/cart?quantity=2'}};
  const foreign=recordings.map(([r,a])=>[r,{...a,url:a.url.replace(base,'https://other.test')}]);
  assert.deepEqual(discoverApiCorrelation(plan([read,other]),foreign).candidates,[]);
  assert.deepEqual(discoverApiCorrelation(plan([add,read]),recordings.map(([r,a])=>[a,r])).candidates,[]);
});

test('all plausible paths to one parameter stay ambiguous while other parameters stay independent',()=>{
  const lookup={id:'lookup',request:{url:base+'/lookup',status:200}};
  const runs=['one','two'].map(value=>[
    row(read,JSON.stringify({id:value,other:value,sku:value+'-sku'})),
    row(lookup,JSON.stringify({id:value})),
    row(add,'','&item='+value+'&sku='+value+'-sku')
  ]);
  const {candidates}=discoverApiCorrelation(plan([read,lookup,add]),runs);
  assert.equal(new Set(candidates.map(c=>c.id)).size,4);
  assert.deepEqual(candidates.filter(c=>c.ambiguous).map(c=>[c.producer,c.path]).sort(),
    [['lookup','$.id'],['read','$.id'],['read','$.other']]);
  assert.deepEqual(candidates.filter(c=>!c.ambiguous).map(c=>c.parameter),['sku']);
});

test('skip sensitive keys, echoed secrets, variables, unsafe paths and credential-shaped values',()=>{
  for(const rows of [
    ['one','two'].map(v=>recording(v,{nested:{password:v},copy:v})),
    ['one','two'].map(v=>recording(v,{accessToken:{id:v},copy:v})),
    ['one','two'].map(v=>recording(v,{constructor:{id:v},'a.b':v})),
    ['one','two'].map(v=>recording(v,{id:v},'password')),
    ['${env.FIRST}','${env.SECOND}'].map(v=>recording(v)),
    ['alice@example.org','bob@example.org'].map(v=>recording(v)),
    ['Bearer abc','Bearer xyz'].map(v=>recording(v)),
  ])assert.deepEqual(discoverApiCorrelation(yaml,rows).candidates,[]);
});

test('reject malformed or mismatched recordings without printing private inputs or invoking getters',()=>{
  const [first,second]=recordings;
  const fail=rows=>assert.throws(()=>discoverApiCorrelation(yaml,rows),e=>!e.message.includes('PRIVATE'));
  for(const rows of [null,[],[first],[first,[]],[first,[...second].reverse()],Array(2),Array(100).fill(first)])fail(rows);
  for(const changes of [{id:'PRIVATE'},{status:500},{body:null},{extra:'PRIVATE'},{body:'{"x":"PRIVATE"'},
    {body:'{"x":"PRIVATE","\\u0078":"duplicate"}'},{body:'x'.repeat(65537)},
    {url:base+'/books?x=%ZZ'},{url:base+'/books#PRIVATE'},{url:base+'/books?x=1&x=2'},
    {url:'https://u:PRIVATE@books.test/books'},{url:base+'/other'},{url:'https://other.test/books'}]){
    fail([first,[{...second[0],...changes},second[1]]]);
  }
  fail([first,[second[0],{...second[1],url:base+'/cart?quantity=3'}]]);
  let invoked=false;
  fail([first,[{...second[0],get body(){invoked=true;return '{}';}},second[1]]]);
  assert.equal(invoked,false);
  assert.throws(()=>discoverApiCorrelation('version: 1\nPRIVATE: 1',recordings),e=>!e.message.includes('PRIVATE'));
});

test('honors explicit extract/query, implicit IDs and original URL parameters',()=>{
  const steps=[
    {request:{...read.request,extract:{known:'$.book.id'}}},
    {mode:'runtime',ai:'Check the book is available'},
    {request:{...add.request,query:{item:'${known}'}}}
  ];
  const rows=recordings.map(([r,a],i)=>[
    {...r,id:'step-1',body:JSON.stringify({...JSON.parse(r.body),sku:'prod'+i})},
    {...a,id:'step-3',url:a.url+'&extra=prod'+i}
  ]);
  const {candidates}=discoverApiCorrelation(plan(steps),rows);
  assert.equal(candidates.length,1);
  assert.deepEqual(candidates[0],{id:candidates[0].id,producer:'step-1',path:'$.sku',consumer:'step-3',parameter:'extra',ambiguous:false});
});

test('reject candidate explosion, malformed arrays and deep JSON without truncation',()=>{
  const fanout=['a','b'].map(value=>recording(value,Object.fromEntries(
    Array.from({length:129},(_,i)=>['book'+i,value])
  )));
  assert.throws(()=>discoverApiCorrelation(yaml,fanout),/Too many API correlation candidates/);
  const deep=structuredClone(recordings);
  deep[1][0].body='['.repeat(17)+'0'+']'.repeat(17);
  assert.throws(()=>discoverApiCorrelation(yaml,deep),/inspection limits/);
  let called=false;
  const proxy=new Proxy(recordings,{get(){called=true;}});
  assert.throws(()=>discoverApiCorrelation(yaml,proxy));
  assert.equal(called,false);
});

test('reject credential fragments hidden in public metadata or echoed as part of a value',()=>{
  const sensitive='privateIdentity987';
  const runs=['red','blue'].map(v=>recording(v,{nested:{password:sensitive},['id_'+sensitive]:v}));
  const copies=['red','blue'].map(v=>recording(v+sensitive,{key:sensitive,id:v+sensitive}));
  for(const rows of [runs,copies]){
    const result=discoverApiCorrelation(yaml,rows);
    assert.ok(!JSON.stringify(result).includes(sensitive));
    assert.deepEqual(result.candidates,[]);
  }
});

test('indexed candidates follow the same array positions across visits, including root arrays',()=>{
  const values=['rotating-one','rotating-two'];
  for(const [path,body] of [
    ['$.orders[0].id',v=>({orders:[{id:v}]})],
    ['$[1][0].sku',v=>[false,[{sku:v}]]],
    ['$[10]',v=>[...Array(10).fill(null),v]],
    ['$.matrix[0].items[1]',v=>({matrix:[{items:[null,v]}]})],
    ['$'+'[0]'.repeat(16),v=>Array.from({length:16}).reduce(value=>[value],v)],
  ]){
    const visits=values.map(v=>recording(v,body(v)));
    const result=discoverApiCorrelation(yaml,visits);
    assert.deepEqual(result.candidates.map(c=>[c.producer,c.path,c.consumer,c.parameter,c.ambiguous]),
      [['read',path,'add','item',false]]);
    assert.doesNotMatch(JSON.stringify(result),/rotating-/);
    assert.deepEqual(discoverApiCorrelation(yaml,visits),result);
  }
  for(const visits of [
    [recording('one',['one']),recording('two',[])],
    [recording('one',['one']),recording('two',{'0':'two'})],
    [recording('one',['one']),recording('two',['two']),recording('three',['wrong'])],
    [recording('1',[1]),recording('2',[2])],
  ])assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates,[]);
});

test('indexed matches remain distinct, ordered and ambiguous across repeated values',()=>{
  const visits=['red','blue'].map(v=>recording(v,{id:v,items:[v,v,{sku:v}]}));
  const {candidates}=discoverApiCorrelation(yaml,visits);
  assert.deepEqual(candidates.map(c=>c.path),['$.id','$.items[0]','$.items[1]','$.items[2].sku']);
  assert.ok(candidates.every(c=>c.ambiguous));
  assert.equal(new Set(candidates.map(c=>c.id)).size,4);
  const fanout=['a','b'].map(v=>recording(v,Array(129).fill(v)));
  assert.throws(()=>discoverApiCorrelation(yaml,fanout),/Too many API correlation candidates/);
});

test('array traversal never revives hidden paths or discloses private echoes through metadata',()=>{
  const secret='privateIdentity987';
  for(const body of [
    v=>({password:[{id:v}]}),
    v=>({items:[{authorization:['Bearer '+v]},[v]]}),
    v=>[{password:secret},{['sku_'+secret]:v}],
    v=>[{['items[0]']:[v]}],
    v=>[{constructor:[{id:v}]}],
    v=>({apiKey:[[v]],items:[v]}),
    v=>[{password:[123456]},{id_123456:v}],
  ]){
    const result=discoverApiCorrelation(yaml,['one','two'].map(v=>recording(v,body(v))));
    assert.deepEqual(result.candidates,[]);
    assert.doesNotMatch(JSON.stringify(result),/privateIdentity987|id_123456/);
  }
  const project=plan([{...read,request:{...read.request,headers:{'X-Suite':secret}}},add]);
  const echoes=['one','two'].map(v=>recording(v,[[{[secret]:v}]]));
  assert.deepEqual(discoverApiCorrelation(project,echoes).candidates,[]);
});

function headerVisit(value,name='X-Order-Id',body='') {
  return [
    {...row(read,body),responseHeaders:{[name]:value}},
    row(add,'','&item='+encodeURIComponent(value)),
  ];
}

test('response headers correlate across casing and non-JSON responses without recording values in the review',()=>{
  const visits=[headerVisit('first+id','X-Order-ID'),headerVisit('second/id','x-order-id','Created')];
  const result=discoverApiCorrelation(yaml,visits);
  assert.deepEqual(result.candidates,[{
    id:result.candidates[0]?.id,producer:'read',path:'header:x-order-id',consumer:'add',parameter:'item',ambiguous:false,
  }]);
  assert.match(result.candidates[0].id,/^c-[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(result),/first|second|Created/);
  const changed=structuredClone(visits);
  changed[0][0].responseHeaders['Content-Type']='application/json';
  const review=discoverApiCorrelation(yaml,changed);
  assert.deepEqual(review.candidates,result.candidates);
  assert.notEqual(review.digest,result.digest);
  changed[0][0].responseHeaders={'content-type':'application/json','x-order-id':'first+id'};
  assert.deepEqual(discoverApiCorrelation(yaml,changed),review);
  assert.equal(discoverApiCorrelation(yaml,recordings).digest,'8a445cdeb03261c179273985683ab45d7380aeac528be4a2bab4af3bf969dcf9');
});

test('header and JSON matches stay ambiguous and require a rotating value from the same origin in every visit',()=>{
  const visits=['red','blue'].map(v=>headerVisit(v,'X-Order-Id',JSON.stringify({order:v})));
  const review=discoverApiCorrelation(yaml,visits);
  assert.deepEqual(review.candidates.map(c=>[c.path,c.ambiguous]),[['$.order',true],['header:x-order-id',true]]);
  const first=headerVisit('first');
  for(const other of [first,headerVisit('second','X-Book-Id'),recording('second',{})])
    assert.deepEqual(discoverApiCorrelation(yaml,[first,other]).candidates,[]);
  const elsewhere='https://other.test';
  const foreign=visits.map(([a,b])=>[a,{...b,url:b.url.replace(base,elsewhere)}]);
  assert.deepEqual(discoverApiCorrelation(yaml.replace(base+'/cart',elsewhere+'/cart'),foreign).candidates,[]);
  const bound=plan([
    {id:'read',request:{...read.request,extract:{known:'$.order'}}},
    {id:'add',request:{...add.request,query:{item:'${known}'}}},
  ]);
  assert.deepEqual(discoverApiCorrelation(bound,visits).candidates,[]);
});

test('private response header values cannot reappear in JSON, header names or other public headers',()=>{
  const secret='HiddenCanary';
  for(const name of ['Authorization','Set-Cookie','X-Order-Token','X-Other']){
    const visits=['red','blue'].map(v=>{
      const visit=headerVisit(v,'X-'+secret+'-Id',JSON.stringify({['sku_'+secret]:v}));
      visit[0].responseHeaders[name]=name==='Authorization'?'Bearer '+secret:
        name==='Set-Cookie'?'sid='+secret+'; Path=/':secret;
      return visit;
    });
    assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates,[]);
  }
  for(const name of ['X-Order-Token','X-Other','Authorization']){
    const visits=['red','blue'].map(v=>{
      const visit=headerVisit(v,'X-Order-Id',JSON.stringify({echo:v}));
      visit[0].responseHeaders[name]=v;
      return visit;
    });
    assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates,[]);
  }
});

test('response header mappings reject ambiguous, malformed and executable input without disclosing data',()=>{
  let called=false;
  const getter={get 'X-Order-Id'(){called=true;return 'PRIVATE';}};
  const proxy=new Proxy({},{ownKeys(){called=true;return [];}});
  const bad=(responseHeaders,body='')=>assert.throws(
    ()=>discoverApiCorrelation(yaml,[headerVisit('one'),[{...row(read,body),responseHeaders},row(add)]]),
    e=>!e.message.includes('PRIVATE'),
  );
  for(const headers of [
    null,undefined,'PRIVATE',[],new Map(),Object.create({}),getter,proxy,
    {'X-Order-Id':123},{'X-Order-Id':['PRIVATE']},{'X-Order-Id':'PRIVATE','x-order-id':'two'},
    {'Bad Name':'PRIVATE'},{'X-Order-Id':'PRIVATE\r\nX-Key: other'},{[Symbol('PRIVATE')]:'one'},
    Object.defineProperty({},'X-Order-Id',{value:'PRIVATE'}),
  ])bad(headers);
  for(const body of ['{"id":"PRIVATE"','{"id":"PRIVATE","id":"other"}'])
    bad({'X-Order-Id':'two'},body);
  assert.equal(called,false);
});

test('header discovery accepts 1–4096 visible ASCII characters excluding commas and screens private values',()=>{
  for(const length of [1,4096]){
    const visits=['a','b'].map(c=>headerVisit(c.repeat(length)));
    assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates.map(c=>c.path),['header:x-order-id']);
  }
  for(const value of ['', 'a,b','space here','a\tb','é','x'.repeat(4097),'a@example.org','${env.FIRST}']){
    const visits=[headerVisit('first'),headerVisit(value)];
    assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates,[]);
  }
});

test('recorded response headers count against per-response and aggregate inspection bounds',()=>{
  const visit=headerVisit('id');
  visit[0].responseHeaders=Object.fromEntries(Array.from({length:129},(_,i)=>['X-Test-'+i,'ok']));
  assert.throws(()=>discoverApiCorrelation(yaml,[visit,visit]),/recording/);
  visit[0].responseHeaders={'X-Order-Id':'a'.repeat(32768)};
  assert.throws(()=>discoverApiCorrelation(yaml,[visit,visit]),/recording/);
  const steps=Array.from({length:65},(_,i)=>({...read,request:{...read.request},id:'read'+i}));
  const full=steps.map(s=>({...row(s),responseHeaders:{'X-Long':'a'.repeat(32000)}}));
  assert.throws(()=>discoverApiCorrelation(plan(steps),[full,full]),/2 MiB/);
});
