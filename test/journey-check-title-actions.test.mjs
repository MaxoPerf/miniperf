// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney} from '@maxoperf/miniperf';

// feature: stepActions/storeTitle stepActions/uncheck
test('uncheck clears a box and storeTitle keeps the page title',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:45000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'actions-'));
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.url);
    res.setHeader('content-type','text/html');
    res.end(`<title>Orchard</title><input id="agree" type="checkbox" checked
      onchange="fetch('/state?checked='+this.checked)">`);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const file=join(root,'form.yaml');
  await writeFile(file,JSON.stringify({
    browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    execution:[{scenario:'form',concurrency:1,iterations:1}],
    scenarios:{form:{steps:[{go:url+'/'},{uncheck:'#agree'},{storeTitle:true,save:'title'},
      {go:url+'/seen/${title}'}]}}
  }));
  const report=await runJourney(file,{allowGenerated:true,trustTools:true,signal:t.signal,directory:join(root,'results')});
  assert.equal(report.failed,0);
  assert.ok(seen.includes('/state?checked=false'),JSON.stringify(seen));
  assert.ok(seen.includes('/seen/Orchard'),JSON.stringify(seen));
});

// feature: stepActions/check stepActions/dialog stepActions/back stepActions/forward
test('check ticks a box, dialog answers the next prompt and back and forward move through history',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:45000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'actions-'));
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.url);
    res.setHeader('content-type','text/html');
    res.end(req.url.startsWith('/second')?'<title>Second</title>':`<title>First</title><input id="agree" type="checkbox"
      onchange="fetch('/state?checked='+this.checked)">
      <button id="ask" onclick="fetch('/answer?ok='+confirm('Sure?'))">Ask</button>`);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const file=join(root,'history.yaml');
  await writeFile(file,JSON.stringify({
    browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    execution:[{scenario:'history',concurrency:1,iterations:1}],
    scenarios:{history:{steps:[{go:url+'/'},{check:'#agree'},{dialog:'accept'},{click:'#ask'},
      {go:url+'/second'},{back:true},{storeTitle:true,save:'earlier'},{forward:true},{storeTitle:true,save:'later'},
      {go:url+'/seen/${earlier}/${later}'}]}}
  }));
  const report=await runJourney(file,{allowGenerated:true,trustTools:true,signal:t.signal,directory:join(root,'results')});
  assert.equal(report.failed,0);
  assert.ok(seen.includes('/state?checked=true'),JSON.stringify(seen));
  assert.ok(seen.includes('/answer?ok=true'),JSON.stringify(seen));
  assert.ok(seen.includes('/seen/First/Second'),JSON.stringify(seen));
});
