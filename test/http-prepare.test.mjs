// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {prepareRequest} from '../dist/journey/http-prepare.js';
import {parseRequest,request} from '../dist/journey/http.js';
import {headerLayers} from '../dist/journey/header-rules.js';
import {assign,interpolate} from '../dist/journey/variables.js';

// What a run does with a resolved step: the same request, or the same error.
function outcome(work){
  try {return {spec:parseRequest(work())};}
  catch(error){return {error:{name:error.name,message:error.message}};}
}
const same=(template,scopes)=>{
  const prepared=prepareRequest(template);
  for(const scope of scopes)
    assert.deepStrictEqual(outcome(()=>prepared.resolve(scope)),outcome(()=>interpolate(template,scope)),JSON.stringify([template,scope]));
};
// The first scope prepares the step. The others change value, type and presence.
const scopes=[{v:'first'},{v:'second'},{v:7},{v:''},{v:true},{v:null},{v:NaN},{v:Infinity},{v:{a:1}},{v:[1]},{},{v:'last'}];

const options={
  url:{url:'http://h/${v}'},'exact url':{url:'${v}'},
  header:{url:'http://h/',headers:{a:'${v}',b:'fixed'}},
  'exact header':{url:'http://h/',headers:{a:'x ${v} y'}},
  params:{url:'http://h/',params:{a:'${v}',b:1}},'query pairs':{url:'http://h/',query:[['a','${v}'],['a','2']]},
  'pair name':{url:'http://h/',query:[['${v}','1']]},
  form:{url:'http://h/',method:'POST',form:{a:'${v}'}},
  bearer:{url:'http://h/',auth:{bearer:'${v}'}},basic:{url:'http://h/',auth:{username:'u',password:'${v}'}},
  body:{url:'http://h/',method:'POST',body:'${v}'},
  json:{url:'http://h/',method:'POST',json:{a:['${v}',{b:'${v}'}],c:'fixed'}},'json root':{url:'http://h/',method:'POST',json:'${v}'},
  multipart:{url:'http://h/',method:'POST',multipart:{f:{filename:'f',content:'${v}'}}},
  'multipart value':{url:'http://h/',method:'POST',multipart:{f:'${v}'}},
  method:{url:'http://h/',method:'${v}'},label:{url:'http://h/',label:'${v}'},timeout:{url:'http://h/',timeout:'${v}'},
  status:{url:'http://h/',status:'${v}'},sign:{url:'http://h/',sign:{secret:'${v}'}},
  assert:{url:'http://h/',assert:{contains:'${v}'}},extract:{url:'http://h/',extract:{a:'$.${v}'}},
  retry:{url:'http://h/',retry:{attempts:2,delayMs:1,statuses:[503]},body:'${v}'},
  escaped:{url:'http://h/$${v}',headers:{a:'$${v}'}},
  fixed:{url:'http://h/',headers:{a:'1'},extract:{a:'$.a'},assert:{contains:'x'},status:200},
  'fixed invalid':{url:'http://h/',nope:1},'templated invalid':{url:'http://h/${v}',nope:1},
  'bad key':{url:'http://h/',headers:{constructor:'x'}},
};
for(const [name,template] of Object.entries(options))test('prepared and full parsing agree: '+name,()=>{
  same(template,scopes);
  // Another first value fixes other types.
  same(structuredClone(template),[{v:7},...scopes]);
});

test('a fixed step is parsed once and a templated step never shares values between users',()=>{
  const fixed=prepareRequest({url:'http://h/'});
  assert.equal(fixed.resolve({}),fixed.resolve({}));
  assert.equal(parseRequest(fixed.resolve({})),fixed.resolve({}));
  const step={url:'http://h/${v}',method:'POST',json:{a:['${v}'],keep:{b:1}},headers:{h:'${v}'}};
  const prepared=prepareRequest(step);
  const one=prepared.resolve({v:'one'}),two=prepared.resolve({v:'two'}),three=prepared.resolve({v:'three'});
  assert.equal(parseRequest(two),two,'a later result needs no second parse');
  assert.deepStrictEqual([one.url,one.json.a[0],one.headers.h],['http://h/one','one','one']);
  assert.deepStrictEqual([two.url,two.json.a[0],two.headers.h],['http://h/two','two','two']);
  assert.deepStrictEqual([three.url,three.json.a[0]],['http://h/three','three']);
  assert.equal(step.url,'http://h/${v}');
});

test('two users whose requests overlap see only their own values',async t=>{
  const server=createServer((req,res)=>{
    let body='';
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>setTimeout(()=>res.end(req.url+' '+req.headers['x-user']+' '+body),req.url==='/slow'?100:0));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const prepared=prepareRequest({url:origin+'/${path}',method:'POST',json:{user:'${path}'},headers:{'x-user':'${path}'}});
  const send=path=>request(prepared.resolve({path}),{signal:new AbortController().signal,cookies:new Map()});
  await send('warm');
  const [slow,fast]=await Promise.all([send('slow'),send('fast')]);
  assert.equal(slow.body,'/slow slow {"user":"slow"}');
  assert.equal(fast.body,'/fast fast {"user":"fast"}');
});

test('header layers without templates are built once, templated ones every time',()=>{
  const plain={a:'1'},templated={b:'${v}'},rule=['http://h',{c:'2'}];
  let v='x';
  const resolve=value=>interpolate(value,{v});
  const first=headerLayers([plain,templated],[[rule]],resolve);
  v='y';
  const second=headerLayers([plain,templated],[[rule]],resolve);
  assert.equal(second[0],first[0]);
  assert.equal(second[1],first[1]);
  assert.equal(first[2].headers.b,'x');
  assert.equal(second[2].headers.b,'y');
  assert.throws(()=>headerLayers([{constructor:'x'}],[[]],resolve),/Invalid variable name/);
});

test('objects are still copied out of and into variables',()=>{
  const scope={a:{list:[1]}};
  const read=interpolate('${a}',scope);
  assert.notEqual(read,scope.a);
  assert.deepStrictEqual(read,scope.a);
  const value={n:1};
  assign(scope,'b',value);
  assert.notEqual(scope.b,value);
  assert.throws(()=>assign(scope,'c',()=>1),{name:'DataCloneError'});
});
