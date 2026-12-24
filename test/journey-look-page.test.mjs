// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {domBytes,pageDom,pageImage,pageView,redactUrl,targetSelector,viewBytes} from '../dist/journey/page-look.js';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const secret='Amber Lantern 42';
const signal=()=>AbortSignal.timeout(30000);
let browser,server,base,pages={};

test.before(async()=>{
  if(!executablePath)return;
  server=createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(pages[req.url.split('?')[0]]??'');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  base='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath});
});
test.after(async()=>{await browser?.close();server?.close();});
const live=(name,fn)=>test(name,{skip:!executablePath,timeout:60000},fn);
async function open(t,html,path='/'){
  pages={'/':html,[path]:html,'/frame':'<p>Inside the frame</p><input value="frame-value">'};
  const page=await browser.newPage({viewport:{width:800,height:600}});
  t.after(()=>page.close());
  await page.goto(base+path);
  return page;
}

const leaky=`<title>Profile</title><meta name="token" content="meta-token-123">
<h1>Profile of Mira</h1>
<form action="/save?session=query-token-456">
 <label for="name">Name</label><input id="name" value="field-value-789">
 <label>Password <input type="password" value="${secret}"></label>
 <input type="hidden" name="csrf" value="hidden-token-abc">
 <textarea id="bio">textarea-content-def</textarea>
 <div contenteditable>editable-content-ghi</div>
 <div data-token="data-token-jkl" data-testid="answer-mno">Plain</div>
 <p>Your password is ${secret}</p><p>Split: Amber <b>Lantern</b> 42</p>
 <p title="${secret}">titled</p>
 <a href="/reset/aaaabbbbccccdddd1234?key=link-token-pqr#frag">Reset</a>
 <div data-runtime-ai-redact>redacted-block-stu</div>
 <!-- comment-vwx --><script>var x='script-yz0'</script><style>.a{content:'style-123'}</style>
 <button>Save</button>
</form><div id="host"></div><iframe src="/frame" width="200" height="80"></iframe>
<script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<button>Shadow button</button><input value="shadow-value">'</script>`;
const forbidden=['Amber','Lantern','meta-token','query-token','field-value','hidden-token','textarea-content',
  'editable-content','data-token','answer-mno','link-token','aaaabbbbccccdddd1234','redacted-block','comment-vwx','script-yz0','style-123','frame-value','shadow-value'];

live('view and DOM hold no value, secret, token or hidden content',async t=>{
  const page=await open(t,leaky);
  const seen=await pageView(page,[secret]);
  t.after(()=>seen.dispose());
  const {dom,parts}=await pageDom(page,[secret]);
  assert.equal(parts,1);
  for(const sent of [JSON.stringify(seen.view),dom])for(const word of forbidden)assert.ok(!sent.includes(word),word+' in '+sent);
  const text=seen.view.elements.join('\n');
  for(const word of ['heading "Profile of Mira"','textbox "Name"','textbox (password) "Password"','link "Reset"','button "Save"',
    'button "Shadow button"','(in a frame) text "Inside the frame"','[redacted]'])assert.ok(text.includes(word),word+' not in '+text);
  assert.ok(dom.includes('href="/reset/:redacted"'),dom);
  assert.ok(dom.includes('action="/save"'),dom);
});

live('view names states, options and the row of equal buttons, and writes a selector for one element',async t=>{
  const page=await open(t,`<table><tr><td>Ann Vale</td><td><button>Suspend</button></td></tr>
    <tr><td>Ben Cole</td><td><button>Suspend</button></td></tr></table>
    <label><input type="checkbox" checked> News</label><input type="checkbox" id="drawn" style="display:none"><label for="drawn">Terms</label>
    <select id="theme"><option>Light</option><option selected>Dark</option></select>
    <div onclick="1">Card</div><button disabled>Off</button><button>Only</button>
    <button id="menu" aria-expanded="false">Menu</button><button hidden>Ghost</button>`);
  const seen=await pageView(page,[]);
  t.after(()=>seen.dispose());
  const lines=seen.view.elements;
  const ref=part=>{const line=lines.find(item=>item.includes(part));assert.ok(line,part+' not in '+lines.join('\n'));return Number(/^\[(\d+)\]/.exec(line)[1]);};
  assert.ok(!lines.join().includes('Ghost'));
  ref('checkbox "News" checked');ref('checkbox "Terms" unchecked');ref('button "Off" disabled');ref('button "Menu" collapsed');ref('clickable "Card"');
  ref('select "theme" options: Light | Dark (default)');
  for(const [part,row] of [['button "Suspend" in "Ben Cole"','Ben Cole'],['button "Only"']]){
    const target=await seen.element(ref(part));
    const selector=await targetSelector(page,target,[]);
    if(!row){assert.deepEqual(selector,{role:'button',name:'Only'});continue;}
    assert.ok(selector.css.includes(row),selector.css);
    assert.equal(await page.locator(selector.css).count(),1);
  }
  assert.equal(await seen.element(999),undefined);
});

