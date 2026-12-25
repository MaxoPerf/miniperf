// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {missingBrowserDriver} from './fixtures/control-browser-tools.mjs';

for(const driver of ['playwright','selenium','k6-browser'])test(driver+' evaluates frozen rules against the current browser and refuses incomplete evidence',
  {skip:missingBrowserDriver(driver)||!process.env.MINIPERF_TEST_CHROME,timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'browser-rule-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const visits=[];
  let incomplete=false;
  const shop=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    visits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end('<button>'+(req.url==='/order'?'Confirmed':'Waiting')+'</button>'+
      (incomplete?'<iframe srcdoc="Confirmed"></iframe>':''));
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const go=path=>({go:'http://127.0.0.1:'+shop.address().port+path});
  const check={ai:'Is the order confirmed?',mode:'compiled'};
  const steps=[go('/order'),{if:check,then:[go('/waiting')],else:[go('/wrong')]},
    {if:check,then:[go('/wrong')],else:[go('/hold')]}];
  const file=join(dir,'shop.yaml');
  const write=steps=>writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
  await write(steps);
  const predicate={version:1,domain:'browser',cases:[{test:{kind:'element',role:'button',name:'Confirmed'},value:true}]};
  const compile=()=>compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate})}});
  await compile();
  const receipts=[],samples=[];
  const replay=directory=>runJourney(file,{signal:t.signal,directory:join(dir,directory),frozen:true,strictReplay:true,
    allowGenerated:true,sample:row=>samples.push(row),onRuntimeReceipt:r=>receipts.push(r)});
  await replay('first');
  assert.deepEqual(visits,['/order','/waiting','/hold']);
  assert.ok(samples.length>=3&&samples.every(row=>row.executor===driver));
  const decisions=receipts.filter(row=>row.event==='decision');
  assert.deepEqual(decisions.map(row=>row.value),[true,false]);
  assert.equal(new Set(decisions.map(row=>row.observationId)).size,2);
  assert.ok(receipts.every(row=>row.chargeStatus==='unbilled'&&row.decisions===0));
  visits.length=0;
  incomplete=true;
  await assert.rejects(replay('incomplete'));
  // The first rule finds its button. The second does not, and the frame could still hold it.
  assert.deepEqual(visits,['/order','/waiting']);
  assert.ok(receipts.some(row=>row.event==='terminal'&&row.outcome==='operational_failure'));

  visits.length=receipts.length=0;
  incomplete=false;
  await write([...steps,{if:{ai:'Send a notification?',mode:'runtime'},then:[go('/notify')],else:[go('/wrong')]}]);
  await compile();
  const calls=[];
  await runJourney(file,{signal:t.signal,directory:join(dir,'mixed'),allowGenerated:true,frozen:true,
    onRuntimeReceipt:r=>receipts.push(r),runtimeProvider:{async decideControl(question,evidence){
      calls.push(question);
      assert.ok(evidence.pngBase64);
      assert.ok(!('predicateText' in evidence));
      return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};
    }}});
  assert.deepEqual(calls,['Send a notification?']);
  assert.deepEqual(visits,['/order','/waiting','/hold','/notify']);
  assert.deepEqual(receipts.filter(row=>row.event==='decision').map(row=>row.decisions),[0,0,1]);
});
