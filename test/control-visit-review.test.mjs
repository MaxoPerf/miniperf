// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney,inspectFrozenPlan} from '../dist/journey/api.js';

async function inspect(t,steps,options={}){
  const dir=await mkdtemp(join(tmpdir(),'visit-review-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser'}],
    browser:options.browser,scenarios:{shop:{steps,browser:options.scenarioBrowser}}}));
  await writeFile(join(dir,'colors.csv'),'color\nred\nblue\n');
  await compileJourney(file,{signal:t.signal});
  const nodes=[];
  const review=await inspectFrozenPlan(file,t.signal,nodes);
  return {nodes,review,publicReview:await inspectFrozenPlan(file,t.signal)};
}

const gate=id=>({id,decide:{ai:'Ready?'},save:'ready'});

test('broker inspection records enclosing loop bounds in execution order',async t=>{
  const {nodes,publicReview}=await inspect(t,[
    {transaction:'cart',steps:[gate('one')]},
    {repeat:2,steps:[{id:'condition',while:{ai:'Ready?'},maxAttempts:3,timeout:'1s',do:[
      {repeat:1,until:{ai:'Done?'},timeout:'1s',steps:[gate('nested')],id:'last'}
    ]}]},
    {'for-each':['red','blue'],do:[gate('color')]},
    {'for-each':{file:'colors.csv',from:2},steps:[gate('csv')]},
    {repeat:0,steps:[gate('never')]}
  ]);
  assert.deepEqual(nodes.map(n=>[n.id,n.loopBounds]),[
    ['one',[]],['condition',[2]],['last',[2,3]],['nested',[2,3,1]],['color',[2]],['csv',[1]],['never',[0]]
  ]);
  assert.doesNotMatch(JSON.stringify(publicReview),/loopBounds/);
});

test('relative browser navigation uses the effective scenario or project address',async t=>{
  const global={baseURL:'https://shop.example/store/'};
  const scenarioBrowser={baseURL:'https://checkout.example/path/'};
  for(const [browser,overrides,expected] of [
    [global,undefined,['https://shop.example']], [global,scenarioBrowser,['https://checkout.example']], [undefined,undefined,[]]
  ]){
    const {review,publicReview}=await inspect(t,[{go:'/cart'},gate('cart')],{browser,scenarioBrowser:overrides});
    assert.deepEqual(review.executions[0].evidenceOrigins,expected);
    assert.equal(publicReview.executions[0].evidenceOrigins,undefined);
  }
  const {review}=await inspect(t,[{go:{url:'//static.example/path'}},gate('cart')],{browser:global});
  assert.deepEqual(review.executions[0].evidenceOrigins,['https://static.example']);
});
