// tier: e2e
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const chrome=process.env.MINIPERF_TEST_CHROME;
const skip=!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable';
const password='tier-password-51';

// `saw(value)` on a page and these two steps report to the server what the browser really did.
const report=(name,value)=>({scriptEval:{code:`fetch('/saw/${name}',{method:'POST',body:String(${value})})`}});
const saved=(name,step)=>[{...step,save:'value'},{request:{method:'POST',url:'/saw/'+name,body:'${value}'}}];
const late="setTimeout(()=>document.querySelector('p').className='ready',400)";

// name: [page, steps on it, what the server must receive, a step that must fail, its reason]
const actions={
  go:['<script>saw(location.pathname)</script>',[],['/go'],{go:'ftp://127.0.0.1/'},/^step failed$/],
  back:['',[{go:'/other'},{back:true},report('back','location.pathname')],['/back']],
  forward:['',[{go:'/other'},{back:true},{forward:true},report('forward','location.pathname')],['/other']],
  reload:["<script>saw(performance.getEntriesByType('navigation')[0].type)</script>",[{reload:true}],['navigate','reload']],
  openWindow:['',[{openWindow:'/tab'},report('openWindow','location.pathname'),{closeWindow:true}],['/tab'],
    {openWindow:'ftp://127.0.0.1/'},/^step failed$/],
  switchWindow:['',[{openWindow:'/tab'},{switchWindow:0},report('switchWindow','location.pathname'),{closeWindow:1}],['/switchWindow'],
    {switchWindow:{target:7,timeout:'100ms'}},/^step failed$/],
  closeWindow:['<button onclick="tab=window.open(\'/tab\')">Open</button>',
    [{click:'button'},{switchWindow:1},{closeWindow:true},report('closeWindow','tab.closed')],['true'],{closeWindow:{target:9,timeout:'100ms'}},/^step failed$/],
  maximizeWindow:['',[report('maximizeWindow','innerWidth'),{maximizeWindow:true},report('maximizeWindow',"innerWidth+'x'+innerHeight")],['1280','1920x1080']],
  resizeWindow:['',[{resizeWindow:{width:640,height:480}},report('resizeWindow',"innerWidth+'x'+innerHeight"),{resizeWindow:{width:1920,height:1080}}],['640x480'],
    {resizeWindow:{width:0,height:480}},/^step failed$/],
  switchFrame:['<iframe name=pay srcdoc="<button onclick=parent.saw(\'inside\')>Pay</button>"></iframe>',
    [{switchFrame:'name=pay'},{click:'button'}],['inside'],{switchFrame:{css:'#none',timeout:'100ms'}},/timed out/],
  click:['<button onclick="saw(\'clicked\')">Buy</button>',[{click:{role:'button',name:'Buy'}}],['clicked'],
    {click:{css:'#none',timeout:'100ms'}},/not found/],
  doubleClick:['<button ondblclick="saw(\'twice\')">Buy</button>',[{doubleClick:'button'}],['twice'],
    {doubleClick:{css:'#none',timeout:'100ms'}},/not found/],
  contextClick:['<button oncontextmenu="saw(\'menu\')">Buy</button>',[{contextClick:'button'}],['menu'],
    {contextClick:{css:'#none',timeout:'100ms'}},/not found/],
  mouseDown:['<button onmousedown="saw(\'down\')">Buy</button>',[{mouseDown:'button'},report('mouseDown',"'then'"),{mouseUp:'button'}],['down','then']],
  mouseUp:['<button onmouseup="saw(\'up\')">Buy</button>',[{mouseDown:'button'},report('mouseUp',"'held'"),{mouseUp:'button'}],['held','up']],
  mouseOver:['<button style="margin:200px" onmouseover="saw(\'over\')">Menu</button>',[{mouseOver:'button'}],['over']],
  mouseOut:['<button style="margin:200px 400px" onmouseout="saw(\'out\')">Menu</button>',[{mouseOut:'button'}],['out']],
  hover:['<button style="margin:300px" onmouseenter="saw(\'hover\')">Menu</button>',[{hover:'button'}],['hover'],
    {hover:{css:'#none',timeout:'100ms'}},/not found/],
  submit:['<form method=post action=/saw/submit><input name=item value=tea></form>',[{submit:'form'}],['item=tea']],
  type:['<input oninput="saw(this.value)">',[{type:{css:'input',value:'green tea'}}],['green tea'],
    {type:{css:'#none',value:'tea',timeout:'100ms'}},/not found/],
  typeSecret:['<input type=password oninput="saw(this.value)">',[{typeSecret:{css:'input',value:'${secret.TIER_PASSWORD}'}}],[password],
    {typeSecret:{css:'#none',value:'${secret.TIER_PASSWORD}',timeout:'100ms'}},/not found/],
  keys:['<input onkeydown="saw(event.key)">',[{keys:{css:'input',key:'ArrowDown'}}],['ArrowDown']],
  press:['<input onkeydown="saw(event.key)">',[{press:{css:'input',key:'Enter'}}],['Enter'],{press:{css:'input',key:'NoSuchKey'}},/outcome uncertain/i],
  select:['<select onchange="saw(this.value)"><option>small<option value=l>large</select>',[{select:{css:'select',option:'large'}}],['l']],
  editContent:['<div contenteditable oninput="saw(this.innerText)">old</div>',[{editContent:{css:'div',value:'Draft'}}],['Draft']],
  drag:['<p id=one draggable=true>one</p><div id=two style="height:50px" ondragover="event.preventDefault()" ondrop="saw(\'dropped\')">two</div>',
    [{drag:{source:'#one',target:'#two'}}],['dropped'],{drag:{source:'#one',target:'#none',timeout:'100ms'}},/not found/],
  scroll:['<div style="height:4000px"></div><p>End</p>',[{scroll:'p'},report('scroll','scrollY>0')],['true']],
  check:['<input type=checkbox onchange="saw(this.checked)">',[{check:'input'}],['true']],
  uncheck:['<input type=checkbox checked onchange="saw(this.checked)">',[{uncheck:'input'}],['false']],
  dialog:['<button onclick="saw(prompt(\'Name?\'))">Ask</button>',[{dialog:{mode:'accept',prompt:'Ada'}},{click:'button'}],['Ada'],
    {dialog:'maybe'},/^step failed$/],
  upload:['<input type=file onchange="this.files[0].text().then(saw)">',[{upload:{css:'input',file:'receipt.txt'}}],['paid 12']],
  wait:[`<p>Table</p><script>${late}</script>`,[{wait:{css:'p.ready'}},report('wait',"document.querySelector('p').className")],['ready'],
    {wait:{css:'#none',timeout:'100ms'}},/timed out/],
  waitFor:[`<p>Table</p><script>${late}</script>`,[{waitFor:{css:'p:not(.ready)',condition:'notpresent'}},
    report('waitFor',"document.querySelector('p').className")],['ready'],{waitFor:{css:'p',condition:'notvisible',timeout:'100ms'}},/timed out/],
  pauseFor:['',[{scriptEval:{code:'since=performance.now()'}},{pauseFor:'300ms'},report('pauseFor','performance.now()-since>290')],['true']],
  scriptEval:['',[report('scriptEval','6*7')],['42'],{scriptEval:{code:"throw Error('no')"}},/^the page script threw: no$/],
  echoString:['',saved('echoString',{echoString:'Ready'}),['Ready']],
  storeString:['',saved('storeString',{storeString:{value:'Steady'}}),['Steady']],
  storeText:['<p>Two  books</p>',saved('storeText',{storeText:'p'}),['Two books']],
  read:['<a href=/cart>Cart</a>',saved('read',{read:{css:'a',attribute:'href'}}),['/cart']],
  storeAttribute:['<a href=/cart>Cart</a>',saved('storeAttribute',{storeAttribute:{css:'a',attribute:'href'}}),['/cart']],
  storeValue:['<input value=7>',saved('storeValue',{storeValue:'input'}),['7'],{storeValue:{css:'#none',timeout:'100ms'}},/timed out/],
  storeTitle:['<title>Orchard</title>',saved('storeTitle',{storeTitle:true}),['Orchard']],
  storeUrl:['',[{go:'/storeUrl?item=9'},...saved('storeUrl',{storeUrl:{queryParam:'item'}})],['9']],
  storeStorage:['<script>localStorage.cart=3</script>',saved('storeStorage',{storeStorage:{area:'local',key:'cart'}}),['3'],
    {storeStorage:{area:'disk',key:'cart'}},/^step failed$/],
  storeEval:['',saved('storeEval',{storeEval:{expression:"['a','b'].join('-')"}}),['a-b']],
  setCookie:['',[{setCookie:{cookie:'theme',value:'dark'}},{go:'/cookies/setCookie'}],['theme=dark']],
  storeCookie:["<script>document.cookie='lang=en'</script>",saved('storeCookie',{storeCookie:'lang'}),['en']],
  clearCookies:["<script>document.cookie='lang=en'</script>",[{clearCookies:true},{go:'/cookies/clearCookies'}],['none']],
  assertText:['<h1>Two  books</h1>',[{assertText:{css:'h1',expected:'Two books'}}],[],{assertText:{css:'h1',expected:'One book',timeout:'100ms'}},/text differs/],
  assertValue:['<input value=7>',[{assertValue:{css:'input',expected:'7'}}],[],{assertValue:{css:'input',expected:'8',timeout:'100ms'}},/text differs/],
  assertTitle:['<title>Orchard</title>',[{assertTitle:'Orchard'}],[],{assertTitle:{expected:'Orch',timeout:'100ms'}},/text differs/],
  assertPageContains:['<p>In stock</p>',[{assertPageContains:'stock'},{assertPageContains:{text:'sold out',negate:true}}],[],
    {assertPageContains:{text:'sold out',timeout:'100ms'}},/expected text not found/],
  assertEval:['',[{assertEval:{expression:'1<2'}}],[],{assertEval:{expression:'1>2'}},/assertion did not match/],
  screenshot:['<h1>Receipt</h1>',[{screenshot:'receipt.png'}],[],{screenshot:'receipt.txt'},/^step failed$/],
  download:['<a href=/file download>Get</a>',[{download:{css:'a',file:'ticket.txt'}}],[],{download:{css:'a',file:'ticket.txt'}},/^step failed$/],
};

