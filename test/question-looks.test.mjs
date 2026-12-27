// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {maxLooks,namesAction,probeTarget,questionLooks,lookReply} from '../dist/journey/question-look.js';

const spy=()=>{
  const calls=[];
  const driver={
    dom:async(css,part)=>{calls.push(['dom',css,part]);return {dom:'<a href="/orders/1">Order</a>',part:1,parts:1};},
    image:async full=>{calls.push(['image',full]);return 'iVBORw0KGgo=';},
    probe:async probe=>{calls.push(['probe',probe.kind]);return {dom:'<p>more</p>',part:1,parts:1};},
    tape:()=>[{path:'steps[0]',protocol:'http',response:{body:'x'.repeat(40000)}}],
  };
  return {calls,driver};
};
const ask=(share=true,vision=true)=>{const {calls,driver}=spy();return {calls,looks:questionLooks({share,vision,driver,clean:text=>text,signal:AbortSignal.timeout(5000)})};};

// feature: stepActions/if
test('a question may look six times, each look is counted and the seventh is not served',async()=>{
  assert.equal(maxLooks,6);
  const {looks,calls}=ask();
  for(let at=0;at<6;at++){assert.equal(looks.left,6-at);await looks.answer({look:'dom'});}
  assert.equal(looks.left,0);
  assert.equal(looks.count,6);
  assert.equal(calls.length,6);
  assert.equal(looks.results.length,6);
});

// feature: stepActions/if
test('a look with page sharing off is refused and touches no driver',async()=>{
  const {looks,calls}=ask(false);
  for(const reply of [{look:'dom'},{look:'image'},{look:'call',ref:0},{look:'probe',probe:{kind:'scroll'}}]){
    const result=await looks.answer(reply);
    assert.match(result.refused,/sharing/i);
  }
  assert.deepEqual(calls,[]);
  assert.equal(looks.count,4);
  assert.equal(looks.refusedProbes,1);
});

// feature: stepActions/if
test('a screenshot is refused for a provider without vision, a call is served cut, a bad reply is refused',async()=>{
  const {looks,calls}=ask(true,false);
  assert.match((await looks.answer({look:'image'})).refused,/screenshot/i);
  const call=await looks.answer({look:'call',ref:0});
  assert.ok(call.call.response.body.length<=24*1024);
  assert.match((await looks.answer({look:'call',ref:9})).refused,/no call/i);
  assert.match((await looks.answer({look:'dom',extra:1})).refused,/not valid/i);
  assert.match((await looks.answer({look:'probe',probe:{kind:'click'}})).refused,/not valid/i);
  assert.deepEqual(calls,[]);
  assert.equal(lookReply.safeParse({look:'probe',probe:{kind:'get',target:'/orders/1'}}).success,true);
});

// feature: stepActions/if
test('a refused probe is a look and is counted for the receipt',async()=>{
  const {driver}=spy();
  const looks=questionLooks({share:true,vision:true,clean:text=>text,signal:AbortSignal.timeout(5000),
    driver:{...driver,probe:async()=>{const {LookRefused}=await import('../dist/journey/question-look.js');throw new LookRefused('Not a link of the visit');}}});
  const result=await looks.answer({look:'probe',probe:{kind:'get',target:'/logout'}});
  assert.equal(result.refused,'Not a link of the visit');
  assert.equal(looks.count,1);
  assert.equal(looks.refusedProbes,1);
});

// feature: stepActions/if
test('a probe may only follow a link of a seen DOM, on an approved origin, whose path names no action',()=>{
  const page='http://shop.test/cart';
  const seen=new Set(['http://shop.test/orders/123','http://shop.test/logout','http://shop.test/items/delete','http://other.test/x','http://shop.test/pay-now','http://shop.test/order/new','http://shop.test/checkout/step']);
  const approved=origin=>origin==='http://shop.test';
  assert.deepEqual(probeTarget('/orders/123',seen,page,approved),{url:'http://shop.test/orders/123'});
  assert.deepEqual(probeTarget('orders/123?id=7#top',seen,page,approved),{url:'http://shop.test/orders/123'},'query and fragment are not part of a link that the DOM shows');
  for(const bad of ['/logout','/items/delete','http://other.test/x','/pay-now','/order/new','/checkout/step','/unseen','mailto:a@b.c',undefined])
    assert.ok('refused' in probeTarget(bad,seen,page,approved),String(bad));
});

// feature: stepActions/if
test('a path that names an action is never followed, whatever the separators and the case',()=>{
  for(const path of ['/users/sign_out','/log-out','/log_out','/account/logoff','/sign-off','/buy/12','/cart/add/3','/purchase','/orders/12/refund','/subscribe','/invite/accept','/approve/9',
    '/signout','/logout','/delete/3','/Log.Out','/sign%20out','/sign%5Fout','/send/1','/reject/2','/decline/2','/revoke/3','/archive/4','/destroy/5','/disable/6','/deactivate','/clear','/empty','/trash/7',
    '/add-to-cart/3','/unsubscribe','/cancel','/confirm/1','/checkout','/pay/1','/place-order','/order/new','/reset','/remove/1','/CART/ADD'])
    assert.equal(namesAction(new URL('https://x.test'+path)),true,path);
});

// feature: stepActions/if
test('an ordinary read path is followed',()=>{
  for(const path of ['/orders/123','/products/7','/account/orders','/display/3','/legend','/orders','/api/orders/123','/items?id=1','/'])
    assert.equal(namesAction(new URL('https://x.test'+path)),false,path);
});

// feature: stepActions/if
test('the ref of a call is the number in the tape that the question showed, also when the tape is longer than the limit',async()=>{
  const tape=Array.from({length:300},(_,at)=>({path:'steps['+at+']',protocol:'http',response:{body:'body '+at}}));
  const looks=questionLooks({share:true,vision:true,driver:{...spy().driver,tape:()=>tape},clean:text=>text,signal:AbortSignal.timeout(5000)});
  // The displayed entries are the last 256: entry 0 of the display is entry 44 of the tape.
  assert.equal((await looks.answer({look:'call',ref:0})).call.path,'steps[44]');
  assert.equal((await looks.answer({look:'call',ref:255})).call.path,'steps[299]');
  assert.match((await looks.answer({look:'call',ref:255})).call.path,/299/);
});
