import {pinJourneyFlows, pinPageElement, planJourney, previewFlowSnapshot, previewPageElement} from '@maxoperf/miniperf';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const root=await mkdtemp(join(tmpdir(),'miniperf-repair-'));
try {
  const file=join(root,'shop.yaml'),page=join(root,'cart.yaml');
  await writeFile(file,`pages: {cart: cart.yaml}
scenarios:
  buyer:
    steps:
      - id: buy
        ai:
          action: act
          instruction: Buy the item
          compiled: [{click: cart.buy}]
      - click: cart.cancel
`);
  await writeFile(page,'elements: {buy: {css: "#buy"}, cancel: {css: "#cancel"}}');
  const first=previewFlowSnapshot(file,'buyer');
  await pinJourneyFlows(file,'buyer',first.revision);
  const uses=()=>planJourney(file,{explain:true})[0].pageUses;
  const before=uses();
  const [binding]=planJourney(file,{explain:true})[0].resolution;
  assert.equal(binding.compiled,'active');
  await writeFile(page,'elements: {buy: {role: button, name: Buy}, cancel: {css: "#different"}}');
  const repair=previewPageElement(file,'buyer','cart.buy');
  console.log(repair);
  // Only this disposable fixture approves the preview automatically.
  await pinPageElement(file,'buyer','cart.buy',repair.revision);
  await rm(page);
  const after=uses();
  assert.deepEqual(planJourney(file,{explain:true})[0].resolution[0],binding);
  assert.notEqual(after[0].stamp,before[0].stamp);
  assert.deepEqual(after[1],before[1]);
  console.log('Updated cart.buy and preserved cart.cancel');
} finally {
  await rm(root,{recursive:true,force:true});
}