const seen={},done=[];
let root,failures,output,code;
before(async()=>{
  if(skip)return;
  root=await mkdtemp(join(tmpdir(),'step-actions-'));
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    const [,area,name]=new URL(req.url,'http://localhost').pathname.split('/');
    if(area==='saw')(seen[name]??=[]).push(body);
    if(area==='cookies')(seen[name]??=[]).push(req.headers.cookie??'none');
    if(area==='done')done.push(name);
    if(area==='file')return res.writeHead(200,{'content-type':'text/plain'}).end('seat 4');
    res.writeHead(200,{'content-type':'text/html'}).end(
      `<script>window.saw=value=>fetch('/saw/${area}',{method:'POST',body:value,keepalive:true})</script>`+(actions[area.replace('-wrong','')]?.[0]??''));
  });
  await new Promise(ready=>server.listen(0,'127.0.0.1',ready));
  const baseURL='http://127.0.0.1:'+server.address().port;
  // One iteration per row in one browser. The rule lets the user go on after a failed row.
  const rows=Object.entries(actions).flatMap(([name,[,steps,,wrong]])=>[[name,steps],...wrong?[[name+'-wrong',[{...wrong,label:name+'-wrong'}]]]:[]]);
  await writeFile(join(root,'receipt.txt'),'paid 12');
  await writeFile(join(root,'actions.yaml'),stringify({baseURL,browser:{executablePath:chrome,timeout:'10s',device:'Desktop Chrome'},
    reporting:[{module:'passfail',criteria:['fail > 0%']}],
    execution:[{scenario:'actions',iterations:rows.length}],
    scenarios:{actions:{steps:rows.map(([row,steps],index)=>({if:'iteration.id == '+(index+1),
      then:[{go:'/'+row},...steps,{request:'/done/'+row}]}))}}}));
  try{
    const result=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','actions.yaml','--trust-tools','--secret','TIER_PASSWORD','--json','--output','out'],
      {cwd:root,env:{...process.env,TIER_PASSWORD:password},timeout:110000}).catch(error=>error);
    output=result.stdout+result.stderr;
    code=result.code;
    failures=JSON.parse(await readFile(join(root,'out/run-summary.json'),'utf8').catch(()=>assert.fail(output))).failures;
  }finally{server.closeAllConnections();server.close();}
},{timeout:120000});
after(async()=>{if(root)await rm(root,{recursive:true,force:true});});

