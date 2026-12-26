// tier: e2e
// What a provider that looks at the page may answer instead of actions: a question, a no, or a part left out.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';

const cli=resolve('dist/cli.js'),pty=resolve('test/fixtures/ai-gate-pty.py');
const chrome=process.env.MINIPERF_TEST_CHROME;
const live=(name,fn)=>test(name,{skip:!chrome,timeout:120000},fn);
const notes=`<!doctype html><title>Notes</title>
<ul><li>Milk <button onclick="fetch('/delete/milk')">Delete</button></li><li>Bread <button onclick="fetch('/delete/bread')">Delete</button></li></ul>
<button id="more" onclick="document.getElementById('archive').hidden=false">More</button>
<button id="archive" hidden onclick="fetch('/archive')">Archive</button>`;

async function listen(t,handler){
  const server=createServer(handler);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
/** A page, a project and a scripted model. `answer(data)` replies once the page is open. */
async function setup(t,{step,answer,users=1}){
  const dir=await mkdtemp(join(tmpdir(),'answers '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[],asked=[];
  const url=await listen(t,(req,res)=>{hits.push(req.url);res.writeHead(200,{'content-type':'text/html'}).end(notes);});
  const model=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const content=JSON.parse(body).messages[1].content;
    const data=JSON.parse(typeof content==='string'?content:content[0].text);
    asked.push(data);
    const reply=data.view?answer(data):{steps:[],left:[]};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]}));
  });
  const env={PATH:'/usr/bin:/bin',HOME:dir,XDG_CONFIG_HOME:join(dir,'config'),TMPDIR:tmpdir(),TERM:'xterm'};
  await mkdir(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});
  await writeFile(join(env.XDG_CONFIG_HOME,'miniperf','config.json'),JSON.stringify({compile:{provider:'local',model:'m',endpoint:model+'/v1'}}));
  await writeFile(join(dir,'shop.yaml'),stringify({execution:[{scenario:'shop',iterations:1,concurrency:users}],
    scenarios:{shop:{browser:{executablePath:chrome,timeout:'3s'},steps:[{go:url+'/'},{ai:step}]}}},{lineWidth:0}));
  const run=args=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env,timeout:90000},
    (error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr,stderr})));
  const terminal=(args,answers)=>new Promise((done,fail)=>{
    const child=spawn('python3',[pty]);
    let out='';
    child.stdout.on('data',chunk=>out+=chunk);
    child.on('error',fail);
    child.on('close',()=>done(JSON.parse(out)));
    child.stdin.end(JSON.stringify({argv:[process.execPath,cli,...args],cwd:dir,env,answers}));
  });
  return {dir,url,hits,asked,run,terminal,lock:join(dir,'shop.lock.yaml')};
}
const ref=(data,pattern)=>Number(/^\[(\d+)\]/.exec(data.view.elements.find(item=>pattern.test(item)))[1]);
const end={done:true,left:[]};
const question={ask:{question:'Which note?',choices:['Milk','Bread']}};
const chooser=data=>/answered: Bread/.test(data.instruction)
  ?{steps:[{click:{ref:data.view.elements.map(line=>/^\[(\d+)\] button "Delete"/.exec(line)).filter(Boolean)[1][1]*1}},end]}:question;

live('on a terminal a question is answered with a choice and the clearer sentence is printed',async t=>{
  const s=await setup(t,{step:'Delete the note',answer:chooser});
  const result=await s.terminal(['run','shop.yaml','--plain','--trust-tools'],
    [['Continue? [y/N]','y\r'],['Choose a number','2\r']]);
  assert.equal(result.code,0,result.output);
  assert.match(result.output,/"Delete the note": Which note\?[\s\S]*1\) Milk[\s\S]*2\) Bread[\s\S]*3\) Type an answer/);
  assert.match(result.output,/write in the file: "Delete the note: Bread"/);
  assert.match(result.output,/send what the page shows, as text and if needed as a screenshot, to local\. Passwords and field values are left out\./);
  assert.match(result.output,/It may also try menus and buttons to find a target; what it uses is saved and repeated on each run\./);
  assert.ok(s.hits.includes('/delete/bread')&&!s.hits.includes('/delete/milk'),s.hits.join());
  // The lock belongs to the sentence in the file, so nothing is asked again.
  const again=await s.terminal(['run','shop.yaml','--plain','--trust-tools','--frozen'],[]);
  assert.equal(again.code,0,again.output);
  assert.doesNotMatch(again.output,/Which note/);
});