live('a long page is cut into parts, a part of it can be asked for, and the view keeps what can be used',async t=>{
  const page=await open(t,'<div id="cart"><p>In cart</p></div>'+Array.from({length:3000},(_,i)=>'<p class="row">Row number '+i+' of the long list</p>').join('')+'<button>Last</button>');
  const seen=await pageView(page,[]);
  t.after(()=>seen.dispose());
  assert.ok(seen.view.truncated);
  assert.ok(Buffer.byteLength(JSON.stringify(seen.view))<=viewBytes);
  assert.ok(seen.view.elements.some(line=>line.includes('button "Last"')));
  const first=await pageDom(page,[]);
  assert.ok(first.parts>1);
  let all='';
  for(let part=1;part<=first.parts;part++){
    const {dom}=await pageDom(page,[],{part});
    assert.ok(Buffer.byteLength(JSON.stringify(dom))<=domBytes);
    all+=dom;
  }
  assert.ok(all.includes('Row number 2999'));
  const cart=await pageDom(page,[],{css:'#cart'});
  assert.equal(cart.parts,1);
  assert.ok(cart.dom.includes('In cart')&&!cart.dom.includes('Row number'));
  await assert.rejects(pageDom(page,[],{part:first.parts+1}),/parts 1 to/);
});

// The share of dark pixels inside an element's box: a masked box is all black.
async function black(page,png,selector,offset=0){
  const box=await page.locator(selector).boundingBox();
  const image=PNG.sync.read(png);
  let dark=0,all=0;
  for(let y=Math.ceil(box.y+offset)+1;y<box.y+offset+box.height-1;y++)for(let x=Math.ceil(box.x)+1;x<box.x+box.width-1;x++){
    all++;
    if(image.data[4*(y*image.width+x)]<16)dark++;
  }
  return dark/all;
}

live('screenshots black out fields, frames and marked blocks, and paint no secret, also below the first screen',async t=>{
  const html=`<style>body{margin:20px;font:24px sans-serif}input,#low{display:block;width:300px;height:40px}</style>
    <input id="name" value="field-value"><input type="password" id="pass" value="${secret}"><h2 id="shown">Visible heading</h2>
    <div id="secret" style="width:300px;background:#fff">${secret}</div><iframe id="frame" src="/frame" width="200" height="80"></iframe>
    <div style="height:900px"></div><input id="low" value="low-value">`;
  const page=await open(t,html);
  const {png}=await pageImage(page,[secret],{signal:signal()});
  assert.equal(PNG.sync.read(png).height,600);
  for(const selector of ['#name','#pass','#frame'])assert.ok(await black(page,png,selector)>.99,selector);
  // The secret text is not painted: the box is blank or covered.
  const plain=await page.locator('#secret').boundingBox();
  const image=PNG.sync.read(png);
  const colours=new Set();
  for(let y=Math.ceil(plain.y)+2;y<plain.y+plain.height-2;y++)for(let x=Math.ceil(plain.x)+2;x<plain.x+plain.width-2;x++)colours.add(image.data[4*(y*image.width+x)]);
  assert.ok([...colours].every(value=>value===0||value===255),'secret text was painted: '+[...colours]);
  const full=await pageImage(page,[secret],{full:true,signal:signal()});
  assert.ok(PNG.sync.read(full.png).height>900);
  assert.ok(await black(page,full.png,'#low')>.99);
});

