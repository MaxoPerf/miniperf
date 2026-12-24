// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchBrowser} from '../dist/journey/browser.js';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';

// TASK-2019: UNCERTAIN means input was delivered. Anything that fails before delivery is a retry-safe timeout.
const chrome=process.env.MINIPERF_TEST_CHROME;
const SECRET='s3cr3t-token';
const page=`<title>Uncertain</title>
<style>.wrap{position:relative;width:120px;height:30px}.wrap i{position:absolute;inset:0;background:#fff}</style>
<button id="b" onclick="window.clicked=(window.clicked||0)+1">b</button>
<button id="none" style="display:none" onclick="window.clicked=(window.clicked||0)+1">none</button>
<div class="wrap"><button id="cov" onclick="window.clicked=(window.clicked||0)+1">cov</button><i></i></div>
<button id="dis" disabled onclick="window.clicked=(window.clicked||0)+1" onmouseover="window.over=1">dis</button>
<button class="dup">1</button><button class="dup">2</button>
<input id="name"><input id="hid" style="display:none"><input id="dinp" disabled><input id="ro" readonly value="x">
<select id="sel"><option>a</option><option>b</option></select>
<select id="hsel" style="display:none"><option>a</option></select><select id="dsel" disabled><option>a</option></select>
<input id="box" type="checkbox"><input id="hbox" type="checkbox" style="display:none"><input id="hon" type="checkbox" checked style="display:none">
<a id="dl" href="/file.txt" download="got.txt">dl</a><a id="hdl" style="display:none" href="/file.txt" download="got.txt">hdl</a>
<div id="src" draggable="true">src</div><div id="dst" ondragover="event.preventDefault()" ondrop="event.preventDefault();window.dropped=1">dst</div>
<div id="hdst" style="display:none">hdst</div><div class="wrap"><div id="cdst">cdst</div><i></i></div>
<input id="hf" type="file" style="display:none" onchange="document.getElementById('log').textContent='file:'+this.files[0].name">
<button id="late" onclick="window.clicked=(window.clicked||0)+1">late</button><input id="linp"><select id="lsel"><option>a</option><option>b</option></select>
<button id="slow" style="display:none" onclick="window.clicked=(window.clicked||0)+1">slow</button>
<button id="nav" onclick="location='/hang'">nav</button>
<output id="log"></output>`;