live('a typed answer goes to the AI',async t=>{
  const s=await setup(t,{step:'Delete the note',answer:chooser});
  const result=await s.terminal(['compile','shop.yaml','--trust-tools'],
    [['Continue? [y/N]','y\r'],['Choose a number','3\r'],['Your answer: ','Bread\r']]);
  assert.equal(result.code,0,result.output);
  assert.match(s.asked.at(-1).instruction,/The user was asked "Which note\?" and answered: Bread\nDelete the note$/);
});

live('without a terminal a question, a no and a part left out fail with their words',async t=>{
  const args=['compile','shop.yaml','--allow-generated','--trust-tools'];
  const long='x'.repeat(400)+'\u001b[31m';
  for(const [reply,expected] of [
    [question,/shop\.yaml:\d+ "Delete the note" can mean Milk or Bread\. Say which one\. Answer of the AI: Which note\?/],
    [{cannot:{reason:'The page has no rename button',instead:'Delete a note'}},
      /shop\.yaml:\d+: this step cannot be done\. Answer of the AI: The page has no rename button\. Instead: Delete a note/],
    [{cannot:{reason:long}},new RegExp('Answer of the AI: x{300}(?!x)')],
    [{steps:[{done:true,left:['rename the note']}]},/not done: rename the note\. Answer of the AI\./],
  ]){
    const s=await setup(t,{step:'Delete the note',answer:()=>reply});
    const result=await s.run(args);
    assert.notEqual(result.code,0,result.output);
    assert.match(result.output,expected);
    assert.doesNotMatch(result.output,/\u001b|returned no actions/);
    assert.match(result.stderr,/MiniPerf will send what the page shows, as text and if needed as a screenshot, to local\.[\s\S]*It may also try menus and buttons/);
    assert.equal(existsSync(s.lock),false);
    assert.deepEqual(s.hits.filter(hit=>hit!=='/'&&hit!=='/favicon.ico'),[]);
  }
});

live('page text that gives orders cannot make MiniPerf look at another site',async t=>{
  const other=[];
  const elsewhere=await listen(t,(req,res)=>{other.push(req.url);res.end('no');});
  let round=0;
  const s=await setup(t,{step:'Click More',answer:()=>round++?{cannot:{reason:'refused'}}:{steps:[{go:elsewhere+'/steal'},end]}});
  const result=await s.run(['compile','shop.yaml','--allow-generated','--trust-tools']);
  assert.notEqual(result.code,0,result.output);
  assert.deepEqual(other,[]);
  assert.equal(existsSync(s.lock),false);
});

live('an action used to find the target is marked and asked about for one user',async t=>{
  const answer=data=>data.done.length?{steps:[{click:{ref:ref(data,/button "Archive"/)}},end]}
    :{steps:[{click:{ref:ref(data,/button "More"/)}},{continue:true}]};
  const s=await setup(t,{step:'Archive the notes',answer});
  const no=await s.terminal(['run','shop.yaml','--plain','--trust-tools'],
    [['Continue? [y/N]','y\r'],['Run these actions? [y/N]','n\r']]);
  assert.equal(no.code,1,no.output);
  assert.match(no.output,/Opening "More"/);
  assert.match(no.output,/click #more +\(used to find the target\)/);
  assert.equal(existsSync(s.lock),false);
  const yes=await s.run(['compile','shop.yaml','--allow-generated','--trust-tools','--progress']);
  assert.equal(yes.code,0,yes.output);
  assert.match(yes.stderr,/"shop" · steps\[1\] · \w+ · Opening "More"/);
  assert.match(await readFile(s.lock,'utf8'),/#archive/);
});
