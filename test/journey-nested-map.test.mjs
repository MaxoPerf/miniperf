// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import * as sdk from '@maxoperf/miniperf';
import {resolveFlows} from '../dist/journey/flows.js';

async function fixture(t,steps){
  const root=await mkdtemp(join(process.cwd(),'.nested-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml');
  await mkdir(join(root,'flows'));
  await writeFile(file,stringify({
    pages:{shop:'page.yaml'},
    scenarios:{old:{steps:[{use:'outer'}]},next:{steps:[{use:'outer'}]}}
  }));
  await writeFile(join(root,'flows/outer.yaml'),'steps: [{use: ./inner.yaml}]');
  await writeFile(join(root,'flows/inner.yaml'),stringify({steps}));
  const page=join(root,'page.yaml');
  await writeFile(page,'elements: {buy: {css: "#first"}, cart: {locators: [{by: id, value: cart}]}}');
  return {root,file,page};
}

test('selective repair finds a named single compiled child after deleting nested flows',async t=>{
  const {root,file,page}=await fixture(t,[
    {ai:{action:'act',instruction:'Choose item',compiled:{id:'select',click:'shop.buy'}}}
  ]);
  const uses=scenario=>sdk.planJourney(file,{scenario,explain:true})[0].pageUses;
  for(const name of ['old','next']){
    const {revision}=sdk.previewFlowSnapshot(file,name);
    await sdk.pinJourneyFlows(file,name,revision);
  }
  const original=uses('old');
  assert.deepEqual(original.map(use=>use.target),['shop.buy']);
  await rm(join(root,'flows'),{recursive:true});
  await writeFile(page,'elements: {buy: {locators: [{by: id, value: second}]}}');
  const review=sdk.previewPageElement(file,'next','shop.buy');
  await sdk.pinPageElement(file,'next','shop.buy',review.revision);
  await rm(page);
  assert.deepEqual(uses('old'),original);
  assert.notEqual(uses('next')[0].stamp,original[0].stamp);
  await sdk.compileJourney(file,{signal:AbortSignal.timeout(10000)});
});

// feature: stepActions/drag stepActions/scroll
test('nested drag resolves both endpoints and scroll keeps its action options',async t=>{
  const {root}=await fixture(t,[
    {drag:{source:'shop.buy',target:'shop.cart'}},
    {scroll:{target:'shop.buy',timeout:'2s'}},
    {drag:{source:[{css:'#manual'}],target:'shop.buy'}}
  ]);
  const {steps,pageUses}=resolveFlows([{use:'outer'}],root,{pages:{shop:'page.yaml'}});
  assert.deepEqual(pageUses.map(use=>use.target),['shop.buy','shop.cart','shop.buy','shop.buy']);
  assert.deepEqual(steps[0].drag,{source:{css:'#first'},target:[{by:'id',value:'cart'}]});
  assert.deepEqual(steps[1].scroll,{css:'#first',timeout:'2s'});
  assert.deepEqual(steps[2].drag,{source:[{css:'#manual'}],target:{css:'#first'}});
});

// feature: stepActions/select
test('runtime override retains a named child and checks its inactive page reference',async t=>{
  const {root,page}=await fixture(t,[
    {ai:{action:'act',instruction:'Choose item',mode:'runtime',compiled:{id:'select',click:'shop.buy'}}}
  ]);
  const resolve=()=>resolveFlows([{use:'outer'}],root,{pages:{shop:'page.yaml'}});
  const {resolution,steps}=resolve();
  assert.equal(resolution[0].compiled,'inactive');
  assert.deepEqual(steps[0].ai.compiled,{id:'select',click:{css:'#first'}});
  await writeFile(page,'elements: {}');
  assert.throws(resolve,/inner.yaml.*Unknown page element shop.buy/);
});
