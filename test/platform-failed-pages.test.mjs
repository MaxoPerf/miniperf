// tier: integration
// The requests of a page that fail in a browser step of a platform run are kept, masked, for one user and for several.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';
import {readEvidence} from '../dist/evidence.js';

const chrome=process.env.MINIPERF_TEST_CHROME;
const SECRET='zq-page-secret-8822';

async function run(t,users,captureErrorBodies=true){
  const closed=createServer().listen(0,'127.0.0.1');
  await once(closed,'listening');
  const nobody='http://127.0.0.1:'+closed.address().port;
  closed.close();
  const app=createServer((req,res)=>{
    if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end(`<h1>Shop</h1><img src="/gone.png?key=${SECRET}">
      <script>fetch('/cart',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"item":"book"}'}).then(()=>fetch('${nobody}/x').catch(()=>{})).then(()=>document.title='ready')</script>`);
    if(req.url==='/cart')return res.writeHead(500,{'Content-Type':'application/json'}).end('{"problem":"no stock","token":"'+SECRET+'"}');
    res.writeHead(404,{'Content-Type':'text/plain'}).end('nothing here');
  });
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(()=>{app.closeAllConnections();app.close();});
  const origin='http://127.0.0.1:'+app.address().port;
  const dir=await mkdtemp(join(tmpdir(),'platform-pages-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json'),out=join(dir,'out');
  await writeFile(file,stringify({version:1,browser:{executablePath:chrome},scenarios:{shop:{steps:[{transaction:'Open shop',steps:[{label:'open',go:origin+'/'},{label:'ready',assertTitle:'ready'}]}]}},
    execution:[{scenario:'shop',executor:'browser',concurrency:users,iterations:users}]}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'browser',scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const report=await runJourney(file,{directory:out,signal:t.signal,trustTools:true,secrets:{TOKEN:SECRET},
    assignment:{runId:'run-1',runnerId:'worker-1',manifestPath,captureErrorBodies,platformRun:true}});
  const name=(await readdir(out)).find(entry=>entry.startsWith('maxoperf-error-bodies.'));
  return {report,origin,nobody,items:name?readEvidence(join(out,name)):[]};
}

for(const users of [1,2])test('failed page requests keep address, headers and bodies, '+users+' user(s)',{timeout:90000,skip:!chrome&&'MINIPERF_TEST_CHROME is not set'},async t=>{
  const {report,origin,nobody,items}=await run(t,users);
  // A failed page request is no failed step.
  assert.equal(report.failed??0,0);
  const of=code=>items.find(item=>item.response_code===code);
  const cart=of('500'),image=of('404'),refused=of('REQUEST_FAILED');
  assert.equal(cart.request.method,'POST');
  assert.equal(cart.request.url,origin+'/cart');
  assert.equal(cart.request.body_text,'{"item":"book"}');
  assert.match(cart.response.body_text,/no stock/);
  assert.equal(cart.sample_label,'Open shop');
  assert.ok(['open','ready'].includes(cart.step_label),cart.step_label);
  assert.match(image.request.url,/\/gone\.png\?key=/);
  assert.equal(image.response.body_text,'nothing here');
  assert.equal(refused.request.url,nobody+'/x');
  assert.equal(refused.response.status,null);
  assert.match(refused.response_message,/CONNECTION_REFUSED/);
  assert.ok(!JSON.stringify(items).includes(SECRET));
});

test('a run that captures nothing keeps no page request',{timeout:90000,skip:!chrome&&'MINIPERF_TEST_CHROME is not set'},async t=>{
  assert.deepEqual((await run(t,1,false)).items,[]);
});
