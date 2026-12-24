// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {createServer} from 'node:http';
import * as sdk from '@maxoperf/miniperf';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:45000};
const each=(elements,steps)=>({'for-each':{elements},as:'row',steps});
async function fixture(t,html){
  const root=await mkdtemp(join(process.cwd(),'.element-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'list.yaml'),hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(html);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const save=steps=>writeFile(file,JSON.stringify({browser:{executablePath,timeout:'2s'},scenarios:{list:{steps:[{go:origin},...steps]}}}));
  const run=async steps=>{
    await save(steps);
    return sdk.runJourney(file,{directory:root,signal:AbortSignal.timeout(30000),trustTools:true,frozen:true});
  };
  return {file,hits,save,run,origin};
}

test('element count stays unknown in runtime plans and invalid sources fail offline',async t=>{
  const {file,hits,save}=await fixture(t,'');
  await save([each('.row',[{ai:{instruction:'Check item',action:'assert'},mode:'runtime'}])]);
  assert.equal(sdk.planJourney(file,{explain:true})[0].runtimeAI.initialDecisions,null);
  for(const source of [{elements:[]},{elements:''},{elements:{by:'unknown',value:'x'}},{elements:{id:'x',css:'a'}},{elements:['.item',null]},{elements:'li',file:'cities.csv'}]){
    await save([{'for-each':source,steps:[]}]);
    assert.throws(()=>sdk.planJourney(file));
  }
  assert.deepEqual(hits,[]);
});

test('ordered fallbacks bind original DOM nodes, restore nested bindings and exclude appended elements',native,async t=>{
  const {run,hits,origin}=await fixture(t,`
    <span>nested</span>
    <button class="row">A</button><button class="row">B</button>
    <script>
    document.onclick=event=>{
      const row=event.target;
      const next=row.cloneNode(true);
      next.textContent='new';
      row.remove();
      document.body.prepend(next);
    }
    </script>`);
  const result=await run([
    each(['.absent',{by:'css',value:'.row'},'span'],[
      each('span',[{assertText:{element:'row',expected:'nested'}},{assert:'loop.parent.count === 2'}]),
      {waitFor:{element:'row',condition:'visible'}},
      {storeText:{element:'row'},save:'name'},
      {click:{element:'row'}},
      {waitFor:{element:'row',condition:'notpresent'}},
      {request:{url:origin+'/seen/${loop.number}/${name}'}},
    ]),
    each('.nothing',[{assert:'false'}])
  ]);
  assert.equal(result.completed,1);
  assert.deepEqual(hits.filter(h=>h.startsWith('/seen/')),['/seen/1/A','/seen/2/B']);
});

test('never clicks a replacement or a binding outside its loop',native,async t=>{
  const {run,hits}=await fixture(t,`<button onclick="this.nextElementSibling.outerHTML=this.nextElementSibling.outerHTML">replace</button>
  <button onclick="fetch('/unexpected')">original</button>`);
  await assert.rejects(run([each('button',[{click:{element:'row'}}])]),/element detached/);
  await assert.rejects(run([each('button',[]),{click:{element:'row'}}]),/binding is unavailable/);
  assert.ok(!hits.includes('/unexpected'));
});

test('pinned page maps resolve ordered element-loop choices even with the source offline',native,async t=>{
  const {file,save}=await fixture(t,'<button>A</button><button>B</button>');
  const root=dirname(file),page=join(root,'shop.yaml');
  await save([each('shop.rows',[{assert:'loop.count === 2'},{storeText:{element:'row'},save:'last'}]),{assert:'${last} === "B"'}]);
  const project=JSON.parse(await readFile(file,'utf8'));
  await writeFile(file,JSON.stringify({...project,pages:{shop:'shop.yaml'}}));
  await writeFile(page,'elements: {rows: {locators: [{by: css, value: button}, {by: css, value: body}]}}');
  const signal=AbortSignal.timeout(30000);
  const review=sdk.previewFlowSnapshot(file,'list');
  await sdk.pinJourneyFlows(file,'list',review.revision);
  await rm(page);
  const [plan]=sdk.planJourney(file,{explain:true});
  assert.equal(plan.pageUses[0].target,'shop.rows');
  await sdk.compileJourney(file,{signal});
  const result=await sdk.runJourney(file,{directory:root,signal,trustTools:true,frozen:true});
  assert.equal(result.completed,1);
});
