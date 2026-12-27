// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';

const rule={kind:'compiled',predicate:{version:1,domain:'browser',cases:[{test:{kind:'text',contains:'Order 123'},value:true}]},now:true};
const listen=async handler=>{const server=createServer(handler);await new Promise(done=>server.listen(0,'127.0.0.1',done));return server;};

// The hostile page: every way a probe could change the target if it were not guarded.
async function fixture(t,{sharePage,start='/',rolling=false}={}){
  const dir=await mkdtemp(join(tmpdir(),'question-looks-'));
  const seen=[],away=[];let rotation=0;
  const other=await listen((request,response)=>{away.push(request.method+' '+request.url);response.writeHead(200,{'content-type':'text/html'}).end('<p>away</p>');});
  const otherOrigin='http://127.0.0.1:'+other.address().port;
  const server=await listen((request,response)=>{
    seen.push(request.method+' '+request.url);
    // A site that renews its session cookie with every response.
    if(rolling)response.setHeader('set-cookie','sid='+(++rotation)+'; Path=/');
    const html=body=>response.writeHead(200,{'content-type':'text/html'}).end(body);
    if(request.url==='/')return response.writeHead(200,{'content-type':'text/html','set-cookie':'session=abc; Path=/'}).end(`<h1>Orders</h1><p>Order 123 Paid</p>
      <form method="post" action="/post-form"><button>Submit</button></form>
      <a href="/logout">Sign out</a><a href="/items/delete?id=1">Delete item</a><a href="${otherOrigin}/away">Elsewhere</a>
      <a href="/orders/125">Order 125</a><a href="/orders/126">Order 126</a><a href="/orders/127">Order 127</a>
      <div id="pophover" onmouseover="window.open('/popup')">Pop</div>
      <button id="popopen" aria-expanded="false" onclick="window.open('/popup');fetch('/api/popup-post',{method:'POST'})">Popup</button>
      <a href="/orders/123">Order 123</a><a href="/api/orders/123">Order data</a><a href="/orders/124">Order 124</a>
      <a href="#" onclick="fetch('/api/remove',{method:'DELETE'});return false">Remove</a>
      <div id="tip" onmouseover="fetch('/api/hover',{method:'DELETE'})">Hover me</div>
      <button aria-expanded="false" onclick="fetch('/api/disclose',{method:'DELETE'});this.setAttribute('aria-expanded','true')">Details</button>
      <div style="height:3000px"></div><p id="bottom">Bottom</p>`);
    if(request.url==='/popup')return html('<p>Popup</p><script>fetch(\'/api/popup-post\',{method:\'POST\'});fetch(\'/api/popup-put\',{method:\'PUT\'})</script>');
    if(request.url==='/storage')return html('<p>Order 123 Paid</p><p id="v"></p><script>localStorage.k=(localStorage.k||"")+"x";v.textContent="store:"+localStorage.k</script>');
    if(request.url==='/rotating')return response.writeHead(200,{'content-type':'text/html','set-cookie':'rot='+(++rotation)+'; Path=/'}).end('<h1>Orders</h1><p>Order 123 Paid</p><a id="plain" href="/orders/123">Order 123</a>');
    if(request.url==='/orders/125')return response.writeHead(200,{'content-type':'text/html','set-cookie':'cart=filled; Path=/'}).end('<p>Order 125</p>');
    if(request.url==='/orders/126')return response.writeHead(200,{'content-type':'text/html','set-cookie':['_ga=GA1.'+Math.random()+'; Path=/','_hjSession=1; Path=/']}).end('<p>Order 126</p>');
    if(request.url==='/orders/127')return response.writeHead(200,{'content-type':'text/html','set-cookie':'_gateway_session='+(++rotation)+'; Path=/'}).end('<p>Order 127</p>');
    if(request.url==='/orders/123')return html('<p>Order 123 detail</p>');
    if(request.url==='/orders/124')return response.writeHead(200,{'content-type':'text/html','set-cookie':'session=rotated; Path=/'}).end('<p>Order 124</p>');
    if(request.url==='/api/orders/123')return response.writeHead(200,{'content-type':'application/json'}).end('{"status":"paid"}');
    response.writeHead(request.url==='/logout'?302:404,{location:'/'}).end();
  });
  t.after(async()=>{server.closeAllConnections();server.close();other.closeAllConnections();other.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port,file=join(dir,'shop.yaml');
  await writeFile(file,stringify({execution:[{scenario:'shop',executor:'browser'}],scenarios:{shop:{steps:[{go:origin+start},{id:'choice',if:{ai:'Is order 123 shown?',mode:'auto'},then:[]}]}}}));
  const asked=[],lines=[];
  const compile=(script,extra={})=>compileJourney(file,{signal:t.signal,allowGenerated:true,live:true,onLine:line=>lines.push(line),...(sharePage===false&&{sharePage:false}),
    compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},compilePredicate:async request=>{
      asked.push({looked:structuredClone(request.looked??[]),evidence:!!request.evidence});
      const next=script.shift();
      return typeof next==='function'?next(request):next??rule;
    },...extra}});
  const clean=()=>{
    assert.deepEqual(seen.filter(line=>!line.startsWith('GET ')),[],'no request but GET reached the target');
    assert.deepEqual(seen.filter(line=>/logout|delete|remove|post-form|api\/hover|api\/disclose|popup-/.test(line)),[],'no action path reached the target');
    assert.deepEqual(away,[],'nothing left the approved origin');
  };
  return {asked,lines,seen,away,compile,clean};
}
const look=(look,more={})=>({kind:'look',look:{look,...more}});
const probe=(kind,target)=>look('probe',{probe:{kind,...(target&&{target})}});

