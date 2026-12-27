// tier: unit
import {redactor} from '../dist/journey/page-look.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildEvidence,evidenceDigest,evidenceLimits,validEvidence,writtenLater} from '../dist/journey/question-evidence.js';
import {tapeEntry} from '../dist/journey/question-evidence-mask.js';
import {ruleHolds,validatePredicateRequest} from '../dist/journey/predicate.js';

const secrets=['proj-secret-9'];
const canaries=['hunter2-pw','proj-secret-9','session=abc123','Bearer tok-777','jane-field-value','tok-in-body'];
const sent=entry=>JSON.stringify(entry);
const call=(n,size=100,extra={})=>tapeEntry('steps['+n+']','http',secrets,{method:'get',url:'http://shop.test/orders/'+n},
  {status:200,headers:{'content-type':'application/json'},body:JSON.stringify({id:n,note:'x'.repeat(size)}),...extra});

// feature: stepActions/if
test('the tape holds no password, secret, cookie, authorization header or field value',()=>{
  const http=tapeEntry('steps[0]','http',secrets,{method:'post',url:'http://shop.test/login?token=tok-in-body',
    headers:{authorization:'Bearer tok-777',cookie:'session=abc123','x-api-key':'proj-secret-9','content-type':'application/json'},
    body:{user:'jane',password:'hunter2-pw',profile:{apiSecret:'proj-secret-9',name:'jane-field-value'}}},
  {status:200,headers:{'set-cookie':'session=abc123',etag:'W/"1"',date:'now','content-type':'application/json'},body:JSON.stringify({access_token:'tok-in-body',status:'ok'})});
  assert.equal(http.request.headers['content-type'],'application/json');
  assert.doesNotMatch(sent(http),/hunter2-pw|proj-secret-9|session=abc123|Bearer tok-777|tok-in-body|"set-cookie"|"etag"|"date"/);
  assert.match(http.response.body,/"status":"ok"/);
  const form=tapeEntry('steps[1]','http',secrets,{method:'post',url:'http://shop.test/pay',body:'user=jane&password=hunter2-pw&card=4242'},{status:200,body:'{}'});
  assert.doesNotMatch(sent(form),/hunter2-pw|4242/);
  const step=tapeEntry('steps[2]','browser',secrets,{method:'type',url:'',body:{action:'type',css:'#name',text:'jane-field-value'}});
  assert.doesNotMatch(sent(step),/jane-field-value/);
  const ws=tapeEntry('steps[3]','websocket',secrets,{method:'websocket',url:'ws://shop.test/live',body:{token:'tok-in-body'}},{status:1000,body:'{"password":"hunter2-pw","ok":true}'});
  assert.doesNotMatch(sent(ws),/hunter2-pw|tok-in-body/);
  assert.match(ws.response.body,/"ok":true/);
  assert.doesNotMatch(writtenLater([{request:{url:'http://shop.test/x',headers:{authorization:'Bearer tok-777'},json:{password:'hunter2-pw'}}}],redactor(secrets)).join(),/tok-777|hunter2-pw/);
  for(const canary of canaries)assert.doesNotMatch(sent([http,form,step,ws]),new RegExp(canary.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),canary);
});

// feature: stepActions/if
test('a tape has no timings or volatile headers, so a fixed target gives one digest',()=>{
  const visit=(date,etag,cookie)=>buildEvidence('Is it paid?',[call(1,10,{headers:{date,etag,'set-cookie':cookie,'content-type':'application/json'}}),call(2)],['{"go":"/x"}']);
  assert.equal(evidenceDigest(visit('a','"1"','s=1')),evidenceDigest(visit('b','"2"','s=2')));
  assert.notEqual(evidenceDigest(visit('a','"1"','s=1')),evidenceDigest(buildEvidence('Is it paid?',[call(1,11),call(2)],['{"go":"/x"}'])));
});

