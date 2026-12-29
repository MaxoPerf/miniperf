// tier: integration
// What a compile of lines does before and beside the AI: saved flows, written expressions, unnamed secrets and busy pages.
import {written} from '../dist/journey/deterministic.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileLines} from '../dist/compiler/server.js';
import {compileJourney} from '../dist/journey/api.js';
import {launchBrowser} from '../dist/journey/browser.js';

const page='<title>Shop</title><h1>Welcome</h1><label>Password <input id="pw" type="password"></label>'+
  '<button onclick="window.clicks=(window.clicks||0)+1">Sign in</button>'+
  '<button onclick="box.setAttribute(\'aria-busy\',true);setTimeout(()=>box.removeAttribute(\'aria-busy\'),700)">Save</button>'+
  '<button onclick="box.setAttribute(\'aria-busy\',true)">Load</button><div id="box">List</div>';

async function shop(t){
  const server=createServer((_,response)=>{response.setHeader('content-type','text/html');response.end(page);}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  await browser.page.goto(base);
  return {base,page:browser.page,signal:control.signal};
}
/** Answers a line by the button it names, and says which lines mean the flow Login. */
function provider(flows=[]){
  const log={compiled:[],asked:[]};
  return {log,
    ask:async(_,data)=>{
      log.asked.push(JSON.parse(data));
      return {matches:JSON.parse(data).lines.filter(line=>/log in/i.test(line.text)).map(line=>({lineId:line.lineId,flows}))};
    },
    compile:async(instruction,_,evidence)=>{
      const text=String(instruction).split('\n').at(-1);
      log.compiled.push(text);
      if(/\$\{secret\.(\w+)\}/.test(text))return [{type:{css:evidence?.forms?.[0]?.css??'#pw',value:'${secret.'+/\$\{secret\.(\w+)\}/.exec(text)[1]+'}'}},{done:true}];
      const click={click:{role:'button',name:/Sign in|Save|Load/.exec(text)?.[0]??'Sign in'}};
      return [click,{done:true}];
    }};
}
const lines=(...texts)=>texts.map((text,i)=>({lineId:'l'+(i+1),text}));
const run=(w,texts,more)=>compileLines({lines:lines(...texts),page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},
  onEvent(){},signal:w.signal,...more});

const login={name:'Login',description:'Sign in to the shop',parameters:{user:{type:'string',default:'bob'}},lines:[{lineId:'f1',text:'Click Sign in'}]};

test('a sentence that means a saved flow asks, and the flow runs only after use',{timeout:90_000},async t=>{
  const w=await shop(t),ai=provider([{name:'Login',with:{user:'ann'}}]);
  const ask=answers=>run(w,['Log in as Ann'],{flows:[login],provider:ai,answers});
  const [first]=(await ask()).lines;
  assert.equal(first.status,'question');
  assert.deepEqual(first.question,{id:first.question.id,kind:'flow',text:'Use the flow "Login" with user ann?',choices:[
    {id:'use',label:'Use Login',use:'Login',with:{user:'ann'}},{id:'no',label:'No, compile the sentence'}]});
  assert.deepEqual(ai.log.compiled,[],'nothing is compiled before the answer');

  const used=await ask({[first.question.id]:'use'});
  assert.equal(used.lines[0].status,'compiled',used.lines[0].error);
  assert.deepEqual(used.lines[0].steps,[{click:{role:'button',name:'Sign in'}}]);
  assert.deepEqual(ai.log.compiled,[],'the steps are those of the flow, and its sentence needs no AI');

  const before=ai.log.asked.length;
  const refused=await ask({[first.question.id]:'no'});
  assert.equal(refused.lines[0].question,undefined);
  assert.equal(ai.log.compiled.at(-1),'Log in as Ann','the sentence itself is compiled');
  assert.equal(ai.log.asked.length,before,'a refused flow is not asked about again');
});

test('no flows, no extra call; a failed comparison compiles the sentence and says so',{timeout:90_000},async t=>{
  const w=await shop(t),ai=provider();
  await run(w,['Click Sign in'],{provider:ai});
  assert.equal(ai.log.asked.length,0);
  const events=[];
  const out=await run(w,['Log in with the Sign in button'],{flows:[login],provider:{...ai,ask:async()=>{throw Error('no answer');}},onEvent:event=>events.push(event)});
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.match(events.find(event=>event.type==='activity'&&/saved flows/.test(event.activity)).activity,/no answer/);
});