// feature: stepActions/if
test('every kind of look is served from the visit and none of them is sent twice to the target',{timeout:90000},async t=>{
  const f=await fixture(t);
  await f.compile([look('dom'),look('image'),look('call',{ref:0}),probe('scroll'),probe('hover','#tip'),probe('get','/api/orders/123')]);
  const [first,...rest]=f.asked;
  assert.equal(first.evidence,true);
  assert.equal(f.asked.length,7);
  const results=f.asked.at(-1).looked;
  assert.deepEqual(results.map(row=>row.look),['dom','image','call','probe','probe','probe']);
  assert.match(results[0].dom,/href="\/orders\/123"/);
  assert.match(results[1].image,/^iVBORw0KGgo/);
  assert.equal(results[2].call.protocol,'browser');
  assert.match(results[3].dom,/Order 123 Paid/);
  assert.match(results[4].dom,/Hover me/);
  assert.match(results[5].text,/200/);
  assert.match(results[5].text,/"status":"paid"/);
  assert.equal(f.lines.at(-1).looks,6);
  assert.equal(f.lines.at(-1).refusedProbes,0);
  assert.equal(rest.length,6);
  f.clean();
});

// feature: stepActions/if
test('open follows a seen link and a disclosure in a second tab, the page of the visit stays as it was',{timeout:90000},async t=>{
  const f=await fixture(t);
  await f.compile([look('dom'),probe('open','/orders/123'),probe('open','button[aria-expanded]'),probe('hover','#tip')]);
  const results=f.asked.at(-1).looked;
  assert.match(results[1].dom,/Order 123 detail/);
  assert.equal(results[2].refused,undefined);
  assert.match(results[3].dom,/Hover me/);
  assert.ok(f.seen.includes('GET /orders/123'));
  f.clean();
});

// feature: stepActions/if
test('a hostile page cannot make a probe log out, delete, submit or leave the approved origin',{timeout:90000},async t=>{
  const f=await fixture(t);
  await f.compile([look('dom'),probe('open','/logout'),probe('open','/items/delete'),probe('get','/logout'),probe('open',undefined),probe('open','a[onclick]')]);
  const results=f.asked.at(-1).looked;
  assert.deepEqual(results.slice(1).map(row=>!!row.refused),[true,true,true,true,true]);
  assert.equal(f.lines.at(-1).looks,6);
  assert.equal(f.lines.at(-1).refusedProbes,5);
  f.clean();
});

