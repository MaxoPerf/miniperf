// tier: unit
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
  assert.deepEqual(discovery.candidates,[{id,producer:'read',path:'$.book.id',consumer:'add',parameter:'item',ambiguous:false,evidence:discovery.candidates[0].evidence,alternatives:[]}]);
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
  assert.deepEqual(candidates[0],{id:candidates[0].id,producer:'step-1',path:'$.sku',consumer:'step-3',parameter:'extra',ambiguous:false,evidence:candidates[0].evidence,alternatives:[]});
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
    id:result.candidates[0]?.id,producer:'read',path:'header:x-order-id',consumer:'add',parameter:'item',ambiguous:false,evidence:result.candidates[0].evidence,alternatives:[],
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

const redirect=status=>({...read,request:{...read.request,status}});
const redirectPlan=plan([redirect(303),add]);
function redirectVisit(value,location='/done?orderId='+encodeURIComponent(value),status=303) {
  return [
    {...row(redirect(status)),responseHeaders:{Location:location}},
    row(add,'','&item='+encodeURIComponent(value)),
  ];
}

test('redirect discovery preserves old recording digests and emits only the case-sensitive query selector',()=>{
  const visits=['red','blue'].map(v=>redirectVisit(v));
  const result=discoverApiCorrelation(redirectPlan,visits);
  assert.equal(result.digest,'161cf949f6e8a9aa0f1db0bc9497aebaab06a8904c45c074acd21d1e4099a23c');
  assert.deepEqual(result.candidates,[{
    id:result.candidates[0]?.id,producer:'read',path:'location:orderId',consumer:'add',parameter:'item',ambiguous:false,evidence:result.candidates[0].evidence,alternatives:[],
  }]);
  assert.match(result.candidates[0].id,/^c-[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(result),/books\.test|done|red|blue/);
  visits[0][0].responseHeaders={location:'/done?orderId=red'};
  assert.deepEqual(discoverApiCorrelation(redirectPlan,visits),result);
  visits[0][0].responseHeaders.location+='&token=privateCanary';
  const changed=discoverApiCorrelation(redirectPlan,visits);
  assert.notEqual(changed.digest,result.digest);
  assert.deepEqual(changed.candidates,result.candidates);
  assert.doesNotMatch(JSON.stringify(changed),/privateCanary/);
});

test('same-origin Location matches decoded values exactly once on explicitly reviewed redirect statuses',()=>{
  for(const status of [301,302,303,307,308]){
    const visits=[
      redirectVisit('A+&= %','/done?orderId=A%2B%26%3D+%25',status),
      redirectVisit('B%2B','https://BOOKS.test:443/done?orderId=B%252B',status),
      redirectVisit('C=1','?orderId=C=1',status),
    ];
    const result=discoverApiCorrelation(plan([redirect(status),add]),visits);
    assert.deepEqual(result.candidates.map(c=>c.path),['location:orderId']);
    assert.doesNotMatch(JSON.stringify(result),/A%2B|B%25|C=1|done/);
  }
  for(const status of [200,201,300,304]){
    const visits=['red','blue'].map(v=>redirectVisit(v,undefined,status));
    assert.deepEqual(discoverApiCorrelation(plan([redirect(status),add]),visits).candidates,[]);
  }
});

test('invalid, foreign, missing or unstable redirect values cannot produce a rule',()=>{
  const first=redirectVisit('first');
  for(const location of [
    '//books.test/?orderId=A','/done?orderId=A&ORDERID=B','/done?orderId=A&extra=%GG',
    '/done?orderId=A&extra=%FF','https://other.invalid/?orderId=A','/done?OrderId=A',
    '/done?orderId=A#more','/done?orderId=A,X','/done?orderId=%2541','/done?orderId=B','/done',
  ]){
    const visits=[first,redirectVisit('A',location)];
    assert.deepEqual(discoverApiCorrelation(redirectPlan,visits).candidates,[]);
  }
  assert.deepEqual(discoverApiCorrelation(redirectPlan,[first,first]).candidates,[]);
  const visits=[first,redirectVisit('second')];
  const other='https://other.test';
  const foreign=visits.map(([a,b])=>[a,{...b,url:b.url.replace(base,other)}]);
  assert.deepEqual(discoverApiCorrelation(redirectPlan.replace(base+'/cart',other+'/cart'),foreign).candidates,[]);
  visits[1][0].responseHeaders.location='/done?orderId=second';
  assert.throws(()=>discoverApiCorrelation(redirectPlan,visits),/Duplicate API correlation response header/);
});

test('matching JSON, header and redirect candidates stay distinct and ambiguous',()=>{
  const visits=['red','blue'].map(v=>{
    const visit=redirectVisit(v);
    visit[0].body=JSON.stringify({order:v});
    visit[0].responseHeaders['X-Order-Id']=v;
    return visit;
  });
  const result=discoverApiCorrelation(redirectPlan,visits);
  assert.deepEqual(result.candidates.map(c=>c.path),['$.order','header:x-order-id','location:orderId']);
  assert.ok(result.candidates.every(c=>c.ambiguous));
  assert.equal(new Set(result.candidates.map(c=>c.id)).size,3);
});

test('redirect discovery suppresses private names, values and echoes in metadata across sources',()=>{
  const safe=['red','blue'].map(v=>redirectVisit(v,'/done?token=location&orderId='+v));
  assert.deepEqual(discoverApiCorrelation(redirectPlan,safe).candidates.map(c=>c.path),['location:orderId']);
  const secret='HiddenCanary';
  for(const prefix of ['/done?', 'https://other.invalid/?', '/done?bad=%GG&']){
    const visits=['red','blue'].map(v=>{
      const visit=redirectVisit(v,prefix+'token=Bearer+%48iddenCanary&'+secret+'='+v);
      visit[0].body=JSON.stringify({['sku_'+secret]:v});
      visit[0].responseHeaders['X-'+secret+'-Id']=v;
      return visit;
    });
    const result=discoverApiCorrelation(redirectPlan,visits);
    assert.deepEqual(result.candidates,[]);
    assert.doesNotMatch(JSON.stringify(result),/HiddenCanary/i);
  }
  for(const key of ['token','auth','constructor','apiKey','orderId']){
    const visits=['red','blue'].map(v=>{
      const visit=redirectVisit(v,'/done?'+key+'='+v+'&copy='+v);
      if(key==='orderId')visit[0].body=JSON.stringify({password:v});
      else visit[0].body=JSON.stringify({order:v});
      return visit;
    });
    assert.deepEqual(discoverApiCorrelation(redirectPlan,visits).candidates,[]);
  }
  for(const prefix of ['Bearer ','${env.FIRST}','alice@example.org']){
    const visits=['a','b'].map(v=>redirectVisit(prefix+v));
    assert.deepEqual(discoverApiCorrelation(redirectPlan,visits).candidates,[]);
  }
});

const formType='application/x-www-form-urlencoded',textType='text/plain';
function bodyVisit(type,value,body='orderId='+value) {
  return [
    {...row(read,body),responseHeaders:{'Content-Type':type}},
    row(add,'','&item='+encodeURIComponent(value)),
  ];
}

test('explicit form and text body discovery preserves recording digests and case-sensitive selectors',()=>{
  for(const [type,format,digest] of [
    [formType,'form','eee9fc86d98f89ad6eacd2b56b06bd656bbc8826eec2a36079335674244595b4'],
    [textType,'text','8f27e2d8cf786b6d670ba52567da9c026d990e1821cce8ee61b6c615bd57f167'],
  ]){
    const visits=['red','blue'].map(v=>bodyVisit(type,v));
    const review=discoverApiCorrelation(yaml,visits);
    assert.equal(review.digest,digest);
    assert.deepEqual(review.candidates,[{
      id:review.candidates[0]?.id,producer:'read',path:format+':orderId',consumer:'add',parameter:'item',ambiguous:false,evidence:review.candidates[0].evidence,alternatives:[],
    }]);
    assert.doesNotMatch(JSON.stringify(review),/red|blue|books\.test/);
    visits[0][0].responseHeaders={'content-type':'\t'+type.toUpperCase()+' ; charset=utf-8'};
    assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates,review.candidates);
    visits[0][0].body='OrderId=red';
    assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates,[]);
  }
});

