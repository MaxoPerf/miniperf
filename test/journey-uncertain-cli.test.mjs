// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {stringify} from 'yaml';

// TASK-2019 AC9: an ex.yaml-shaped guest checkout compiles through the CLI and runs frozen;
// a stale click in the compiled lock is reported as not sent, never as UNCERTAIN.
const chrome=process.env.MINIPERF_TEST_CHROME;
const skip=!chrome&&'Set MINIPERF_TEST_CHROME';
const card={click:{css:'[data-testid="product-card-eco-handbook"] a:not([aria-hidden])'}};
const title={assertText:{css:'h1',expected:'Eco Handbook'}};
const photo=timeout=>({wait:{css:'img[alt="Eco Handbook"]',condition:'visible',timeout}});
const type=(id,value)=>({type:{css:'#checkout-'+id,value}});
const next={click:{css:'[data-testid="checkout-next"]'}};
const checkout=[{click:{css:'[data-testid="add-to-cart"]'}},
  {wait:{css:'[data-testid="nav-cart"][aria-label="Cart, 1 items"]',condition:'visible',timeout:'30s'}},
  {click:{css:'[data-testid="nav-cart"][aria-label="Cart, 1 items"]'}},
  {assertText:{css:'[data-testid="cart-subtotal"]',expected:'$73.42'}},{click:{css:'a[href="/checkout"]'}},
  type('full-name','Test Shopper'),type('address','123 Demo Street'),type('city','Springfield'),type('postal','12345'),type('country','US'),next,
  type('card','DEMO-1234'),type('expiry','12/30'),type('cvv','000'),next,
  {assertText:{css:'h2',expected:'Review your order'}},{click:{css:'[data-testid="checkout-place-order"]'}},
  {assertText:{css:'[data-testid="order-confirmation"] h1',expected:'Order Confirmed!'}}];
const directive='# MaxoMart guest store\n\nThe demo store accepts fictional data only. Its mock card format is DEMO followed by a hyphen and four digits.\n';

const page=body=>'<!doctype html><title>MaxoMart</title>'+body;
const field=(id,label)=>`<label>${label}<input id="checkout-${id}"></label>`;
const pages={
  '/catalog':page('<div data-testid="product-card-eco-handbook"><a aria-hidden="true" tabindex="-1" href="/product"></a><a href="/product">Eco Handbook</a></div>'),
  '/product':page(`<h1>Eco Handbook</h1><img alt="Eco Handbook" width="40" height="40" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
    <button data-testid="add-to-cart" onclick="const n=document.querySelector('[data-testid=nav-cart]');n.setAttribute('aria-label','Cart, 1 items')">Add</button>
    <a data-testid="nav-cart" aria-label="Cart, 0 items" href="/cart">Cart</a>`),
  '/cart':page('<p data-testid="cart-subtotal">$73.42</p><a href="/checkout">Checkout</a>'),
  '/checkout':page(`<main id="m"></main><script>
    const steps=['${field('full-name','Name')}${field('address','Address')}${field('city','City')}${field('postal','Postal')}${field('country','Country')}<button data-testid="checkout-next">Next</button>',
      '${field('card','Card')}${field('expiry','Expiry')}${field('cvv','CVV')}<button data-testid="checkout-next">Next</button>',
      '<h2>Review your order</h2><button data-testid="checkout-place-order">Place order</button>'];
    let i=0;const show=()=>{m.innerHTML=steps[i];const b=m.querySelector('[data-testid=checkout-next]');if(b)b.onclick=()=>{i++;show();};
      const p=m.querySelector('[data-testid=checkout-place-order]');if(p)p.onclick=()=>{location.href='/confirmed';};};show();</script>`),
  '/confirmed':page('<div data-testid="order-confirmation"><h1>Order Confirmed!</h1></div><span data-testid="order-id">MM-1</span>'),
};

