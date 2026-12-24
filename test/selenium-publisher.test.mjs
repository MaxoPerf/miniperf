// tier: integration
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {parsePublishAction,TestDataPublisher} from '../dist/executors/functional/selenium-publisher.js';

function action(operation,entity,target='',passRowIndex=false) {
  return {kind:'testData',operation,entity,target,passRowIndex};
}

test('generated Selenium accepts only literal test data helper calls',()=>{
  const param = `do_testdata_orchestration("publish", 'a\\'b', pass_row_index=True, target_name='blue')`;
  const result=seleniumScenario({requests:[{actions:[{type:'rawCode',param,value:null},'assertTitle(done)']}]});
  assert.deepEqual(result.transactions[0].actions,[action('publish',"a'b",'blue',true),{kind:'assertTitle',value:'done'}]);
  assert.deepEqual(parsePublishAction("do_testdata_orchestration('un-publish','a')"),action('un-publish','a'));
  for (const bad of ["other('publish','a')", "do_testdata_orchestration('push','a')", "do_testdata_orchestration('publish', value)",
    "do_testdata_orchestration('publish','a',pass_row_index='True')", "do_testdata_orchestration('publish','a',entity_name='b')",
    "do_testdata_orchestration('publish','a'); other()", "do_testdata_orchestration('publish', entity_name='a', 'b')"])
    assert.throws(()=>parsePublishAction(bad));
});

test('loopback publisher preserves row, session and failure semantics',async t=>{
  const posts=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.method,'POST');
    assert.equal(req.headers['content-type'],'application/json');
    const body=JSON.parse(Buffer.concat(chunks).toString());
    posts.push(body);
    res.writeHead(body.entityName==='down' ? 503 : 200).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const endpoint='http://127.0.0.1:'+server.address().port;
  const peer=new TestDataPublisher(endpoint);
  for (const bad of [null,'','file:///dev/null','broken'])
    await assert.rejects(new TestDataPublisher(bad).perform(action('publish','x'),null));
  await assert.rejects(peer.perform(action('un-publish','ab','c'),null),/No matching/);
  await assert.rejects(peer.perform(action('other','ab','c'),null),/Unsupported/);
  await assert.rejects(peer.perform(action('publish','ab','c',true),-1),/Invalid current iteration/);
  assert.equal(posts.length,0);
  await peer.perform(action('publish','ab','c',true),0);
  await peer.perform(action('publish','a','bc',true),2);
  await peer.perform(action('un-publish','ab','c'),null);
  await peer.perform(action('un-publish','a','bc',true),2);
  await peer.perform(action('publish','ab','c'),null);
  await peer.perform(action('un-publish','ab','c'),null);
  await peer.perform(action('publish','solo','',true),null);
  await assert.rejects(peer.perform(action('publish','down'),null),/HTTP 503/);
  await assert.rejects(peer.perform(action('un-publish','down'),null),/HTTP 503/);
  await assert.rejects(new TestDataPublisher(endpoint).perform(action('un-publish','solo'),null),/No matching/);
  assert.deepEqual(posts.map(p=>p.rowIndex),[0,2,undefined,2,undefined,undefined,null,undefined,undefined]);
  assert.ok(!Object.hasOwn(posts[6],'targetName'));
  const sessions=posts.map(p=>p.sessionId);
  for (const id of sessions) assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(new Set(sessions).size,5);
  for (const [a,b] of [[0,2],[1,3],[4,5],[7,8]]) assert.equal(sessions[a],sessions[b]);
});