async function fixture(t) {
  const server=createServer((req,res)=>{
    if(req.url.startsWith('/hang'))return; // never answers: the navigation a click starts cannot commit
    if(req.url==='/file.txt'){res.setHeader('content-disposition','attachment; filename=got.txt');return res.end('payload');}
    res.setHeader('content-type','text/html');
    res.end(page);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const dir=await mkdtemp(join(process.env.TMPDIR??tmpdir(),'uncertain-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {url:'http://127.0.0.1:'+server.address().port+'/',dir};
}

const reasons={missing:'not found',hidden:'hidden',covered:'covered or moving',disabled:'disabled',readonly:'not editable'};
const message=(action,reason,ms=700)=>`Browser ${action}: timed out after ${ms}ms waiting for the target (${reason}). The ${action} was not sent; safe to run again. Raise browser.timeout or fix the target.`;

for(const [name,options,skip] of [
  ['chrome',{executablePath:chrome},!chrome&&'Set MINIPERF_TEST_CHROME'],
  ['firefox',{},process.env.MINIPERF_TEST_FIREFOX==='0'&&'Firefox disabled'],
  ['webkit',{},!process.env.MINIPERF_TEST_WEBKIT&&'Set MINIPERF_TEST_WEBKIT=1 where Playwright WebKit is installed'],
]) {
  async function open(t,timeout='30s') {
    const {url,dir}=await fixture(t);
    const s=await launchBrowser(name,{...options,timeout,viewport:{width:800,height:600}},new AbortController().signal,dir);
    t.after(()=>s.close());
    await s.execute({go:url});
    return {s,url,dir,evaluate:expression=>s.page.evaluate(expression)};
  }
  // Error of a step that must fail, with the time it took.
  async function failure(s,step) {
    const start=Date.now();
    const error=await s.execute(step).then(()=>assert.fail('step passed'),e=>e);
    return {error,elapsed:Date.now()-start};
  }
  async function notSent(s,action,spec,reason,limit=700) {
    const {error,elapsed}=await failure(s,{[action]:{...(typeof spec==='string'?{target:spec}:spec),timeout:limit+'ms'}});
    assert.equal(error.name,'TimeoutError',`${action} ${JSON.stringify(spec)}: ${error.message}`);
    assert.equal(error.message,message(action,reason,limit));
    assert.ok(elapsed<=limit+1000,`took ${elapsed}ms`);
  }

  test(`P1 ${name}: trial-capable actions on a missing, hidden, covered or disabled target are not sent`,{skip,timeout:170000},async t=>{
    const {s,evaluate}=await open(t);
    const targets={missing:'#missing',hidden:'#none',covered:'#cov',disabled:'#dis'};
    for(const action of ['click','doubleClick','contextClick','check'])
      for(const [kind,css] of Object.entries(targets))
        await notSent(s,action,css,reasons[kind]);
    // The trial must never deliver the click it was only checking.
    assert.equal(await evaluate('window.clicked'),undefined);
    for(const [kind,file] of [['missing','#missing'],['hidden','#hdl']])
      await notSent(s,'download',{css:file,file:'x.txt'},reasons[kind]);
    for(const action of ['hover','mouseDown'])
      for(const kind of ['missing','hidden','covered'])
        await notSent(s,action,targets[kind],reasons[kind]);
  });

  test(`P1 ${name}: hover-class actions on a disabled control keep working`,{skip},async t=>{
    const {s}=await open(t);
    for(const action of ['hover','mouseOver','mouseOut','mouseDown','mouseUp'])await s.execute({[action]:'#dis'});
  });

  test(`P1 ${name}: array targets of hover and check go through the boundary`,{skip},async t=>{
    const {s}=await open(t);
    // An array with no match at all keeps the generic pick timeout (out of scope); a present but unusable match is gated.
    for(const [action,targets] of [['hover',[{css:'#none'},{css:'#hdst'}]],['check',[{css:'#hbox'},{css:'#none'}]]]) {
      const {error}=await failure(s,{[action]:{target:targets,timeout:'700ms'}});
      assert.equal(error.name,'TimeoutError');
      assert.equal(error.message,message(action,'hidden'));
    }
  });

  test(`P1 ${name}: drag gates the source and the target`,{skip},async t=>{
    const {s,evaluate}=await open(t);
    for(const [kind,dst] of [['missing','#nothing'],['hidden','#hdst'],['covered','#cdst']])
      await notSent(s,'drag',{source:'#src',target:dst},reasons[kind]);
    await notSent(s,'drag',{source:'#missing',target:'#dst'},'not found');
    await s.execute({drag:{source:'#src',target:'#dst'}});
    assert.equal(await evaluate('window.dropped'),1);
  });

  test(`P1 ${name}: state-wait actions fail as not sent`,{skip,timeout:170000},async t=>{
    const {s}=await open(t);
    for(const action of ['type','typeSecret','editContent']) {
      for(const [kind,css] of [['missing','#missing'],['hidden','#hid'],['disabled','#dinp'],['readonly','#ro']])
        await notSent(s,action,{css,value:'v'},reasons[kind]);
    }
    for(const [kind,css] of [['missing','#missing'],['hidden','#hsel'],['disabled','#dsel']])
      await notSent(s,'select',{css,option:'a'},reasons[kind]);
    for(const action of ['scroll','submit'])await notSent(s,action,'#missing','not found');
    for(const action of ['press','keys'])await notSent(s,action,{css:'#missing',key:'a'},'not found');
    await notSent(s,'upload',{css:'#missing',file:'x.txt'},'not found');
  });

  test(`P1 ${name}: a hidden file input still accepts an upload`,{skip},async t=>{
    const {s,dir,evaluate}=await open(t);
    const file=join(dir,'up.txt');await writeFile(file,'x');
    await s.execute({upload:{css:'#hf',file}});
    assert.equal(await evaluate("document.getElementById('log').textContent"),'file:up.txt');
  });

  test(`P1 ${name}: a control that becomes ready within the budget is not failed early`,{skip,timeout:60000},async t=>{
    const {s,evaluate}=await open(t);
    const later=(_,change)=>evaluate(`setTimeout(()=>{${change}},600)`);
    await evaluate("for(const id of ['late','linp','lsel'])document.getElementById(id).disabled=true");
    await later('late',"document.getElementById('late').disabled=false");
    await s.execute({click:{target:'#late',timeout:'3s'}});
    await evaluate("document.getElementById('linp').disabled=true");
    await later('linp',"document.getElementById('linp').disabled=false");
    await s.execute({type:{target:'#linp',value:'v',timeout:'3s'}});
    assert.equal(await evaluate("document.getElementById('linp').value"),'v');
    await later('lsel',"document.getElementById('lsel').disabled=false");
    await s.execute({select:{css:'#lsel',option:'b',timeout:'3s'}});
    assert.equal(await evaluate("document.getElementById('lsel').value"),'b');
    // A target that appears after one second: the wait is preserved.
    const start=Date.now();
    await evaluate("setTimeout(()=>{document.getElementById('slow').style.display='block'},1000)");
    await s.execute({click:{target:'#slow',timeout:'3s'}});
    assert.ok(Date.now()-start>=900);
    assert.equal(await evaluate('window.clicked'),2);
  });

  test(`P1 ${name}: check and uncheck of a control already in the requested state are not gated`,{skip,timeout:60000},async t=>{
    const {s,evaluate}=await open(t);
    await s.execute({check:{target:'#hon',timeout:'15s'}});
    await s.execute({uncheck:{target:'#hbox',timeout:'15s'}});
    assert.equal(await evaluate("document.getElementById('hon').checked"),true);
    assert.equal(await evaluate("document.getElementById('hbox').checked"),false);
    // A change that is still needed keeps the gate.
    await notSent(s,'check','#hbox',reasons.hidden);
    await notSent(s,'uncheck','#hon',reasons.hidden);
  });

  test(`P1 ${name}: a control already in the requested state is recognised while the page is busy`,{skip,timeout:60000},async t=>{
    const {s,evaluate}=await open(t);
    // The page cannot answer for 1.5 s, longer than one state probe: the shortcut must ask again, not enter the visibility gate.
    await evaluate("setTimeout(()=>{const end=Date.now()+1500;while(Date.now()<end);},0)");
    const start=Date.now();
    await s.execute({check:{target:'#hon',timeout:'10s'}});
    assert.ok(Date.now()-start<8000,'took '+(Date.now()-start)+'ms');
    assert.equal(await evaluate("document.getElementById('hon').checked"),true);
  });

  test(`P1 ${name}: strict-mode and invalid selectors are failures, not uncertain`,{skip},async t=>{
    const {s}=await open(t);
    for(const target of ['.dup','css=[[[']) {
      const {error}=await failure(s,{click:{target,timeout:'700ms'}});
      assert.ok(!['UncertainError','TimeoutError'].includes(error.name),`${target}: ${error.name} ${error.message}`);
    }
  });

  test(`P1 ${name}: a click whose navigation never commits stays uncertain`,{skip},async t=>{
    // Playwright asks only Chrome for pending navigations after a click. The others may report one too late, and then the click passes.
    let error;
    for(let attempts=name==='chrome'?1:5;!error&&attempts;attempts--){
      const {s}=await open(t);
      error=await s.execute({click:{target:'#nav',timeout:'1s'}}).then(()=>undefined,e=>e);
    }
    assert.equal(error?.name,'UncertainError');
    assert.equal(error.message,'Browser click: outcome uncertain. Check effects before retrying.');
  });

  test(`P1 ${name}: messages carry no selector, URL query or value`,{skip},async t=>{
    const {s,url}=await open(t);
    await s.execute({go:url+'?token='+SECRET});
    for(const [action,spec] of [['click','#missing-'+SECRET],['type',{css:'#missing-'+SECRET,value:SECRET}],['typeSecret',{css:'#ro',value:SECRET}]]) {
      const {error}=await failure(s,{[action]:{...(typeof spec==='string'?{target:spec}:spec),timeout:'700ms'}});
      assert.equal(error.name,'TimeoutError');
      assert.ok(!error.message.includes(SECRET)&&!error.message.includes('token='),error.message);
    }
  });

  test(`P1 ${name}: the sample row carries the not-sent text and other timeouts stay generic`,{skip,timeout:60000},async t=>{
    const {url,dir}=await fixture(t);
    const run=async(step,label)=>{
      const out=join(dir,label);
      const file=join(dir,label+'.yaml');
      const yaml=`version: 1
browser: {name: ${name==='chrome'?'chrome':name}${name==='chrome'?`, executablePath: "${chrome}"`:''}}
scenarios:
  shop:
    steps:
      - go: ${url}
      - ${step}
`;
      await writeFile(file,yaml);
      await executeProject(parseProject(yaml,file),{directory:out,trustTools:true,signal:new AbortController().signal}).catch(()=>{});
      const rows=async name=>(await readFile(join(out,name),'utf8')).trim().split('\n').map(JSON.parse);
      return {errors:await rows('maxoperf-errors.ldjson'),outcomes:await rows('journey-outcomes.jsonl')};
    };
    const sent=await run('click: {target: "#missing", timeout: 700ms}','single');
    assert.equal(sent.errors.at(-1).responseMessage,message('click','not found'));
    assert.equal(sent.errors.at(-1).responseCode,'TIMED_OUT');
    assert.ok(sent.outcomes.some(row=>row.outcome==='timed_out'));
    assert.ok(!sent.outcomes.some(row=>row.outcome==='uncertain'));
    const generic=await run('click: {locators: [{css: "#missing"}, {css: "#alsomissing"}], timeout: 700ms}','array');
    assert.equal(generic.errors.at(-1).responseMessage,'Journey action timed out');
  });
}

// Chrome only.
const chromeOnly={skip:!chrome&&'Set MINIPERF_TEST_CHROME',timeout:60000};
const slow=async(t,step)=>{
  const {url,dir}=await fixture(t);
  const s=await launchBrowser('chrome',{executablePath:chrome,timeout:'6s',viewport:{width:800,height:600}},new AbortController().signal,dir);
  t.after(()=>s.close());
  await s.execute({go:url});
  await s.page.evaluate('(function f(){const t=performance.now();while(performance.now()-t<80);requestAnimationFrame(f)})()');
  const start=Date.now();
  await s.execute(step);
  assert.ok(Date.now()-start<5500,`took ${Date.now()-start}ms`);
  assert.equal(await s.page.evaluate('window.clicked'),1);
};
test('P1 chrome: a page with slow animation frames does not starve the hover trial',chromeOnly,t=>slow(t,{click:{target:'#b'}}));
test('P1 chrome: a covered first alternative fails over to the next one quickly',chromeOnly,async t=>{
  const {url,dir}=await fixture(t);
  const s=await launchBrowser('chrome',{executablePath:chrome,timeout:'6s',viewport:{width:800,height:600}},new AbortController().signal,dir);
  t.after(()=>s.close());
  await s.execute({go:url});
  await s.page.evaluate("for(const id of ['cov','b'])document.getElementById(id).addEventListener('click',()=>{window.which=id})");
  const start=Date.now();
  await s.execute({click:{target:[{css:'#cov'},{css:'#b'}]}});
  assert.ok(Date.now()-start<3000,`took ${Date.now()-start}ms`);
  assert.equal(await s.page.evaluate('window.which'),'b');
});
