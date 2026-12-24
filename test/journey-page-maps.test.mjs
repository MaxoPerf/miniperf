// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import * as sdk from '@maxoperf/miniperf';

async function fixture(t){
  const root=await mkdtemp(join(process.cwd(),'.pagemap-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml'),page=join(root,'page.yaml');
  await writeFile(file,stringify({pages:{shop:'page.yaml'},scenarios:{main:{steps:[
    {ai:{action:'act',instruction:'Choose item',compiled:{id:'select',click:'shop.buy'}}}]}}}));
  await writeFile(page,'# shared with the checkout team\nmatch: {url: "https://shop.test/cart", title: Cart}\nelements:\n  buy: {css: "#first"}\n  cart: {css: "#cart"}\n');
  return {root,file,page};
}

test('a page map reads with a revision and edits URL, title and locators in place',async t=>{
  const {page}=await fixture(t);
  const before=sdk.readPageMap(page);
  assert.equal(before.url,'https://shop.test/cart');assert.deepEqual(before.elements.buy,{css:'#first'});
  const after=sdk.editPageMap(page,before.revision,{url:'https://shop.test/basket',title:'Basket',elements:{buy:{css:'#second'},pay:{css:'#pay'},cart:null}});
  assert.equal(after.title,'Basket');assert.deepEqual(Object.keys(after.elements).sort(),['buy','pay']);
  assert.notEqual(after.revision,before.revision);
  assert.match(await readFile(page,'utf8'),/# shared with the checkout team/);
});

test('an edit from a stale revision, or with invalid input, changes nothing',async t=>{
  const {page}=await fixture(t);
  const {revision}=sdk.readPageMap(page);
  const original=await readFile(page,'utf8');
  sdk.editPageMap(page,revision,{title:'New'});
  assert.throws(()=>sdk.editPageMap(page,revision,{title:'Again'}),/changed/);
  const current=sdk.readPageMap(page).revision;
  for(const [edit,expected] of [[{elements:{'a.b':{css:'x'}}},/element name/],[{elements:{x:{}}},/locator/],[{url:''},/url/],
    [{title:'t'.repeat(301)},/title/],[{elements:{nope:null}},/Unknown page element/],[{elements:{buy:null,cart:null}},/at least one/]])
    assert.throws(()=>sdk.editPageMap(page,current,edit),expected);
  assert.notEqual(await readFile(page,'utf8'),original);
  assert.equal(sdk.readPageMap(page).revision,current);
});

test('a locator repair exports only the named element and applies to another map',async t=>{
  const a=await fixture(t),b=await fixture(t);
  const {revision}=sdk.readPageMap(a.page);
  sdk.editPageMap(a.page,revision,{elements:{buy:{locators:[{by:'id',value:'second'}]}}});
  const repair=sdk.exportPageMap(a.page,['buy']);
  assert.deepEqual(Object.keys(repair.elements),['buy']);
  assert.throws(()=>sdk.exportPageMap(a.page,['gone']),/Unknown page element/);
  const target=sdk.readPageMap(b.page);
  const done=sdk.importPageMap(b.page,target.revision,repair);
  assert.deepEqual(done.elements.buy,{locators:[{by:'id',value:'second'}]});
  assert.deepEqual(done.elements.cart,{css:'#cart'});
  assert.equal(done.title,'Cart');
  assert.throws(()=>sdk.importPageMap(b.page,done.revision,{...repair,schema:'other'}),/Not a miniperf page map/);
});

test('an edited page map is picked up as a locator repair for a pinned scenario',async t=>{
  const {file,page}=await fixture(t);
  const {revision}=sdk.previewFlowSnapshot(file,'main');
  await sdk.pinJourneyFlows(file,'main',revision);
  sdk.editPageMap(page,sdk.readPageMap(page).revision,{elements:{buy:{css:'#renamed'}}});
  const review=sdk.previewPageElement(file,'main','shop.buy');
  assert.equal(review.changed.length,1);
  await sdk.pinPageElement(file,'main','shop.buy',review.revision);
  assert.equal(sdk.previewPageElement(file,'main','shop.buy').changed.length,0);
});