async function project(t,{stale}) {
  const root=await mkdtemp(join(process.env.TMPDIR??tmpdir(),'uncertain-cli-'));
  const shop=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    res.writeHead(pages[path]?200:404,{'content-type':'text/html'}).end(pages[path]??'missing');
  });
  const replies=[[card],[title,photo('15s')],stale?[card,title,photo('30s'),...checkout]:checkout];
  const prompts=[];
  const ai=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;
    prompts.push(raw);
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:replies[prompts.length-1],left:[]})}}]}));
  });
  for(const s of [shop,ai]){s.listen(0,'127.0.0.1');await once(s,'listening');}
  t.after(async()=>{for(const s of [shop,ai]){s.closeAllConnections();s.close();}await rm(root,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+shop.address().port;
  await writeFile(join(root,'maxomart.md'),directive);
  await writeFile(join(root,'miniperf.yaml'),stringify({version:1,name:'MaxoMart guest checkout',
    browser:{name:'chrome',executablePath:chrome,timeout:stale?'2s':'15s',viewport:{width:1280,height:800}},
    scenarios:{guest:{directives:[{file:'maxomart.md'}],steps:[{go:origin+'/catalog?category=Books'},
      {ai:'Open Eco Handbook'},{ai:'Check the title and wait up to 15s for the photo'},{ai:{instruction:'Perform checkout',data:'synthetic',directives:['Guest only','Verify $73.42']}}]}}}));
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],
    {cwd:root,timeout:120000,env:{...process.env,GOLDEN_KEY:'k'}}).then(r=>({code:0,...r}),e=>({code:e.code,stdout:e.stdout,stderr:e.stderr}));
  const compiled=await cli('compile','--provider','local','--model','m','--endpoint','http://127.0.0.1:'+ai.address().port+'/v1/chat/completions','--api-key-env','GOLDEN_KEY');
  assert.equal(compiled.code,0,compiled.stdout+compiled.stderr);
  assert.equal(prompts.length,3);
  return {root,cli,prompts};
}
const jsonl=async(root,prefix)=>{
  const name=(await readdir(join(root,'out'))).find(f=>f.startsWith(prefix));
  return (await readFile(join(root,'out',name),'utf8')).trim().split('\n').map(JSON.parse);
};

test('compiled guest checkout runs frozen: exit 0, no repeated prefix, no warning',{skip,timeout:170000},async t=>{
  const {root,cli,prompts}=await project(t,{stale:false});
  assert.match(prompts[2],/Earlier steps in this scenario/);
  const lock=await readFile(join(root,'miniperf.lock.yaml'),'utf8').catch(()=>readFile(join(root,'ex.lock.yaml'),'utf8'));
  assert.doesNotMatch(lock,/product-card-eco-handbook[\s\S]*product-card-eco-handbook/);
  assert.match(lock.split('steps[3]')[1],/- click:\s+css: '\[data-testid="add-to-cart"\]'/);
  const run=await cli('run','--frozen','--trust-tools','--output','out');
  assert.equal(run.code,0,run.stdout+run.stderr);
  assert.doesNotMatch(run.stdout+run.stderr,/repeat earlier steps|UNCERTAIN/);
});

test('a stale click exits 1 with the not-sent text, timed_out then skipped rows and the docs link',{skip,timeout:170000},async t=>{
  const {root,cli}=await project(t,{stale:true});
  const run=await cli('run','--frozen','--trust-tools','--output','out');
  assert.equal(run.code,1,run.stdout+run.stderr);
  const text=run.stdout+run.stderr;
  assert.match(text,/TIMED_OUT/);
  assert.match(text,/Browser click: timed out after \d+ms waiting for the target \(not found\)\. The click was not sent; safe to run again\. Raise browser\.timeout or fix the target\./);
  assert.match(text,/docs\/errors\.md#timed_out/);
  assert.doesNotMatch(text,/UNCERTAIN/);
  const errors=await jsonl(root,'maxoperf-errors');
  assert.match(errors[0].responseMessage,/^Browser click: timed out after \d+ms waiting for the target \(not found\)\. The click was not sent; safe to run again\. Raise browser\.timeout or fix the target\.$/);
  assert.ok(text.includes(errors[0].responseMessage));
  const rows=(await jsonl(root,'journey-outcomes')).filter(r=>r.sampleKind==='step');
  const failAt=rows.findIndex(r=>r.outcome==='timed_out');
  assert.ok(failAt>=0&&rows.length-failAt>2);
  assert.ok(rows.slice(failAt+1).every(r=>r.outcome==='skipped'));
  assert.ok(rows.slice(0,failAt).every(r=>r.outcome==='pass'));
  assert.ok(!JSON.stringify(rows).includes('uncertain'));
});