// feature: stepActions/go stepActions/back stepActions/forward stepActions/reload stepActions/openWindow stepActions/switchWindow
// feature: stepActions/closeWindow stepActions/maximizeWindow stepActions/resizeWindow stepActions/switchFrame stepActions/click stepActions/doubleClick
// feature: stepActions/contextClick stepActions/mouseDown stepActions/mouseUp stepActions/mouseOver stepActions/mouseOut stepActions/hover
// feature: stepActions/submit stepActions/type stepActions/typeSecret stepActions/keys stepActions/press stepActions/select stepActions/editContent
// feature: stepActions/drag stepActions/scroll stepActions/check stepActions/uncheck stepActions/dialog stepActions/upload stepActions/wait
// feature: stepActions/waitFor stepActions/pauseFor stepActions/scriptEval stepActions/echoString stepActions/storeString stepActions/storeText
// feature: stepActions/read stepActions/storeAttribute stepActions/storeValue stepActions/storeTitle stepActions/storeUrl stepActions/storeStorage
// feature: stepActions/storeEval stepActions/setCookie stepActions/storeCookie stepActions/clearCookies stepActions/assertText
// feature: stepActions/assertValue stepActions/assertTitle stepActions/assertPageContains stepActions/assertEval
test('every browser action has its effect on the page, and a step that cannot act fails alone',{skip},async t=>{
  for(const [name,[,,expected,wrong,reason]] of Object.entries(actions))await t.test(name,()=>{
    assert.deepEqual(seen[name]??[],expected);
    assert.ok(done.includes(name),'the row did not finish');
    if(!wrong)return;
    assert.match(failures.find(({step})=>step===name+'-wrong')?.reason??'no failure',reason);
    assert.ok(!done.includes(name+'-wrong'),'the user went on after the failed step');
  });
  const expected=Object.keys(actions).filter(name=>actions[name][3]).map(name=>name+'-wrong');
  assert.deepEqual(failures.map(({step})=>step),expected);
  assert.equal(code,3,output);
});

// feature: stepActions/screenshot stepActions/download
test('screenshot and download leave private files, and no secret reaches the output',{skip},async()=>{
  const files=await readdir(join(root,'out'),{recursive:true});
  const read=name=>readFile(join(root,'out',files.find(file=>file.endsWith(name))??name));
  const image=await read('receipt.png');
  assert.equal(image.subarray(1,4).toString(),'PNG');
  assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[1920,1080]);
  assert.equal(String(await read('ticket.txt')),'seat 4');
  for(const file of files.filter(name=>name.endsWith('json')||name.endsWith('jsonl')))
    assert.ok(!String(await read(file)).includes(password),file);
  assert.ok(!output.includes(password));
});