test('plain text JSON recordings retain JSON selectors, digests and malformed JSON rejection',()=>{
  const visits=['red','blue'].map(v=>bodyVisit(textType,v,JSON.stringify({order:v})));
  const review=discoverApiCorrelation(yaml,visits);
  assert.equal(review.digest,'cba9cd9244a71b179c885f2034f763e96e02a1c631bc7729898ed8e2753fd109');
  assert.deepEqual(review.candidates.map(c=>c.path),['$.order']);
  visits[0][0].body='{"order":"PRIVATE"';
  assert.throws(()=>discoverApiCorrelation(yaml,visits),/Invalid API correlation JSON/);
});

test('form discovery decodes once while text keeps literal characters, whitespace and extra equals signs',()=>{
  for(const [type,path,value,body] of [
    [formType,'form:orderId','A+&= %','orderId=A%2B%26%3D+%25&sku=red'],
    [formType,'form:orderId','a%20=b','orderId=a%2520=b'],
    [textType,'text:orderId',' A+&= % ','orderId= A+&= % \r\nsku=red\n'],
    [textType,'text:orderId','a%20=b','sku=red\norderId=a%20=b'],
  ]){
    const visits=[bodyVisit(type,value,body),bodyVisit(type,'blue')];
    assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates.map(c=>c.path),[path]);
  }
});

