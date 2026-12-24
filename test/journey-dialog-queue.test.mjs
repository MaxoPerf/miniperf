// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney} from '@maxoperf/miniperf';

async function run(t,steps){
  const root=await mkdtemp(join(tmpdir(),'dialogs-'));
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.url);
    res.setHeader('content-type','text/html');
    res.end(`<title>P</title><button id="two" onclick="fetch('/a?ok='+confirm('1')).then(()=>fetch('/b?ok='+confirm('2')))">Two</button>
      <button id="none" onclick="fetch('/n?x=1')">None</button>
      <button id="ask" onclick="fetch('/late?ok='+confirm('Late'))">Ask</button>
      <button id="later" onclick="setTimeout(()=>fetch('/later?ok='+confirm('Later')),200)">Later</button>
      <input id="box">
      <button id="del" onclick="fetch('/del?ok='+confirm('Delete'))">Del</button>`);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const file=join(root,'d.yaml');
  await writeFile(file,JSON.stringify({
    browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    execution:[{scenario:'d',concurrency:1,iterations:1}],
    scenarios:{d:{steps:[{go:url+'/'},...steps]}}
  }));
  const report=await runJourney(file,{allowGenerated:true,trustTools:true,signal:t.signal,directory:join(root,'results')});
  return {report,seen};
}
// A skipped suite would hide the behaviour: CI must supply a browser.
const opts={skip:!process.env.MINIPERF_TEST_CHROME&&!process.env.CI,timeout:45000};

test('the dialog suite has a browser in CI',{skip:!process.env.CI},()=>{
  assert.ok(process.env.MINIPERF_TEST_CHROME,'set MINIPERF_TEST_CHROME so the dialog tests run');
});

test('stacked dialog steps answer successive prompts in order without a double-handle failure',opts,async t=>{
  const {report,seen}=await run(t,[{dialog:'accept'},{dialog:'accept'},{click:'#two'},{waitFor:'#two'},{pauseFor:'500ms'}]);
  assert.equal(report.failed,0);
  assert.ok(seen.includes('/a?ok=true'),JSON.stringify(seen));
  assert.ok(seen.includes('/b?ok=true'),JSON.stringify(seen));
});

test('a prompt raised after the click returns is still answered',opts,async t=>{
  const {report,seen}=await run(t,[{dialog:'accept'},{click:'#later'},{pauseFor:'800ms'}]);
  assert.equal(report.failed,0);
  assert.ok(seen.includes('/later?ok=true'),JSON.stringify(seen));
});

test('a non-prompting step between the answer and the click keeps the answer armed',opts,async t=>{
  const {report,seen}=await run(t,[{dialog:'accept'},{type:{selector:'#box',text:'x'}},{click:'#del'},{pauseFor:'500ms'}]);
  assert.equal(report.failed,0);
  assert.ok(seen.includes('/del?ok=true'),JSON.stringify(seen));
});

test('an armed dialog that never fires does not answer a later unrelated prompt',opts,async t=>{
  const {report,seen}=await run(t,[{dialog:'accept'},{click:'#none'},{click:'#ask'},{pauseFor:'500ms'}]);
  assert.equal(report.failed,0);
  assert.ok(seen.includes('/late?ok=false'),JSON.stringify(seen));
});