test('a written expression is compiled without the AI',{timeout:90_000},async t=>{
  const w=await shop(t),ai=provider();
  const out=await run(w,['Assert in JavaScript that document.title === "Shop"','use JavaScript to remember document.title as @name'],{provider:ai});
  assert.deepEqual(out.lines.map(line=>line.steps),[[{assertEval:{expression:'document.title === "Shop"',vars:{}}}],
    [{storeEval:{expression:'document.title',vars:{}},save:'name'}]],JSON.stringify(out.lines));
  assert.deepEqual(ai.log.compiled,[]);
});

test('an unnamed secret is asked for, never guessed, and a noun before a reference is no value',{timeout:90_000},async t=>{
  const w=await shop(t),ai=provider(),secrets=[{name:'PASS',value:'hunter2-hunter2'}];
  const [first]=(await run(w,['Type the password into #pw'],{provider:ai,secrets})).lines;
  assert.deepEqual(first.question,{id:first.question.id,text:'Which secret is the password?',choices:[{id:'PASS',label:'PASS'}]});
  assert.deepEqual(ai.log.compiled,[]);
  const out=await run(w,['Type the password into #pw'],{provider:ai,secrets,answers:{[first.question.id]:'PASS'}});
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.equal(await w.page.inputValue('#pw'),'hunter2-hunter2');
  const noun=await run(w,['Type secrets using ${secret.PASS} into #pw'],{provider:ai,secrets});
  assert.equal(noun.lines[0].status,'compiled',noun.lines[0].error);
});

test('a busy page is waited out, and one that stays busy ends the line after the limit',{timeout:90_000},async t=>{
  const w=await shop(t);
  const saved=await run(w,['Click Save','Click Sign in'],{provider:provider(),busyTimeout:5_000});
  assert.deepEqual(saved.lines[0].steps.at(-1),{wait:{css:'[aria-busy="true"]',condition:'notvisible',timeout:'5s'}},JSON.stringify(saved.lines));
  assert.equal(saved.lines[1].steps.length,1);
  await w.page.reload();
  const started=Date.now();
  const stuck=await run(w,['Click Load','Click Sign in'],{provider:provider(),busyTimeout:600});
  assert.deepEqual(stuck.lines.map(line=>[line.status,line.steps.length]),[['compiled',1],['compiled',1]]);
  assert.ok(Date.now()-started<20_000);
});

test('a compile on a terminal asks about a flow of the project once, and writes nothing on use',{timeout:120_000},async t=>{
  const w=await shop(t);
  const dir=await mkdtemp(join(tmpdir(),'flow-question-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'flows'));
  await writeFile(join(dir,'flows','Login.yaml'),'description: Sign in to the shop\nsteps:\n  - click: {role: button, name: Sign in}\n');
  const file=join(dir,'shop.yaml');
  await writeFile(file,'execution:\n  - scenario: main\n    iterations: 1\nscenarios:\n  main:\n    steps:\n      - go: '+w.base+'/\n      - ai: Log in to the shop\n');
  const asked=[];
  const compile=(choice,more={})=>compileJourney(file,{signal:w.signal,live:true,trustTools:true,sharePage:true,browsers:['chromium'],compileProvider:provider([{name:'Login'}]),
    askUser:async question=>{asked.push(question.prompt);return {questionId:question.id,optionId:choice};},...more});
  await assert.rejects(compile('use'),/Write "Use Login" in place of "Log in to the shop"/);
  assert.deepEqual(asked,['Use the flow "Login" for "Log in to the shop"?']);
  await assert.rejects(readFile(join(dir,'shop.lock.yaml')),{code:'ENOENT'});
  await compile('use',{allowGenerated:true});
  assert.equal(asked.length,1,'--allow-generated compiles the sentence');
  // The question is an offer: without it the compile goes on and says so.
  await rm(join(dir,'shop.lock.yaml'),{force:true});
  const warnings=[];
  await compile('use',{compileProvider:{compile:async()=>[{click:{role:'button',name:'Sign in'}}],ask:async()=>{throw Error('no answer');}},live:undefined,confirmPage:async()=>{},onWarning:text=>warnings.push(text)});
  assert.equal(asked.length,1);
  assert.match(warnings.join(),/saved flow: .*no answer/);
});

test('an English sentence that only mentions JavaScript is left to the AI',()=>{
  for(const line of ['Check with JavaScript that the cart shows 3 items','assert in javascript that all images loaded.','Verify using JavaScript that the total is correct','use JavaScript to save the order total as @total'])
    assert.equal(written(line),undefined,line);
  assert.deepEqual(written('Check with JavaScript that cart.items.length === 3'),[{assertEval:{expression:'cart.items.length === 3',vars:{}}}]);
});