test('body discovery never infers a format or accepts a partial or mixed match',()=>{
  for(const type of [formType,textType]){
    const first=bodyVisit(type,'red');
    const invalid=type===formType?['&bad=%FF','&bad=%GG','&ORDERID=blue','&empty=','&a=b c']:
      ['\n\n','\r','\nORDERID=blue','\nempty=','\na=é'];
    for(const suffix of invalid){
      assert.deepEqual(discoverApiCorrelation(yaml,[first,bodyVisit(type,'blue','orderId=blue'+suffix)]).candidates,[]);
    }
    for(const other of [{},{'Content-Type':'application/json'},{'Content-Type':type+', '+type},
      {'Content-Type':type===formType?textType:formType}]){
      const second=bodyVisit(type,'blue');
      second[0].responseHeaders=other;
      assert.deepEqual(discoverApiCorrelation(yaml,[first,second]).candidates,[]);
    }
    const visits=['red','blue'].map(v=>bodyVisit(type,v));
    for(const [r] of visits)r.responseHeaders['X-Order-Id']=r.body.slice('orderId='.length);
    const review=discoverApiCorrelation(yaml,visits);
    assert.equal(review.candidates.length,2);
    assert.ok(review.candidates.every(c=>c.ambiguous));
  }
});

test('form and text private fields mask echoes in body and header selectors even on malformed input',()=>{
  for(const [type,separator,credential,bad] of [
    [formType,'&','Bearer+%48iddenCanary','broken=%FF'],
    [textType,'\n','Bearer HiddenCanary','broken'],
  ]){
    for(const suffix of ['',separator+bad]){
      const visits=['red','blue'].map(v=>{
        const visit=bodyVisit(type,v,'password='+credential+(suffix || separator+'sku_HiddenCanary='+v));
        visit[0].responseHeaders['X-HiddenCanary-Id']=v;
        return visit;
      });
      const result=discoverApiCorrelation(yaml,visits);
      assert.deepEqual(result.candidates,[]);
      assert.doesNotMatch(JSON.stringify(result),/hiddencanary/i);
    }
    const ambiguous=['red','blue'].map(v=>{
      const visit=bodyVisit(type+', '+type,v,'password='+credential);
      visit[0].responseHeaders['X-HiddenCanary-Id']=v;
      return visit;
    });
    assert.deepEqual(discoverApiCorrelation(yaml,ambiguous).candidates,[]);
    for(const key of ['token','auth','constructor','apiKey']){
      const visits=['red','blue'].map(v=>bodyVisit(type,v,key+'='+v+separator+'copy='+v));
      assert.deepEqual(discoverApiCorrelation(yaml,visits).candidates,[]);
    }
  }
});