live('a screenshot over the size or height limit is cut to what one request may hold',async t=>{
  // Noise does not compress, so the full page is far over 2 MiB.
  const noise=await open(t,`<canvas width="780" height="3000"></canvas><script>const c=document.querySelector('canvas').getContext('2d'),
    d=c.createImageData(780,3000);for(let i=0;i<d.data.length;i++)d.data[i]=i%4===3?255:Math.random()*256;c.putImageData(d,0,0);</script>`);
  const big=await pageImage(noise,[],{full:true,signal:signal()});
  assert.deepEqual([big.cut,PNG.sync.read(big.png).height],[true,600]);
  assert.ok(big.png.length<=2*1024*1024,String(big.png.length));
  const tall=await open(t,'<div style="height:6000px"></div>');
  const long=await pageImage(tall,[],{full:true,signal:signal()});
  assert.deepEqual([long.cut,PNG.sync.read(long.png).height],[true,4096]);
});

test('a URL keeps no query, fragment, user name or secret-looking segment',()=>{
  const base='https://shop.test/a';
  assert.equal(redactUrl('/orders/7?token=x#y',base,[]),'/orders/7');
  assert.equal(redactUrl('https://me:pw@other.test/u/ann@example.org',base,[]),'https://other.test/u/:redacted');
  assert.equal(redactUrl('/k/hunter2',base,['hunter2']),'/k/:redacted');
  assert.equal(redactUrl('javascript:alert(1)',base,[]),'javascript::redacted');
});

const sentBy=async(page,extra=[])=>{
  const seen=await pageView(page,[]);
  const sent=[seen.view,(await pageDom(page,[])).dom];
  for(const css of extra)sent.push((await pageDom(page,[],{css})).dom);
  return {seen,sent:JSON.stringify(sent)};
};

live('repeated buttons beside fields and redacted blocks never take their context from them',async t=>{
  const page=await open(t,`<div><textarea>IBAN-note-alpha</textarea><button>Save</button></div>
    <div><div data-runtime-ai-redact>Salary-bravo</div><button>Save</button></div>
    <div><div contenteditable>Address-charlie</div><button>Save</button></div>
    <div><!-- comment-delta --><button>Save</button></div>
    <a href="#"><span data-runtime-ai-redact><img alt="Face-echo"></span></a>`);
  const {seen,sent}=await sentBy(page);
  t.after(()=>seen.dispose());
  for(const word of ['IBAN-note','Salary-bravo','Address-charlie','comment-delta','Face-echo'])assert.ok(!sent.includes(word),word+' in '+sent);
  // A selector of the field itself carries no value either.
  for(const [css,word] of [['textarea','IBAN-note'],['[contenteditable]','Address-charlie']]){
    const handle=await page.$(css);
    const selector=await targetSelector(page,{handle,role:'textbox',name:'',context:''},[]);
    assert.ok(selector&&!JSON.stringify(selector).includes(word),JSON.stringify(selector));
  }
});

live('a redacted or editable region stays hidden across shadow roots, frames, slots and labels',async t=>{
  const page=await open(t,`<div data-runtime-ai-redact><div id="red"></div><span id="name-of">Label-foxtrot</span>
      <iframe src="/inner" width="200" height="80"></iframe></div>
    <div contenteditable><div id="ced"></div></div>
    <div id="slotted"><span class="s">Slot-golf</span> Text-hotel</div>
    <button aria-labelledby="name-of">Pay</button>
    <script>const shadow=(id,html)=>document.getElementById(id).attachShadow({mode:'open'}).innerHTML=html;
      shadow('red','<p class="bal">Balance-india</p>');shadow('ced','<p class="ced">Draft-juliett</p>');
      shadow('slotted','<div data-runtime-ai-redact><slot></slot></div>');</script>`);
  pages['/inner']='<p class="inner">Frame-kilo</p>';
  await page.reload();
  const {seen,sent}=await sentBy(page,['.bal','.ced','.s','.inner']);
  t.after(()=>seen.dispose());
  for(const word of ['Label-foxtrot','Balance-india','Draft-juliett','Slot-golf','Text-hotel','Frame-kilo'])assert.ok(!sent.includes(word),word+' in '+sent);
  assert.ok(sent.includes('Pay'),sent);
});
