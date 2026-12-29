// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {playwrightExecutable} from '../dist/journey/browser.js';
import {reader} from './helpers-reader.mjs';

// One compiled lock must have the same observed effects in every engine, including explicit indicator waits.
const chrome=process.env.MINIPERF_TEST_CHROME;
const engines={
  chromium:chrome?{executablePath:chrome}:existsSync(playwrightExecutable('chromium')??'')?{}:undefined,
  firefox:existsSync(playwrightExecutable('firefox')??'')?{}:undefined,
  webkit:existsSync(playwrightExecutable('webkit')??'')?{}:undefined
};
// Each wait must be the only thing that stops the next click: an early click reaches /early, and a
// button enabled after the 3000ms deadline is still inside the click's own 5s auto-wait.
const page=stall=>`<title>Shop</title><button id="buy">Buy</button><div id="box"></div><script>
  buy.onclick=()=>{
    fetch('/bought');
    box.innerHTML='<div id="spinner">wait</div><button class="next">Next</button>';
    const next=document.querySelector('.next'),spinner=document.getElementById('spinner');
    next.onclick=()=>{location.href=spinner.isConnected?'/early':'/done';};
    ${stall==='spinner'?'':"setTimeout(()=>spinner.remove(),600);"}
    ${stall==='disabled'?"next.disabled=true;setTimeout(()=>{next.disabled=false;},4500);":''}
  };</script>`;

for(const [engine,launch] of Object.entries(engines)){
  test('a compiled lock replays frozen with the same effects and waits in '+engine,{skip:!launch,timeout:120000},async t=>{
    const root=await mkdtemp(join(process.cwd(),'.engines-'));
    const traffic=[];
    let stall;
    const server=createServer((req,res)=>{
      if(req.url!=='/favicon.ico') traffic.push(req.url);
      res.setHeader('content-type','text/html');
      res.end(req.url==='/done'?'<h1>Paid</h1>':page(stall));
    });
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
    const file=join(root,'miniperf.yaml');
    const lock=join(root,'miniperf.lock.yaml');
    await writeFile(file,stringify({scenarios:{shop:{browser:{name:engine,...launch,timeout:'5s'},steps:[
      // The first page of a new browser can take longer than 5s on a busy machine.
      {go:{url:'http://127.0.0.1:'+server.address().port,timeout:'60s'}},
      {ai:'Press the purchase button'},
      {ai:'Wait for CSS #spinner to disappear'},
      {ai:'Wait for .next to be clickable within 3000ms'},
      {ai:'Click CSS .next'},
      {assertText:{css:'h1',expected:'Paid'}}
    ]}}}));
    let asked=0;
    // The wait and CSS click lines get the reader's answers.
    const provider={async compile(...request){
      asked++;
      return request[0].split('\n').at(-1)==='Press the purchase button'?[{click:{css:'#buy'}}]:reader.compile(...request);
    }};
    const signal=AbortSignal.timeout(110000);
    await compileJourney(file,{signal,provider,trustTools:true});
    assert.equal(asked,4);
    assert.deepEqual(traffic,[],'offline compile must not open the site');
    const reviewed=await readFile(lock,'utf8');
    const run=name=>runJourney(file,{frozen:true,allowGenerated:true,trustTools:true,signal,directory:join(root,name)});

    const passed=await run('pass');
    assert.equal(passed.failed,0,JSON.stringify(passed));
    assert.deepEqual(traffic,['/','/bought','/done']);

    // Negative controls: each compiled wait must fail on its own and block the next click.
    for(stall of ['spinner','disabled']){
      traffic.length=0;
      const failed=await run(stall).then(result=>result.failed,()=>1);
      assert.ok(failed>0,'a stalled '+stall+' must fail the run');
      assert.deepEqual(traffic,['/','/bought'],stall);
    }
    assert.equal(await readFile(lock,'utf8'),reviewed);
    assert.equal(asked,4,'replay must not call the provider');
  });
}
