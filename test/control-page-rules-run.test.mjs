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

// The page has what each kind of test reads. The click on Add changes the text that the While and Until read.
const page=origin=>'<title>Cart shop</title><h1>Cart</h1><p id="n">count 0</p><button id="add" onclick="window.cnt=(window.cnt||0)+1;document.getElementById(\'n\').textContent=\'count \'+window.cnt;fetch(\'/hit\')">Add</button>'+
  '<button disabled>Pay now</button><label><input type="checkbox" checked> Remember me</label><input aria-label="Email" value="ada@example.com">'+
  '<button style="display:none">Close promo</button><a href="/a">Home</a><a href="/b">Help</a><a href="/c">Terms</a><p>Order q7</p>';
const kinds=[
  [{kind:'element',role:'button',name:'Add'},true],
  [{kind:'element',role:'button',name:'Add',not:true},false],
  [{kind:'element',role:'button',name:'Close promo',is:'visible'},false],
  [{kind:'element',role:'button',name:'Close promo',is:'visible',not:true},true],
  [{kind:'element',role:'button',name:'Close promo',is:'present'},true],
  [{kind:'element',role:'button',name:'Pay now',is:'enabled'},false],
  [{kind:'element',role:'button',name:'Add',is:'enabled'},true],
  [{kind:'element',role:'checkbox',name:'Remember me',is:'checked'},true],
  [{kind:'says',role:'heading',name:'Cart',contains:'Cart'},true],
  [{kind:'value',role:'textbox',name:'Email',op:'equals',text:'ada@example.com'},true],
  [{kind:'value',role:'textbox',name:'Email',op:'contains',text:'bob'},false],
  [{kind:'text',contains:'Order q7'},true],[{kind:'text',contains:'Order q7',not:true},false],
  [{kind:'page',field:'title',op:'equals',text:'Cart shop'},true],[{kind:'page',field:'url',op:'endsWith',text:'/nowhere'},false],[{kind:'page',field:'url',op:'contains',text:'/shop',not:true},false],
  [{kind:'count',role:'link',op:'==',n:3},true],[{kind:'count',role:'link',op:'>',n:3},false],
];

for(const driver of ['playwright','selenium','k6-browser'])test(driver+' reads each new kind of page rule in an If, a While and an Until, true and false',
  {skip:missingBrowserDriver(driver)||!process.env.MINIPERF_TEST_CHROME,timeout:150000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'page-rule-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const visits=[];
  const shop=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    visits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(req.url==='/hit'?'ok':page());
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const go=path=>({go:'http://127.0.0.1:'+shop.address().port+path});
  const answers=new Map();
  const steps=[go('/shop'),...kinds.flatMap((_,at)=>[{if:{ai:'Question '+at+'?',mode:'compiled'},then:[go('/yes'+at)],else:[go('/no'+at)]},go('/shop')]),
    {while:{ai:'While not three?',mode:'compiled'},maxAttempts:5,timeout:'20s',interval:'50ms',do:[{click:{css:'#add'}}]},
    {repeat:5,until:{ai:'Until six?',mode:'compiled'},timeout:'20s',interval:'50ms',steps:[{click:{css:'#add'}}]}];
  kinds.forEach(([test],at)=>answers.set('Question '+at+'?',test));
  answers.set('While not three?',{kind:'text',contains:'count 3',not:true});
  answers.set('Until six?',{kind:'text',contains:'count 6'});
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
  await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async request=>({kind:'compiled',predicate:{version:2,domain:'browser',cases:[{test:answers.get(request.question),value:true}]}})}});
  visits.length=0;
  const receipts=[];
  try{await runJourney(file,{signal:t.signal,directory:join(dir,'run'),frozen:true,strictReplay:true,allowGenerated:true,sample:()=>{},onRuntimeReceipt:row=>receipts.push(row)});}
  catch(error){throw Error(error.message+' '+JSON.stringify(receipts.filter(row=>row.outcome&&row.outcome!=='passed'))+' visits '+visits.join(' ')+' decisions '+JSON.stringify(receipts.filter(row=>row.event==='decision'&&row.path==='steps[19]').map(row=>[row.attempt,row.value])));}
  const taken=visits.filter(path=>/^\/(?:yes|no)\d+$/.test(path));
  assert.deepEqual(taken,kinds.map(([,expected],at)=>(expected?'/yes':'/no')+at),'each rule took the branch that the page says');
  // Three clicks end the While, and three more end the Until: the rules were read again on every attempt.
  assert.equal(visits.filter(path=>path==='/hit').length,6);
});

test('a lock with a rule of version 2 is read by the lock schema 1.6.0 and refused by 1.5.0 with a reason',()=>{
  return import('../dist/schemas/index.js').then(({validate,inferVersion})=>{
    const control=version=>({version:1,compiler:'1.0.0',scenarios:{main:{sourceHash:'a',steps:[],controls:[{id:'c',path:'steps[0]',sourceHash:'a',outputHash:'b',provider:'p',mode:'compiled',
      predicate:version===2?{version:2,domain:'browser',cases:[{test:{kind:'count',role:'link',op:'>',n:2},value:true}]}:{version:1,domain:'browser',cases:[{test:{kind:'text',contains:'a'},value:true}]}}]}}});
    assert.deepEqual(validate('journey-lock','1.6.0',control(2)),[]);
    assert.match(validate('journey-lock','1.5.0',control(2))[0],/require journey-lock 1.6.0/);
    assert.equal(inferVersion('journey-lock',control(2)),'1.6.0');
    assert.notEqual(inferVersion('journey-lock',control(1)),'1.6.0','a lock of version 1 rules keeps the oldest version that reads it');
  });
});