for(const count of [1,5,20])
  // feature: stepActions/if
  test('the evidence of '+count+' calls fits its limit, keeps the marked call whole and cuts the farthest first',()=>{
    const tape=Array.from({length:count},(_,n)=>call(n,30000)),evidence=buildEvidence('Is it paid?',tape,[]);
    const size=Buffer.byteLength(JSON.stringify(evidence));
    assert.ok(size<=evidenceLimits.total+4096,'size '+size);
    assert.equal(evidence.entries.length,count);
    const marked=evidence.entries.filter(entry=>entry.marked);
    assert.equal(marked.length,1);
    assert.equal(evidence.entries.at(-1),marked[0]);
    assert.ok(Buffer.byteLength(marked[0].response.body)<=evidenceLimits.marked&&marked[0].response.body.length>1000);
    const cut=evidence.entries.filter(entry=>entry.cut&&!entry.response).map(entry=>entry.path);
    assert.equal(evidence.limits.cut,cut.length);
    if(count===1)assert.equal(cut.length,0);
    if(count===20){
      assert.ok(cut.length>0);
      // A cut entry is never nearer to the question than a kept one.
      const firstKept=evidence.entries.findIndex(entry=>!(entry.cut&&!entry.response));
      assert.deepEqual(cut,evidence.entries.slice(0,firstKept).map(entry=>entry.path));
    }
    assert.equal(validEvidence(evidence),true);
  });

// feature: stepActions/if
test('a very large marked entry is cut to its own limit last, and a request carries only a valid tape',()=>{
  const evidence=buildEvidence('Is it paid?',[call(0,100),tapeEntry('steps[1]','websocket',[],{url:'ws://x/y'},{status:1000,body:'m'.repeat(200000)})],[]);
  assert.equal(evidence.entries[0].cut,undefined);
  assert.ok(Buffer.byteLength(evidence.entries[1].response.body)<=evidenceLimits.marked);
  assert.equal(evidence.entries[1].cut,true);
  const ask={domain:'http',question:'q',guidance:[],mode:'auto',signal:AbortSignal.timeout(1000)};
  validatePredicateRequest({...ask,evidence});
  assert.throws(()=>validatePredicateRequest({...ask,evidence:{...evidence,entries:[]}}),/Invalid predicate binding/);
  assert.throws(()=>validatePredicateRequest({...ask,evidence:{...evidence,entries:evidence.entries.map(entry=>({...entry,marked:true}))}}),/Invalid predicate binding/);
});

// feature: stepActions/if
test('with evidence a rule is checked against the marked entry, and without it nothing changes',()=>{
  const rule=value=>({version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:value},value:true}]});
  const ask={domain:'http',question:'Is it confirmed?',guidance:[],mode:'auto',signal:AbortSignal.timeout(1000)};
  const evidence=buildEvidence('Is it confirmed?',[call(0),tapeEntry('steps[1]','http',[],{url:'http://x/o/1'},{status:200,body:'{"status":"pending"}'})],[]);
  assert.equal(ruleHolds(rule('confirmed'),{...ask,evidence},false),true);
  assert.equal(ruleHolds(rule('pending'),{...ask,evidence},false),false);
  assert.equal(ruleHolds(rule('confirmed'),ask,false),true);
});

// feature: stepActions/if
test('the evidence of a final choice carries what ran after the question, within the limits, and stays a valid tape',()=>{
  const ask={domain:'http',question:'q',guidance:[],mode:'auto',signal:AbortSignal.timeout(1000)};
  const after=Array.from({length:evidenceLimits.later+10},(_,n)=>call(n+10,200));
  const evidence=buildEvidence('Is it paid?',[call(0),call(1)],[],after);
  assert.equal(evidence.after.length,evidenceLimits.later);
  assert.equal(evidence.entries.at(-1).marked,true);
  validatePredicateRequest({...ask,evidence});
  // A huge result after the question is cut to a stub, and a tape without `after` is the one that it was.
  const cut=buildEvidence('Is it paid?',[call(0)],[],[call(2,evidenceLimits.total*2)]);
  assert.equal(cut.after[0].cut,true);
  assert.equal(buildEvidence('Is it paid?',[call(0)],[]).after,undefined);
  assert.equal(validEvidence({...evidence,after:Array(evidenceLimits.later+1).fill(after[0])}),false);
});