// feature: stepActions/if
test('an off-origin link of the DOM is refused',{timeout:90000},async t=>{
  const f=await fixture(t);
  let away;
  await f.compile([look('dom'),request=>{away=request.looked[0].dom.match(/href="(http[^"]*\/away)"/)?.[1];return probe('open',away);}]);
  assert.ok(away,'the DOM shows the link');
  assert.match(f.asked.at(-1).looked[1].refused,/origin/i);
  f.clean();
});

// feature: stepActions/if
test('a question that keeps asking is live after six looks',{timeout:90000},async t=>{
  const f=await fixture(t);
  await assert.rejects(f.compile(Array.from({length:20},()=>look('dom'))),/cannot be written as a fixed rule/);
  assert.equal(f.asked.length,7);
  assert.equal(f.asked.at(-1).looked.length,6);
});

// feature: stepActions/if
test('with page sharing off a look is refused and the browser is not read',{timeout:90000},async t=>{
  const f=await fixture(t,{sharePage:false});
  await f.compile([look('dom'),look('image')]).catch(()=>{});
  for(const row of f.asked)for(const result of row.looked)assert.match(result.refused,/sharing/i);
  f.clean();
});

// feature: stepActions/if
test('the provider offers looks with the evidence, reads a look reply, and sends the newest screenshot as an image',{timeout:30000},async t=>{
  const {once}=await import('node:events');
  const {createProvider}=await import('../dist/journey/provider.js');
  const {buildEvidence}=await import('../dist/journey/question-evidence.js');
  const bodies=[];
  let reply={look:'probe',probe:{kind:'hover',target:'#tip'}};
  const server=createServer(async(request,response)=>{
    let body='';for await(const chunk of request)body+=chunk;bodies.push(JSON.parse(body));
    response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{role:'assistant',content:JSON.stringify(reply)},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const provider=createProvider({provider:'local',model:'test',signal:t.signal,endpoint:'http://127.0.0.1:'+server.address().port+'/v1'});
  const evidence=buildEvidence('Is it paid?',[{path:'steps[0]',protocol:'browser',page:{after:{url:'/',title:'t',text:'Paid',elements:[]}}}],[]);
  const request={domain:'browser',question:'Is it paid?',guidance:[],mode:'auto',signal:t.signal,evidence,sample:{body:'Paid'},looksLeft:6};
  assert.deepEqual(await provider.compilePredicate(request),{kind:'look',look:{look:'probe',probe:{kind:'hover',target:'#tip'}}});
  assert.match(bodies[0].messages[0].content,/"look":"dom"/);
  const looked=[{look:'dom',dom:'<p>Paid</p>'},{look:'image',image:'iVBORw0KGgo='}];
  await provider.compilePredicate({...request,looked,looksLeft:4});
  const content=bodies[1].messages[1].content;
  assert.equal(content[1].image_url.url,'data:image/png;base64,iVBORw0KGgo=');
  assert.match(content[0].text,/<p>Paid<\/p>/);
  assert.doesNotMatch(content[0].text,/iVBORw0KGgo/);
  // No look is offered when none is left, and a look reply is then no answer.
  await assert.rejects(provider.compilePredicate({...request,looksLeft:0}));
  assert.doesNotMatch(bodies[2].messages[0].content,/"look":"dom"/);
});

// feature: stepActions/if
test('a popup that a probe opens is under the same guard and is closed again',{timeout:90000},async t=>{
  const f=await fixture(t);
  await f.compile([look('dom'),probe('hover','#pophover'),probe('open','#popopen'),probe('scroll')]);
  assert.equal(f.asked.at(-1).looked.length,4);
  assert.equal(f.seen.includes('GET /popup'),true,'the popup was opened');
  f.clean();
});

// feature: stepActions/if
test('a selector with a colon is a selector and not an address',{timeout:90000},async t=>{
  const f=await fixture(t);
  await f.compile([look('dom'),probe('open','a:nth-child(2)')]);
  assert.doesNotMatch(f.asked.at(-1).looked[1].refused??'',/address of a link|link of a DOM/);
  assert.match(f.asked.at(-1).looked[1].text??'',/probe failed/);
  f.clean();
});

// feature: stepActions/if
test('a site that renews its session cookie with every response answers every kind of probe and the compile completes',{timeout:90000},async t=>{
  const f=await fixture(t,{rolling:true});
  await f.compile([look('dom'),probe('scroll'),probe('get','/orders/123'),probe('open','/orders/123'),probe('open','/orders/125'),probe('hover','#tip')]);
  const looked=f.asked.at(-1).looked;
  assert.equal(looked.length,6);
  assert.deepEqual(looked.slice(1).map(row=>row.refused),[undefined,undefined,undefined,undefined,undefined]);
  assert.match(looked[2].text,/GET \/orders\/123 -> 200/);
  f.clean();
});

// feature: stepActions/if
test('a probe that writes local storage or sets cookies leaves the storage and the cookies of the visit as they were',{timeout:90000},async t=>{
  const f=await fixture(t,{start:'/storage'});
  await f.compile([look('dom'),probe('scroll'),probe('scroll'),probe('open','/orders/125'),probe('open','/orders/125')]);
  const looked=f.asked.at(-1).looked;
  assert.match(looked[1].dom,/store:xx/);
  assert.equal(looked[2].dom,looked[1].dom,'the second copy of the visit starts from the same storage: the probe wrote nowhere that the visit has');
  assert.doesNotMatch(looked[0].dom,/store:xx/);
  f.clean();
});
