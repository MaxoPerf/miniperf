// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localPredicate,validatePredicate,evaluatePredicate} from '../dist/journey/predicate.js';
const signal=new AbortController().signal;
const req={domain:'http',question:'Is the order confirmed?',guidance:['Compare the JSON field $.status to the string confirmed.'],mode:'compiled',signal};
const evidence=body=>({domain:'http',observationId:'1',fresh:true,complete:true,redacted:false,status:202,body});
test('one explicit rule reads each new 202 response',()=>{
 const rule=localPredicate(req);
 assert.equal(evaluatePredicate(rule,evidence('{"status":"confirmed"}'),'1'),true);
 assert.equal(evaluatePredicate(rule,evidence('{"status":"pending"}'),'1'),false);
 for(const body of ['{}','{"status":true}','{"status":"confirmed","status":"pending"}','{"status":']) assert.throws(()=>evaluatePredicate(rule,evidence(body),'1'));
 for(const key of ['fresh','complete','redacted']) assert.throws(()=>evaluatePredicate(rule,{...evidence('{"status":"confirmed"}'),[key]:key==='redacted'},'1'));
 assert.throws(()=>evaluatePredicate(rule,evidence('{"status":"confirmed"}'),'2'));
});
test('the length of a list is its number of entries',()=>{
 const count=(body,equals=2)=>evaluatePredicate({version:1,domain:'http',cases:[{test:{kind:'json',path:'$.items.length',equals},value:true}]},evidence(body),'1');
 assert.equal(count('{"items":[1,2]}'),true);
 assert.equal(count('{"items":[1,2,3]}'),false);
 assert.equal(count('{"items":{"length":2}}'),true);
 assert.throws(()=>count('{"items":"ab"}'));
});
test('binding rejects unsafe paths, unknown labels and executable or constant rules',()=>{
 const invalid=[{version:1,domain:'http',cases:[{test:{kind:'json',path:'$.__proto__.x',equals:'x'},value:true}]}, {version:1,domain:'http',cases:[{test:{kind:'code',source:'true'},value:true}]}, {version:1,domain:'http',cases:[{test:{kind:'status',equals:202},value:false}]}];
 for(const rule of invalid)assert.throws(()=>validatePredicate(rule,req));
 assert.throws(()=>validatePredicate({version:1,domain:'http',cases:[{test:{kind:'status',equals:202},value:'other'},{test:{kind:'status',equals:404},value:'pending'}]}, {...req,labels:['confirmed','pending']}));
});
test('visible roles classify equal-price pages with exact labels',()=>{
 const request={domain:'browser',question:'Availability?',guidance:[],labels:['available','sold_out'],mode:'compiled',signal};
 const rule=validatePredicate({version:1,domain:'browser',cases:[{test:{kind:'element',role:'button',name:'Buy'},value:'available'},{test:{kind:'element',role:'text',name:'Sold out'},value:'sold_out'}]},request);
 const page=elements=>({domain:'browser',observationId:'1',fresh:true,complete:true,redacted:false,body:'$10',elements});
 assert.equal(evaluatePredicate(rule,page([{role:'button',name:'Buy'}]),'1'),'available');
 assert.equal(evaluatePredicate(rule,page([{role:'text',name:'Sold out'}]),'1'),'sold_out');
 assert.throws(()=>evaluatePredicate(rule,page([]),'1'));
 assert.throws(()=>evaluatePredicate(rule,page([{role:'button',name:'Buy'},{role:'text',name:'Sold out'}]),'1'));
});

test('provider translation validates replies and permits abstention only in auto',async()=>{
 const {createServer}=await import('node:http');
 const {createProvider}=await import('../dist/journey/provider.js');
 let response={predicate:{version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]}};
 let raw, schema;
 const server=createServer((request,reply)=>{let body='';request.on('data',chunk=>body+=chunk);request.on('end',()=>{schema=JSON.parse(body).response_format?.json_schema?.schema;reply.setHeader('content-type','application/json');reply.end(JSON.stringify({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:raw??JSON.stringify(response)}}]}));});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  const provider=createProvider({provider:'local',model:'test',endpoint:`http://127.0.0.1:${server.address().port}/v1`,signal});
  const input={...req,guidance:[],mode:'compiled'};
  assert.equal((await provider.compilePredicate(input)).kind,'compiled');
  assert.ok(schema);
  assert.doesNotMatch(JSON.stringify(schema), /\"oneOf\"/);
  raw='{\"predicate\":null,\"predicate\":null}';
  await assert.rejects(provider.compilePredicate(input));
  raw=undefined;
  response={predicate:null};
  assert.equal((await provider.compilePredicate({...input,mode:'auto'})).kind,'needs-runtime');
  await assert.rejects(provider.compilePredicate(input));
  response={predicate:{version:1,domain:'http',cases:[{test:{kind:'json',path:'$.__proto__.x',equals:'x'},value:true}]}};
  await assert.rejects(provider.compilePredicate(input));
 } finally {await new Promise(resolve=>server.close(resolve));}
});

test('selectors enforce container type and evidence flags are explicit',()=>{
 const rule=path=>validatePredicate({version:1,domain:'http',cases:[{test:{kind:'json',path,equals:0},value:true}]},req);
 assert.equal(evaluatePredicate(rule('$.items.length'),evidence('{"items":[]}'),'1'),true);
 assert.throws(()=>evaluatePredicate(rule('$.items[0]'),evidence('{"items":{"0":0}}'),'1'));
 assert.equal(evaluatePredicate(rule('$.items[0]'),evidence('{"items":[0]}'),'1'),true);
 for(const field of ['fresh','complete','redacted']) for(const value of [undefined,1,'false']) assert.throws(()=>evaluatePredicate(rule('$.items[0]'),{...evidence('{"items":[0]}'),[field]:value},'1'));
 const status=validatePredicate({version:1,domain:'http',cases:[{test:{kind:'status',equals:202},value:true}]},req);
 for(const value of [99,600,NaN]) assert.throws(()=>evaluatePredicate(status,{...evidence(''),status:value},'1'));
});
