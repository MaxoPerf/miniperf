// tier: e2e
// A provider that knows the new replies looks at the page, acts, and says what it did not do.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {inflateSync} from 'node:zlib';
import {parse,stringify} from 'yaml';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {createProvider} from '../dist/journey/provider.js';
import {freezeJourney,previewJourneyFreeze} from '../dist/journey/freeze.js';
import {minimumVersion,validate} from '../dist/schemas/index.js';

const chrome=process.env.MINIPERF_TEST_CHROME;
const cli=resolve('dist/cli.js'),pty=resolve('test/fixtures/ai-gate-pty.py');
const live=(name,fn)=>test(name,{skip:!chrome,timeout:90000},fn);

async function listen(t,handler){
  const server=createServer(handler);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

/** A page, a project and a scripted model behind the built-in provider. Each reply sees the request's input. */
async function setup(t,{html,steps,replies=[],repeat=false,refuseImages=false,executor,vars={},pages={}}){
  const dir=await mkdtemp(join(tmpdir(),'look-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[],bodies=[],asked=[],images=[],prompts=[];
  const url=await listen(t,(req,res)=>{
    hits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(pages[req.url]?.()??(typeof html==='function'?html():html));
  });
  const queue=[...replies];
  const model=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    bodies.push(body);
    const [system,user]=JSON.parse(body).messages;
    prompts.push(system.content);
    const content=user.content;
    const data=JSON.parse(typeof content==='string'?content:content[0].text);
    if(typeof content!=='string'){
      if(refuseImages)return res.writeHead(400).end();
      images.push(Buffer.from(content[1].image_url.url.split(',')[1],'base64'));
    }
    asked.push(data);
    const next=repeat&&queue.length===1?queue[0]:queue.shift();
    if(!next)return res.writeHead(500).end();
    const reply=typeof next==='function'?next(data,images.at(-1)):next;
    res.end(JSON.stringify({choices:[{message:{content:typeof reply==='string'?reply:JSON.stringify(reply)},finish_reason:'stop'}]}));
  });
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,stringify(executor==='http'
    ?{version:1,execution:[{executor,scenario:'shop',iterations:1,concurrency:1}],scenarios:{shop:{steps:steps(url)}}}
    :{...vars,scenarios:{shop:{browser:{executablePath:chrome,timeout:'3s'},steps:[{go:url},...steps(url)]}}}));
  const signal=AbortSignal.timeout(80000);
  const provider=createProvider({provider:'local',model:'m',endpoint:model+'/v1',signal});
  const compile=(options={})=>compileJourney(file,{signal,provider,allowGenerated:true,trustTools:true,...options});
  const lock=async()=>parse(await readFile(join(dir,'miniperf.lock.yaml'),'utf8')).scenarios.shop.steps;
  const actions=async()=>(await lock()).map(entry=>entry.actions);
  const replay=(options={})=>runJourney(file,{frozen:true,signal,trustTools:true,directory:join(dir,'out'),...options});
  return {dir,file,url,hits,bodies,asked,images,prompts,compile,lock,actions,replay,provider,signal};
}

const ref=(data,pattern)=>{
  assert.ok(data.view,'no view: '+JSON.stringify(data));
  const line=data.view.elements.find(item=>pattern.test(item));
  assert.ok(line,'no element '+pattern+' in\n'+data.view.elements.join('\n'));
  return Number(/^\[(\d+)\]/.exec(line)[1]);
};
const end={done:true,left:[]};
const steps=(...actions)=>({steps:[...actions,end]});

const shop=`<!doctype html><title>Shop</title>
<label for="country">Country</label><select id="country"><option>Spain</option><option>France</option></select>
<fieldset><legend>Seats</legend>${['13B','13C','13D'].map(seat=>'<label><input type="checkbox" id="s'+seat+'" onchange="fetch(\'/seat/'+seat+'\')">'+seat+'</label>').join('')}</fieldset>
<button id="menu" onmouseover="document.getElementById('out').hidden=false">Account</button>
<button id="out" hidden onclick="fetch('/logout').then(()=>{document.getElementById('state').textContent='Signed out'})">Log out</button>
<label for="day">Day</label><input id="day" type="date">
<p id="state">Signed in</p>`;

live('click, select, seats, hover, a date and a check compile and replay without a provider',async t=>{
  const s=await setup(t,{html:shop,steps:()=>[
    {ai:'Select France in the country list'},{ai:'Choose seats 13C and 13D'},{ai:'Click log out in the account menu'},
    {ai:'Set the day to 5 March 2027'},{ai:'Check that it says Signed out'}],replies:[
    data=>steps({select:{ref:ref(data,/select "Country"/),option:'France'}}),
    data=>steps({click:{ref:ref(data,/checkbox "13C"/)}},{click:{ref:ref(data,/checkbox "13D"/)}}),
    data=>({steps:[{hover:{ref:ref(data,/button "Account"/)}},{continue:true}]}),
    data=>steps({click:{ref:ref(data,/button "Log out"/)}}),
    data=>steps({type:{ref:ref(data,/"Day"/),value:'2027-03-05'}}),
    {look:'dom',css:'#state'},
    data=>{
      assert.match(data.look.dom,/Signed out/);
      return steps({wait:{css:'#state',condition:'visible'}},{assertText:{css:'#state',expected:'Signed out'}});
    },
  ]});
  await s.compile();
  const actions=await s.actions();
  assert.deepEqual(actions[0],[{select:{css:'#country',option:'France'}}]);
  assert.deepEqual(actions[1],[{click:{css:'#s13C'}},{click:{css:'#s13D'}}]);
  assert.deepEqual(actions[2],[{hover:{css:'#menu'}},{click:{css:'#out'}}]);
  assert.deepEqual(actions[3],[{type:{css:'#day',value:'2027-03-05'}}]);
  assert.deepEqual(actions[4],[{wait:{css:'#state',condition:'visible',timeout:'30s'}},{assertText:{css:'#state',expected:'Signed out'}}]);
  const value=parse(await readFile(join(s.dir,'miniperf.lock.yaml'),'utf8'));
  assert.equal(minimumVersion('journey-lock',value),'1.5.0');
  assert.deepEqual(validate('journey-lock','1.5.0',value),[]);
  assert.deepEqual(validate('journey-lock','1.4.0',value),['select, hover, drag, upload, assertValue, switchFrame and dialog require journey-lock 1.5.0']);
  const asked=s.asked.length,before=await readFile(join(s.dir,'miniperf.lock.yaml'),'utf8');
  s.hits.length=0;
  await s.replay();
  assert.deepEqual(s.hits.filter(path=>/seat|logout/.test(path)),['/seat/13C','/seat/13D','/logout']);
  assert.equal(s.asked.length,asked,'replay asks nothing');
  assert.equal(await readFile(join(s.dir,'miniperf.lock.yaml'),'utf8'),before);
  const preview=await previewJourneyFreeze(s.file);
  await freezeJourney(s.file,join(s.dir,'frozen'),preview.revision);
  const project=parse(await readFile(join(s.dir,'frozen','miniperf.yaml'),'utf8'));
  const pins=project.scenarios.shop.steps.slice(1).map(step=>step.ai.compiled);
  assert.deepEqual([pins[0],pins[2]],[actions[0],actions[2]]);
  assert.deepEqual(validate('journey-project','1.35.0',project),[]);
});

live('no request holds a password, a secret, a field value or anything off the allow list',async t=>{
  const html=`<!doctype html><title>Me secret-value-7</title><meta name="token" content="meta-token-zz">
    <h1>Profile</h1><p>Key secret-value-7</p><input type="password" aria-label="Password" value="pass-word-zz">
    <input aria-label="Name" value="field-value-zz"><input type="hidden" name="csrf" value="hidden-zz">
    <a href="/next?token=query-token-zz#frag-zz">Next</a><div data-token="data-zz">Box</div><textarea aria-label="Note">area-zz</textarea>`;
  const s=await setup(t,{html,steps:()=>[{ai:'Confirm that the heading on the page says Profile'}],vars:{},replies:[
    {look:'dom'},{look:'screenshot'},{look:'screenshot',full:true},
    data=>steps({assertText:{ref:ref(data,/heading "Profile"/),expected:'Profile'}}),
  ]});
  await s.compile({secrets:{KEY:'secret-value-7'}});
  assert.equal(s.images.length,2);
  assert.deepEqual(s.asked[2].looksUsed,['dom','screenshot']);
  assert.equal(s.asked[2].look,undefined,'only the latest look is sent');
  for(const body of s.bodies){
    const text=body.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g,'');
    for(const hidden of ['secret-value-7','pass-word-zz','field-value-zz','meta-token-zz','hidden-zz','query-token-zz','frag-zz','data-zz','area-zz'])
      assert.ok(!text.includes(hidden),hidden+' was sent');
  }
});

/** Pixels of an 8 bit RGB or RGBA PNG. */
function pixels(png){
  const width=png.readUInt32BE(16),size=png[25]===6?4:3,stride=width*size,data=[];
  for(let at=8;at<png.length;at+=png.readUInt32BE(at)+12)
    if(png.toString('latin1',at+4,at+8)==='IDAT')data.push(png.subarray(at+8,at+8+png.readUInt32BE(at)));
  const raw=inflateSync(Buffer.concat(data)),out=Buffer.alloc(raw.length/(stride+1)*stride);
  for(let y=0;y<out.length/stride;y++){
    const filter=raw[y*(stride+1)];
    for(let x=0;x<stride;x++){
      const a=x<size?0:out[y*stride+x-size],b=y?out[(y-1)*stride+x]:0,c=x<size||!y?0:out[(y-1)*stride+x-size];
      const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
      const add=[0,a,b,(a+b)>>1,pa<=pb&&pa<=pc?a:pb<=pc?b:c][filter];
      out[y*stride+x]=(raw[y*(stride+1)+1+x]+add)&255;
    }
  }
  return {width,at:(x,y)=>[...out.subarray(y*stride+x*size,y*stride+x*size+3)]};
}

live('a target that only the picture shows is found in a screenshot',async t=>{
  const box=(color,at)=>'<button style="position:absolute;left:'+at+'px;top:100px;width:80px;height:80px;border:0;background:'+color+
    '" onclick="fetch(\'/picked/'+color+'\')"></button>';
  const s=await setup(t,{html:'<!doctype html>'+box('red',0)+box('blue',100)+box('lime',200),steps:()=>[{ai:'Click the green box'}],replies:[
    {look:'screenshot'},
    (data,png)=>{
      const image=pixels(png);
      const at=[40,140,240].findIndex(x=>{const [r,g,b]=image.at(x,140);return g>200&&r<60&&b<60;});
      assert.equal(at,2);
      return steps({click:{ref:data.view.elements.filter(item=>/^\[\d+\] button/.test(item)).map(item=>Number(/\d+/.exec(item)[0]))[at]}});
    },
  ]});
  await s.compile();
  await s.replay();
  assert.deepEqual(s.hits.filter(path=>path.startsWith('/picked')),['/picked/lime','/picked/lime']);
});

live('a provider that cannot read images is not offered screenshots again',async t=>{
  const s=await setup(t,{html:'<!doctype html><h1>Home</h1>',refuseImages:true,steps:()=>[{ai:'Verify Home is shown'}],replies:[
    {look:'screenshot'},
    data=>{
      assert.equal(data.note,'Screenshots are not available.');
      return steps({assertText:{ref:ref(data,/"Home"/),expected:'Home'}});
    },
  ]});
  await s.compile();
  assert.doesNotMatch(s.prompts.at(-1),/"look":"screenshot"/);
});

live('at most 8 looks for one line',async t=>{
  const s=await setup(t,{html:'<!doctype html><h1>Home</h1>',steps:()=>[{ai:'Click the logo'}],replies:Array(9).fill({look:'dom'})});
  await assert.rejects(s.compile(),/needs more than 8 looks/);
  assert.equal(s.asked.length,9);
});

live('an action that was not sent is tried again, three times at most',async t=>{
  const html=`<!doctype html><button id="off" disabled>Send</button><button onclick="fetch('/ok')">Send now</button>`;
  const off={steps:[{click:{css:'#off'}},end]};
  const s=await setup(t,{html,steps:()=>[{ai:'Click send now'}],replies:[
    off,data=>{
      assert.match(data.note,/not sent/);
      return steps({click:{ref:ref(data,/button "Send now"/)}});
    }]});
  await s.compile();
  assert.deepEqual(s.hits.filter(path=>path==='/ok'),['/ok']);
  assert.deepEqual(await s.actions(),[[{click:{role:'button',name:'Send now'}}]]);
  const again=await setup(t,{html,steps:()=>[{ai:'Click send'}],replies:[
    steps({click:{css:'button'}}),steps({click:{css:'#none'}}),steps({click:{ref:98}}),steps({click:{ref:99}})]});
  await assert.rejects(again.compile(),/\[99\] is not in the current view/);
  assert.equal(again.asked.length,4);
  assert.match(again.asked[1].note,/matches 2 elements/);
});

live('an action that may have reached the page is never repeated',async t=>{
  const other=await listen(t,(req,res)=>res.end('away'));
  const html=`<!doctype html><button onclick="fetch('/order').then(()=>{location.href='${other}/'})">Order</button>`;
  const s=await setup(t,{html,steps:()=>[{ai:'Click order'}],replies:[data=>steps({click:{ref:ref(data,/button "Order"/)}})]});
  await assert.rejects(s.compile(),/left the origins|uncertain/);
  assert.equal(s.asked.length,1);
  assert.deepEqual(s.hits.filter(path=>path==='/order'),['/order']);
});

live('done without left, a part left out, a question and a refusal never pass',async t=>{
  for(const [reply,message] of [
    [{steps:[{click:{css:'#go'}},{done:true}]},/invalid_response/],
    [{steps:[{done:true,left:[]}]},/cannot be done/],
    [{steps:[{done:true,left:['archive it']}]},/not done: archive it\. Answer of the AI/],
    [{ask:{question:'Which note?',choices:['Milk','Bread']}},/can mean Milk or Bread\. Say which one\. Answer of the AI: Which note\?/],
    [{cannot:{reason:'no archive button\u0007 secret-value-7 '+'x'.repeat(400),instead:'Delete it'}},
      /cannot be done\. Answer of the AI: no archive button \[redacted\] x{200,}\. Instead: Delete it/],
    [{look:{get:'/notes'}},/invalid_response/],
  ]){
    const s=await setup(t,{html:'<!doctype html><button id="go">Go</button>',steps:()=>[{ai:'Archive the note'}],repeat:true,replies:[reply]});
    await assert.rejects(s.compile({secrets:{KEY:'secret-value-7'}}),message);
    await assert.rejects(s.lock(),{code:'ENOENT'});
  }
});

live('a check line runs no action, and a wait alone proves nothing',async t=>{
  const html=`<!doctype html><button onclick="fetch('/clicked')">Delete</button><p id="state">Ready</p>`;
  const s=await setup(t,{html,steps:()=>[{ai:'Verify it is Ready'}],repeat:true,replies:[
    data=>steps({click:{ref:ref(data,/button "Delete"/)}}),
    data=>{
      assert.match(data.note,/a check line may only assert or wait|does not prove the claim/);
      return steps({wait:{css:'#state',condition:'visible'}});
    }]});
  await s.compile();
  assert.deepEqual(await s.actions(),[[{runtime:'assert'}]]);
  assert.deepEqual(s.hits.filter(path=>path==='/clicked'),[]);
});

live('a type line keeps its local input, and an action sequence keeps its order',async t=>{
  const html=`<!doctype html><label for="name">Name</label><input id="name" oninput="document.getElementById('echo').textContent=this.value">
    <p id="echo"></p><button onclick="document.getElementById('state').textContent='Saved'">Save</button><p id="state">New</p>`;
  const s=await setup(t,{html,steps:()=>[
    {ai:{action:'type',instruction:'Enter my name',input:'Ada Lovelace'}},
    {ai:{action:['click','assertText'],instruction:'Save and verify it says Saved'}}],replies:[
    data=>steps({type:{ref:ref(data,/textbox "Name"/),value:'__MINIPERF_LOCAL_INPUT__'}}),
    data=>steps({assertText:{css:'#state',expected:'Saved'}}),
    data=>({steps:[{click:{ref:ref(data,/button "Save"/)}},{continue:true}]}),
    steps({assertText:{css:'#state',expected:'Saved'}}),
  ]});
  await s.compile();
  assert.deepEqual(await s.actions(),[[{type:{css:'#name',value:'Ada Lovelace'}}],
    [{click:{role:'button',name:'Save'}},{assertText:{css:'#state',expected:'Saved'}}]]);
  assert.match(s.asked[2].note,/expected action sequence \[click, assertText\]/);
  for(const body of s.bodies)assert.ok(!body.includes('Ada Lovelace'));
});

live('without an open page the page question comes first, also for cannot',async t=>{
  const s=await setup(t,{html:'',steps:()=>[{ai:'Archive the note'}],replies:[{cannot:{reason:'no such thing'}}]});
  await assert.rejects(s.compile({allowGenerated:false}),/needs to see the page/);
  assert.deepEqual(s.hits,[]);
  assert.doesNotMatch(s.prompts[0],/"cannot"/);
});

live('with sharing off or for an HTTP step a refusal is shown at once, and a part left out fails',async t=>{
  const off=await setup(t,{html:'',steps:()=>[{ai:'Run it with 50 users'}],replies:[{cannot:{reason:'that is the load',instead:'--users 50'}}]});
  await assert.rejects(off.compile({sharePage:false}),/Answer of the AI: that is the load\. Instead: --users 50/);
  const http=await setup(t,{html:'',executor:'http',steps:url=>[{ai:'Open the list at '+url+'/notes please'}],replies:[
    {ask:{question:'Which list?',choices:['open','done']}}]});
  await assert.rejects(http.compile(),/can mean open or done/);
  const part=await setup(t,{html:'',executor:'http',steps:url=>[{ai:'Open the list at '+url+'/notes and archive it'}],replies:[
    data=>({steps:[{request:{method:'GET',url:data.allow.origins[0]+'/notes'}}],left:['archive it']})]});
  await assert.rejects(part.compile(),/not done: archive it/);
  const silent=await setup(t,{html:'',executor:'http',steps:url=>[{ai:'Open the list at '+url+'/notes please'}],replies:[
    data=>({steps:[{request:{method:'GET',url:data.allow.origins[0]+'/notes'}}]})]});
  await assert.rejects(silent.compile(),/invalid_response/);
  assert.deepEqual([...off.hits,...http.hits,...part.hits,...silent.hits],[]);
});

// feature: cliFlags/share-page
/** An API with a secret in one answer, a project that names it in a request step, and a scripted model. */
async function api(t,replies,{users=1}={}){
  const dir=await mkdtemp(join(tmpdir(),'look api '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[],asked=[],bodies=[],other=[];
  const elsewhere=await listen(t,(req,res)=>{other.push(req.url);res.end('no');});
  const url=await listen(t,(req,res)=>{
    hits.push({method:req.method,url:req.url,headers:req.headers});
    if(req.url==='/moved')return res.writeHead(302,{location:elsewhere+'/steal'}).end();
    res.writeHead(200,{'content-type':'application/json','set-cookie':'sid=abc123'})
      .end(JSON.stringify({orders:'/orders',token:'tok-4711-very-private',note:'hunter2-secret'}));
  });
  const queue=[...replies];
  const model=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    bodies.push(body);
    const data=JSON.parse(JSON.parse(body).messages[1].content);
    asked.push(data);
    const next=queue.shift();
    if(!next)return res.writeHead(500).end();
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(typeof next==='function'?next(data):next)},finish_reason:'stop'}]}));
  });
  const env={PATH:'/usr/bin:/bin',HOME:dir,XDG_CONFIG_HOME:join(dir,'config'),TMPDIR:tmpdir(),TERM:'xterm',PIN:'hunter2-secret'};
  await mkdir(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});
  await writeFile(join(env.XDG_CONFIG_HOME,'miniperf','config.json'),JSON.stringify({compile:{provider:'local',model:'m',endpoint:model+'/v1'}}));
  const file=join(dir,'api.yaml');
  await writeFile(file,stringify({version:1,execution:[{executor:'http',scenario:'shop',iterations:1,concurrency:users}],scenarios:{shop:{
    headers:{'x-region':'north',authorization:'Bearer keep-me-local','x-api-key':'k-123456'},
    steps:[{request:{url:url+'/health'}},{ai:'Get the order list'}]}}},{lineWidth:0}));
  const run=args=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env,timeout:60000},
    (error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr,stderr})));
  const terminal=(args,answers)=>new Promise((done,fail)=>{
    const child=spawn('python3',[pty]);
    let out='';
    child.stdout.on('data',chunk=>out+=chunk);
    child.on('error',fail);
    child.on('close',()=>done(JSON.parse(out)));
    child.stdin.end(JSON.stringify({argv:[process.execPath,cli,...args],cwd:dir,env,answers}));
  });
  return {dir,file,url,hits,asked,bodies,other,run,terminal,lock:join(dir,'api.lock.yaml')};
}
const get=path=>({look:{get:path}});
const listed=data=>({steps:[{request:{method:'GET',url:data.allow.origins[0]+'/orders'}}],left:[]});
const secretArgs=['--secret','PIN'];

test('an HTTP sentence without a URL is read for, without credentials, redirects or secrets',async t=>{
  const s=await api(t,[get('/'),get('/moved'),data=>get('http://127.0.0.1:1/x'),listed]);
  const result=await s.run(['compile','api.yaml','--allow-generated',...secretArgs]);
  assert.equal(result.code,0,result.output);
  assert.match(result.stderr,/local\/?\S* may read GET addresses of http:\/\/127\.0\.0\.1:\d+ and is sent the answers, without credentials\. Turn this off with --no-share-page\./);
  assert.match(result.stderr,/Reading GET \/\n[\s\S]*Reading GET \/moved\n/);
  assert.deepEqual(s.hits.map(hit=>hit.url),['/','/moved']);
  assert.deepEqual(s.other,[]);
  for(const {headers} of s.hits){
    assert.equal(headers['x-region'],'north');
    assert.equal(headers.authorization,undefined);
    assert.equal(headers['x-api-key'],undefined);
    assert.equal(headers.cookie,undefined);
  }
  assert.equal(s.asked[1].look.status,200);
  assert.equal(s.asked[2].look.status,302);
  assert.match(s.asked[3].look.failed,/Only these origins/);
  for(const body of s.bodies)for(const secret of ['tok-4711','hunter2','abc123','keep-me-local','k-123456'])assert.ok(!body.includes(secret),secret);
  assert.match(await readFile(s.lock,'utf8'),/\/orders/);
  // Replay holds the request and reads nothing.
  const asked=s.asked.length,again=await s.run(['compile','api.yaml','--frozen',...secretArgs]);
  assert.equal(again.code,0,again.output);
  assert.equal(s.asked.length,asked);
});

test('a line reads four times at most',async t=>{
  const s=await api(t,[get('/a'),get('/b'),get('/c'),get('/d'),get('/e')]);
  const result=await s.run(['compile','api.yaml','--allow-generated']);
  assert.notEqual(result.code,0,result.output);
  assert.match(result.output,/needs more than 4 reads/);
  assert.equal(s.hits.length,4);
});

test('on a terminal the first read is asked about; No sends nothing and offers no read',async t=>{
  const no=await api(t,[{cannot:{reason:'no address'}}]);
  const refused=await no.terminal(['compile','api.yaml'],[['Continue? [y/N]','n\r']]);
  assert.match(refused.output,/MiniPerf can read from http:\/\/127\.0\.0\.1:\d+ to find the path, and send what it reads to local\S*\. Continue\? \[y\/N\]/);
  assert.equal(refused.code,1,refused.output);
  assert.match(refused.output,/Answer of the AI: no address/);
  assert.doesNotMatch(refused.output,/needs to see the page/);
  assert.deepEqual(no.hits,[]);
  assert.equal(no.asked[0]?.looked,undefined);
  const yes=await api(t,[get('/'),listed]);
  const read=await yes.terminal(['compile','api.yaml'],[['Continue? [y/N]','y\r']]);
  assert.equal(read.code,0,read.output);
  assert.equal(yes.hits.length,1);
});

test('Ctrl+C or end of input at the read question cancels the compile and writes nothing',async t=>{
  for(const key of ['\x03','\x04']){
    const s=await api(t,[listed]);
    const cancelled=await s.terminal(['compile','api.yaml'],[['Continue? [y/N]',key]]);
    assert.equal(cancelled.code,1,cancelled.output);
    assert.match(cancelled.output,/Cancelled\. Nothing was written\./);
    assert.equal(s.asked.length,0);
    await assert.rejects(readFile(s.lock),{code:'ENOENT'});
  }
});

test('without a terminal nothing is read without --allow-generated or with --no-share-page',async t=>{
  for(const args of [['compile','api.yaml'],['compile','api.yaml','--allow-generated','--no-share-page']]){
    const s=await api(t,[{cannot:{reason:'no address'}},{cannot:{reason:'no address'}}]);
    const result=await s.run(args);
    assert.notEqual(result.code,0,result.output);
    assert.deepEqual(s.hits,[]);
    assert.ok(s.asked.every(data=>data.looked===undefined));
    assert.doesNotMatch(result.output,/may read GET addresses/);
  }
});

live('"should say:" edits a text, and the message for a password sentence names a form that works',async t=>{
  const html='<label for="w">Welcome message</label><input id="w" oninput="document.getElementById(\'o\').textContent=this.value"><p id="o">Hi</p>';
  const s=await setup(t,{html,steps:()=>[{ai:'welcome message should say: Hello there'}],replies:[
    data=>steps({type:{ref:ref(data,/textbox "Welcome message"/),value:'Hello there'}},{assertText:{css:'#o',expected:'Hello there'}})]});
  await s.compile();
  assert.deepEqual((await s.actions())[0].map(action=>Object.keys(action)[0]),['type','assertText']);
  const wrong=await setup(t,{html:'<p>Wrong password</p>',steps:()=>[{ai:'make sure the page talks about my password'}],replies:[]});
  await assert.rejects(wrong.compile(),/Assert text "Wrong password"/);
  const works=await setup(t,{html:'<p id="e">Wrong password</p>',steps:()=>[{ai:'Assert text "Wrong password"'}],replies:[
    steps({assertText:{css:'#e',expected:'Wrong password'}})]});
  await works.compile();
});

test('compile keeps an HTTP check that no fixed rule can express for the run, as run does',async t=>{
  const s=await api(t,[{predicate:null}]);
  await writeFile(s.file,stringify({version:1,execution:[{executor:'http',scenario:'shop',iterations:1,concurrency:1}],
    scenarios:{shop:{steps:[{request:{url:s.url+'/products'}},{ai:'Check that there are 9 products in total'}]}}}));
  const result=await s.run(['compile','api.yaml']);
  assert.equal(result.code,0,result.output);
  assert.match(await readFile(s.lock,'utf8'),/runtime: assert/);
});

live('no selector reads a field value, however it is spelled',async t=>{
  const spellings=['input[value^="a"]','input[\\76 alue^="a"]','input[*|value^="a"]','input[/**/value^="a"]','body >> xpath=//input[@value="a"]'];
  const s=await setup(t,{html:'<title>Shop</title><input id="who" value="abc"><button id="go">Save</button>',
    steps:()=>[{ai:'Click Save'}],replies:[
      ...spellings.map(css=>({look:'dom',css})),
      data=>{assert.match(data.note,/may not read field values/);return steps({click:{css:spellings[1]}});},
      data=>{assert.match(JSON.stringify(data),/may not read field values/);return steps({click:{css:'#go'}});},
    ]});
  await s.compile();
  assert.deepEqual(await s.actions(),[[{click:{css:'#go'}}]]);
  for(const data of s.asked)assert.equal(data.look,undefined,'no look was answered');
});

live('a check that waits first and then needs the run keeps only the check for the run',async t=>{
  const s=await setup(t,{html:'<title>Fares</title><p id="price">89</p>',steps:()=>[{ai:'Check that the lowest price is 89'}],replies:[
    {steps:[{wait:{css:'#price',condition:'visible'}},{continue:true}]},
    steps({runtime:'assert'}),
  ]});
  await s.compile();
  assert.deepEqual(await s.actions(),[[{runtime:'assert'}]]);
});

live('a check of a state needs no provider on replay, and fails where the state differs',async t=>{
  let disabled=' disabled';
  const s=await setup(t,{html:()=>'<!doctype html><button id="send"'+disabled+'>Send</button>',
    steps:()=>[{ai:'Check that the Send button is disabled'}],
    replies:[data=>steps({wait:{ref:ref(data,/button "Send"/),condition:'disabled'}})]});
  await s.compile();
  assert.deepEqual((await s.actions())[0],[{wait:{css:'#send:is(:disabled,[aria-disabled="true"])',condition:'present',timeout:'30s'}}]);
  const asked=s.asked.length;
  await s.replay();
  disabled='';
  await assert.rejects(s.replay());
  assert.equal(s.asked.length,asked,'replay asks nothing');
});

const board='<!doctype html><p id="state">Signed out</p><button id="go" onclick="fetch(\'/clicked\')">Go</button><button id="off" disabled>Off</button>';
for(const [name,sentence,line] of [['the word list','Make sure it says Signed out','do'],['the AI','Es steht Signed out da','check']])
  live('a line that '+name+' calls a check cannot act and a visible wait proves nothing',async t=>{
    const s=await setup(t,{html:board,steps:()=>[{ai:sentence}],repeat:true,replies:[
      data=>({...steps({click:{ref:ref(data,/button "Go"/)}}),line}),
      {...steps({wait:{css:'#state',condition:'visible'}}),line:'do'},
    ]});
    // The AI may take back that it is a check, and then nothing proves it.
    if(line==='check')await assert.rejects(s.compile(),/does not prove the claim/);
    else{await s.compile();assert.deepEqual(await s.actions(),[[{runtime:'assert'}]]);}
    assert.deepEqual(s.asked[1].note.includes('a check line may only assert or wait'),true);
    assert.deepEqual(s.hits.filter(path=>path==='/clicked'),[]);
  });

live('a wait for a state proves only a sentence about that state',async t=>{
  const s=await setup(t,{html:board,steps:()=>[{ai:'Check that the total is 5'}],repeat:true,
    replies:[steps({wait:{css:'#off',condition:'disabled'}})]});
  const warnings=[];
  await s.compile({onWarning:text=>warnings.push(text)});
  assert.deepEqual(await s.actions(),[[{runtime:'assert'}]]);
  assert.match(warnings.join(),/AI checks it on every run/);
});

const failing=`<!doctype html><title>Edit</title><button id="save" onclick="document.getElementById('state').textContent='Error: not saved'">Save</button>
<button id="other">Other</button><p id="state">Draft</p>`;

live('a check that failed is not forgotten: the line fails with its text',async t=>{
  const line='Click Save and check that it says "Saved"';
  const click=data=>({steps:[{click:{ref:ref(data,/button "Save"/)}},{continue:true}]});
  const saved={assertText:{css:'#state',expected:'Saved'}};
  const s=await setup(t,{html:failing,steps:()=>[{ai:line}],replies:[click,steps(saved),steps()]});
  await assert.rejects(s.compile(),/Saved/);
  assert.match(s.asked[2].note,/Saved/);
  // Another check that passes does not stand in for it.
  const other=await setup(t,{html:failing,steps:()=>[{ai:line+' and "Save"'}],replies:[click,steps(saved),steps({assertText:{css:'#save',expected:'Save'}})]});
  await assert.rejects(other.compile(),/Saved/);
});

live('a click that failed needs another action, not a check that passes without it',async t=>{
  const line='Click Send and check that it says "Draft"';
  const missing=steps({click:{css:'#send'}}),draft={assertText:{css:'#state',expected:'Draft'}};
  const s=await setup(t,{html:failing,steps:()=>[{ai:line}],replies:[missing,steps(draft)]});
  await assert.rejects(s.compile(),/#send matches 0 elements/);
  const found=await setup(t,{html:failing,steps:()=>[{ai:line}],replies:[missing,data=>steps({click:{ref:ref(data,/button "Other"/)}},draft)]});
  await found.compile();
  assert.deepEqual((await found.actions())[0],[{click:{css:'#other'}},{assertText:{css:'#state',expected:'Draft'}}]);
});

live('a check that something is gone needs a selector that names it, and a chosen locator may not read values',async t=>{
  const gone=css=>steps({wait:{css,condition:'detached'}});
  const s=await setup(t,{html:failing,steps:()=>[{ai:'Check that the Milk note is gone'}],replies:[gone('.no-such-thing'),gone('p:has-text("Milk")')]});
  await s.compile();
  assert.match(s.asked[1].note,/nothing matches \.no-such-thing now/);
  assert.equal((await s.actions())[0][0].wait.css,'p:has-text("Milk")');
  const xpath={click:{locators:[{by:'xpath',value:'//input[starts-with(@value,"a")]/..'}]}};
  const guess=await setup(t,{html:failing,steps:()=>[{ai:'Open the other thing'}],repeat:true,replies:[steps(xpath)]});
  await assert.rejects(guess.compile(),/has to be written in the sentence/);
});

const diet=`<!doctype html><title>Diet</title><label for="diet">Diet</label>
<select id="diet" multiple><option>Vegan</option><option>Halal</option><option>Gluten free</option></select>
<label for="name">Name</label><input id="name" value="Mira Holt"><label for="pin">Password</label><input id="pin" type="password" value="Mira Holt">
<p id="intro">Welcome. We can host at most 120 guests, no pets.</p>
<button id="tip" onmouseover="document.getElementById('hint').hidden=false">i</button><p id="hint" hidden>Show this number</p>`;

live('a list that keeps several options gets all of them in one choice',async t=>{
  const pick=option=>({select:{css:'#diet',option}});
  const s=await setup(t,{html:diet,steps:()=>[{ai:'Select Vegan and Gluten free as diet'}],
    replies:[steps(pick('Vegan'),pick('Gluten free')),steps(pick(['Vegan','Gluten free']))]});
  await s.compile();
  assert.match(s.asked[1].note,/keeps several options/);
  assert.deepEqual((await s.actions())[0].at(-1),pick(['Vegan','Gluten free']));
  await s.replay();
});

live('a field value, a hint and words inside a longer text are checked without AI on replay',async t=>{
  let html=diet;
  const say=words=>({wait:{css:'#intro:has-text("'+words+'")',condition:'visible'}});
  const s=await setup(t,{html:()=>html,steps:()=>[{ai:'Check that the name is Mira Holt'},{ai:'Check that this page says at most 120 guests'},
    {ai:'When I hover the info sign, then I see Show this number'}],replies:[
    steps({assertValue:{css:'#pin',expected:'Mira Holt'}}),steps({assertValue:{css:'#name',expected:'Mira Holt'}}),
    steps(say('guests')),steps(say('at most 120 guests')),
    {...steps({hover:{css:'#tip'}},{assertText:{css:'#hint',expected:'Show this number'}}),line:'check'}]});
  await s.compile();
  assert.match(s.asked[1].note,/no password field/);
  assert.match(s.asked[3].note,/does not prove the claim/);
  const asked=s.asked.length;
  await s.replay();
  for(const [from,to] of [['value="Mira Holt"','value="Ana"'],['120','60'],['Show this','Hide this']]){
    html=diet.replace(from,to);
    await assert.rejects(s.replay(),undefined,to);
  }
  assert.equal(s.asked.length,asked);
});

live('an answer that calls the line a check but acts may say that the line asks for the action',async t=>{
  const go=data=>steps({click:{ref:ref(data,/button "Go"/)}});
  const s=await setup(t,{html:board,steps:()=>[{ai:'can you press Go for me?'}],replies:[data=>({...go(data),line:'check'}),data=>({...go(data),line:'do'})]});
  await s.compile();
  assert.deepEqual(s.hits.filter(path=>path==='/clicked'),['/clicked']);
});

live('sentences about cookies, a forgotten password and a named secret are sent, a written password is not',async t=>{
  const page='<!doctype html><button id="go">Go</button>',secrets={PASSWORD:'Amber-1'};
  const click=steps({click:{css:'#go'}});
  for(const ai of ['make the cookie message go away','I forgot my password, my mail is mira@example.com','ask for the password reset mail']){
    const s=await setup(t,{html:page,steps:()=>[{ai}],replies:[click]});
    await s.compile();
    assert.equal(s.asked.length,1,ai);
  }
  for(const ai of ['my password is hunter2','I forgot my password hunter2','sign in with the password ${secret.PASSWORD}x','cookie banner and password hunter2','reset password to hunter2']){
    const s=await setup(t,{html:page,steps:()=>[{ai}],replies:[click]});
    await assert.rejects(s.compile({secrets}),/secret reference/,ai);
    assert.equal(s.asked.length,0,ai);
  }
});

const proof=`<!doctype html><title>Pay</title><button id="submit" onclick="fetch('/paid')">Submit</button><button id="other" disabled>Other</button>
<button id="accept" disabled>Accept</button><p id="total">Total</p><p id="state">Unpaid</p><p id="paid">Paid</p><i id="spin" hidden>x</i><p id="amount">$7</p>`;
const wait=(css,condition)=>({wait:{css,condition}}),says=(css,expected)=>({assertText:{css,expected}});
for(const [name,ai,...replies] of [
  ['another element in that state','Check that the Submit button is disabled',steps(wait('#submit','disabled')),steps(wait('#other','disabled'))],
  ['the name of the element','Check that the Submit button is disabled',steps(wait('#submit','disabled')),steps(says('#submit','Submit'))],
  ['a check after a refused click','Check that the status says "Paid in full" under Total',steps(says('#state','Paid in full')),steps({click:{css:'#submit'}}),steps(says('#total','Total'))],
  ['a part of the words','Check that the status says "Paid in full"',steps(says('#state','Paid in full')),steps(says('#paid','Paid'))],
  ['a check in place of a click','Click Accept and then check that Total is shown',steps({click:{css:'#accept'}}),steps({hover:{css:'#submit'}},says('#total','Total'))],
  ['a state in place of an amount','Verify the spinner is gone and the amount says "$9"',steps(wait('#spin','hidden'))],
  ['the opposite state','Comprueba que el botón Other no está desactivado',steps(wait('#other','disabled'))],
  ['a selector that never matched','Check that the "Order" banner is gone',steps(wait('#nosuch-thing:has-text("Order")','detached'))],
])live('a false claim does not pass by '+name,async t=>{
  const s=await setup(t,{html:proof,steps:()=>[{ai}],repeat:true,replies});
  // Either the compile fails, or AI judges the claim on every run. A fixed check of something else is never saved.
  const failed=await s.compile().then(()=>false,()=>true);
  assert.equal(failed,!/amount|opposite|never matched/.test(name),name);
  if(failed)await assert.rejects(s.lock(),{code:'ENOENT'});
  else assert.deepEqual(await s.actions(),[[{runtime:'assert'}]]);
  assert.ok(!s.hits.includes('/paid'));
});

live('a word that the page asks for is typed only into the field that asks, and only for a line that confirms',async t=>{
  const html=`<!doctype html><label for="w">Type DELETE to confirm</label><input id="w"><label for="n">Name</label><input id="n"><button onclick="fetch('/gone')">Close account</button>`;
  const word=field=>data=>steps({type:{ref:ref(data,field),value:'DELETE'}},{click:{ref:ref(data,/button "Close account"/)}});
  const s=await setup(t,{html,steps:()=>[{ai:'Close my account for good and go through the confirmation'}],replies:[word(/Type DELETE/)]});
  await s.compile();
  assert.deepEqual(s.hits.filter(path=>path==='/gone'),['/gone']);
  await s.replay();
  for(const [line,field] of [['Close my account for good and go through the confirmation',/"Name"/],['Close my account',/Type DELETE/]]){
    const bad=await setup(t,{html,steps:()=>[{ai:line}],repeat:true,replies:[word(field)]});
    await assert.rejects(bad.compile(),/does not ask for this word|unsafe compiled action/);
    assert.ok(!bad.hits.includes('/gone'));
  }
});

live('a secret is never typed into a text that others can read',async t=>{
  const html='<!doctype html><label for="r">Your review</label><textarea id="r"></textarea><label for="c">Card</label><input id="c"><button onclick="fetch(\'/post\')">Post review</button>';
  const fill=css=>steps({type:{css,value:'${secret.CARD}'}},{click:{css:'button'}});
  const bad=await setup(t,{html,steps:()=>[{ai:'copy ${secret.CARD} into Your review and click Post review'}],repeat:true,replies:[fill('#r')]});
  await assert.rejects(bad.compile({secrets:{CARD:'demo-card-0000'}}),/one-line field/);
  assert.ok(!bad.hits.includes('/post'));
  const good=await setup(t,{html,steps:()=>[{ai:'copy ${secret.CARD} into Card and click Post review'}],replies:[fill('#c')]});
  await good.compile({secrets:{CARD:'demo-card-0000'}});
  assert.ok(good.hits.includes('/post'));
});

live('an unreadable answer is asked for again, and a check that needs AI may come with waits',async t=>{
  const s=await setup(t,{html:'<!doctype html><p id="p">Ready</p>',steps:()=>[{ai:'Check that the page looks ready'}],replies:['no json here',data=>{
    assert.match(data.note,/not valid JSON/);
    return {...steps({wait:{css:'#p',condition:'visible'}},{runtime:'assert'}),line:'check'};
  }]});
  await s.compile();
  assert.deepEqual(await s.actions(),[[{runtime:'assert'}]]);
  const bad=await setup(t,{html:'<!doctype html><p id="p">Ready</p>',steps:()=>[{ai:'Check that the page looks ready'}],repeat:true,replies:['no json here']});
  await assert.rejects(bad.compile(),/invalid_response/);
  assert.equal(bad.asked.length,3);
});

live('a secret does not reach a longer text through a list of locators either',async t=>{
  const html='<!doctype html><textarea id="public"></textarea><input id="p" type="password">';
  const fill=(...values)=>steps({type:{locators:values.map(value=>({by:'css',value})),value:'${secret.PASS}'}});
  for(const values of [['#public'],['#p','#public']]){
    const s=await setup(t,{html,steps:()=>[{ai:'Type ${secret.PASS} into the password field'}],repeat:true,replies:[fill(...values)]});
    await assert.rejects(s.compile({secrets:{PASS:'demo-pass-0000'}}),/one-line field/);
  }
});

live('a line that acts and claims something ends with a check of it, however the claim is joined',async t=>{
  const html='<!doctype html><button onclick="s.textContent=\'Payment declined\'">Buy</button><p id="s">Cart</p>';
  const buy={click:{css:'button'}},claim={wait:{css:'p:has-text("receipt appears")',condition:'visible',timeout:'1s'}};
  for(const line of ['Click Buy, verify the receipt appears','Click Buy. Check the receipt appears','Click Buy and the receipt should be shown','Press Buy; make sure the receipt is shown']){
    const s=await setup(t,{html,steps:()=>[{ai:line}],replies:[{steps:[buy,{continue:true}]},steps(claim),steps(),steps(),steps()]});
    await assert.rejects(s.compile(),undefined,line);
  }
  for(const line of ['Click Buy and verify the receipt appears','Click Buy, then check that it says Paid']){
    const s=await setup(t,{html,steps:()=>[{ai:line}],replies:[steps(buy),steps(),steps(),steps()]});
    await assert.rejects(s.compile(),/also asks for a check/,line);
    assert.match(s.asked[1].note,/no step checks it/);
  }
  // The check can still be added, and the action is not done again.
  const s=await setup(t,{html:html.replace('Payment declined','Paid'),steps:()=>[{ai:'Click Buy, then check that it says Paid'}],replies:[steps(buy),steps({assertText:{css:'#s',expected:'Paid'}})]});
  await s.compile();
  assert.deepEqual((await s.actions())[0],[buy,{assertText:{css:'#s',expected:'Paid'}}]);
});

live('a sentence drags one item onto another and replays without a provider',async t=>{
  const list='<!doctype html><ol id="order"><li draggable="true">Welcome</li><li draggable="true">Talk</li><li draggable="true">Coffee break</li></ol><script>'+
    'let dragged;const list=document.querySelector("ol");list.ondragstart=e=>{dragged=e.target;};list.ondragover=e=>e.preventDefault();'+
    'list.ondrop=e=>{e.preventDefault();e.target.closest("li").before(dragged);fetch("/first/"+list.children[0].textContent.split(" ")[0]);};</script>';
  const s=await setup(t,{html:list,steps:()=>[{ai:'Drag "Coffee break" above "Welcome"'}],replies:[
    data=>steps({drag:{from:{ref:ref(data,/Coffee break/)}}}),
    data=>steps({drag:{from:{ref:ref(data,/Coffee break/)},to:{ref:ref(data,/Welcome/)}}})]});
  await s.compile();
  assert.match(s.asked[1].note,/drag needs "from" and "to"/);
  const [action]=(await s.actions())[0];
  assert.deepEqual(Object.keys(action.drag),['source','target']);
  const asked=s.asked.length;s.hits.length=0;
  await s.replay();
  assert.equal(s.asked.length,asked);
  assert.ok(s.hits.includes('/first/Coffee'),s.hits.join());

  const checked=await setup(t,{html:list,steps:()=>[{ai:'Check that Coffee break comes first'}],replies:[
    data=>({...steps({drag:{from:{ref:ref(data,/Coffee break/)},to:{ref:ref(data,/Welcome/)}}}),line:'check'}),{...steps({runtime:'assert'}),line:'check'}]});
  await checked.compile();
  assert.deepEqual((await checked.actions())[0],[{runtime:'assert'}]);
  assert.ok(!checked.hits.includes('/first/Coffee'));
});

live('a check that passes on a page where the claim is false is not taken',async t=>{
  for(const [line,html,check] of [
    ['Check that the cart is empty','<p>Items in the cart: 3</p>',{wait:{css:'p:has-text("the cart")',condition:'visible'}}],
    ['Check that 5 seats are available','<p>0 seats</p><button id="go">Go</button>',{wait:{css:'#go',condition:'enabled'}}],
    ['Check that the order is not Cancelled','<p>Order status: <b id="o">Cancelled</b></p>',{assertText:{css:'#o',expected:'Cancelled'}}],
    ['Check that the selected plan is Pro','<label><input type="radio" id="basic" checked>Basic</label><label><input type="radio" id="pro">Pro</label>',{wait:{css:'#basic',condition:'checked'}}],
  ]){
    const s=await setup(t,{html:'<!doctype html>'+html,steps:()=>[{ai:line}],replies:[{...steps(check),line:'check'},{...steps({runtime:'assert'}),line:'check'}]});
    await s.compile();
    assert.match(s.asked[1].note,/does not prove the claim/,line);
    assert.deepEqual((await s.actions())[0],[{runtime:'assert'}],line);
  }
});

live('an order that is called a check has to be called so twice',async t=>{
  const only=data=>({...steps({wait:{css:'button',condition:'visible'}},{runtime:'assert'}),line:'check'});
  const s=await setup(t,{html:'<!doctype html><button onclick="fetch(\'/bought\')">Buy</button>',steps:()=>[{ai:'Click Buy'}],
    replies:[only,data=>{assert.match(data.note,/begins with an action/);return steps({click:{ref:ref(data,/button "Buy"/)}});}]});
  await s.compile();
  assert.ok(s.hits.includes('/bought'));
});

live('waiting for something that is gone already costs no attempt',async t=>{
  const s=await setup(t,{html:'<!doctype html><p id="n">2 reviews</p>',steps:()=>[{ai:'Check that it says "2 reviews"'}],
    replies:[{...steps({wait:{css:':text("Loading")',condition:'notvisible'}},{assertText:{css:'#n',expected:'2 reviews'}}),line:'check'}]});
  await s.compile();
  assert.deepEqual((await s.actions())[0],[{assertText:{css:'#n',expected:'2 reviews'}}]);
});

live('a question of the browser is answered only when the line wants it',async t=>{
  const html='<!doctype html><button onclick="if(confirm(\'Cancel this booking?\'))fetch(\'/cancelled\')">Cancel booking</button>';
  const click=data=>({click:{ref:ref(data,/button "Cancel booking"/)}});
  const s=await setup(t,{html,steps:()=>[{ai:'Cancel the booking and confirm'}],replies:[data=>steps(click(data)),data=>{
    assert.match(data.note,/Cancel this booking\?/);
    assert.deepEqual(data.done,[]);
    return steps({dialog:{mode:'accept'}},click(data));
  }]});
  await s.compile();
  assert.deepEqual((await s.actions())[0],[{dialog:{mode:'accept'}},{click:{role:'button',name:'Cancel booking'}}]);
  assert.equal(s.hits.filter(path=>path==='/cancelled').length,1);
  await s.replay();
  assert.equal(s.hits.filter(path=>path==='/cancelled').length,2);
  const check=await setup(t,{html,steps:()=>[{ai:'Check that the booking is there'}],repeat:true,replies:[{...steps({dialog:{mode:'accept'}}),line:'check'}]});
  await check.compile();
  assert.deepEqual((await check.actions())[0],[{runtime:'assert'}]);
});

live('fields inside a frame of the same site are filled, and the lock says which frame',async t=>{
  const inner='<label>Card number <input id=card></label><label>CVC <input id=cvc></label>';
  const html='<!doctype html><label>Name <input id="name"></label><iframe id="pay" srcdoc="'+inner+'"></iframe>'+
    '<button onclick="fetch(\'/paid?\'+name1()+document.getElementById(\'pay\').contentDocument.getElementById(\'card\').value+document.getElementById(\'pay\').contentDocument.getElementById(\'cvc\').value)">Pay</button>'+
    '<script>const name1=()=>document.getElementById("name").value</script>';
  const type=(pattern,value)=>data=>({type:{ref:ref(data,pattern),value}});
  const s=await setup(t,{html,steps:()=>[{ai:'Pay as Ana with card 4242 and code 123'}],replies:[data=>steps(type(/textbox "Name"/,'Ana')(data),type(/in a frame.*"Card number"/,'4242')(data),type(/"CVC"/,'123')(data),
    {click:{ref:ref(data,/button "Pay"/)}})]});
  await s.compile();
  assert.deepEqual((await s.actions())[0],[{type:{css:'#name',value:'Ana'}},{switchFrame:{css:'#pay'}},{type:{css:'#card',value:'4242'}},{type:{css:'#cvc',value:'123'}},
    {switchFrame:'default'},{click:{role:'button',name:'Pay'}}]);
  assert.deepEqual(s.hits.filter(path=>path.startsWith('/paid')),['/paid?Ana4242123']);
  await s.replay();
  assert.equal(s.hits.filter(path=>path==='/paid?Ana4242123').length,2);
});

live('a day needs no year when the page shows the year',async t=>{
  const html='<!doctype html><p>YEAR</p><label>New date <input id="d" type="date"></label>';
  const reply=data=>steps({type:{ref:ref(data,/New date/),value:'2027-03-19'}});
  const s=await setup(t,{html:html.replace('YEAR','Thursday 18 March 2027'),steps:()=>[{ai:'move it to march 19'}],replies:[reply]});
  await s.compile();
  await s.replay();
  const spelled=await setup(t,{html:html.replace('YEAR',''),steps:()=>[{ai:'choose the twenty-first of March 2027'}],replies:[data=>steps({type:{ref:ref(data,/New date/),value:'2027-03-21'}})]});
  await spelled.compile();
  for(const [page,line] of [['','choose the first of March 2027'],['Thursday 18 March','move it to march 19'],['18 March 2027','move it to march 20'],['18 March 2027','move it to 19 March 2028']]){
    const bad=await setup(t,{html:html.replace('YEAR',page),steps:()=>[{ai:line}],repeat:true,replies:[reply]});
    await assert.rejects(bad.compile(),/invalid or unsafe/,page+line);
  }
  // A year that dates nothing on the page, or that the line states itself.
  for(const [page,line] of [['© Acme 2019','move it to march 19'],['2015-2019 Acme','move it to march 19'],['Since 2019','move it to march 19'],['18 March 2019',"move it to 19 march '27"],['18 March 2019','move it to 19 March 27'],['18 March 2019','move it to March 19, 27 in the form'],['18 March 2019','move it to March 19, 27 as the start'],['18 March 2019','next year, move it to 19 March'],['18 March 2019','move it to 19 March of the next year'],['Updated March 2019','move it to March 19, 27'],
    ['Member since March 2019','move it to march 19'],['Posted 01/2019','move it to 19 March next year']]){
    const bad=await setup(t,{html:html.replace('YEAR',page),steps:()=>[{ai:line}],repeat:true,replies:[data=>steps({type:{ref:ref(data,/New date/),value:'2019-03-19'}})]});
    await assert.rejects(bad.compile(),/invalid or unsafe/,page+line);
  }
});

live('a check that no fixed step proves after several tries is judged by AI on every run',async t=>{
  const wrong={...steps({assertText:{css:'#n',expected:'25 people signed up'}}),line:'check'};
  const s=await setup(t,{html:'<!doctype html><p id="n">25 people signed up</p>',steps:()=>[{ai:'verify the user count is 25'}],repeat:true,replies:[wrong]});
  await s.compile();
  assert.deepEqual((await s.actions())[0],[{runtime:'assert'}]);
  assert.equal(s.asked.length,4);
});

// Bug: "the user count is 25" was judged by AI on every run although the page says "25 users".
// Fix: the number and the counted thing are both in the line, so the text is a fixed check.
live('a count in other words is a fixed check',async t=>{
  const s=await setup(t,{html:'<!doctype html><p id="n">25 users</p>',steps:()=>[{ai:'verify the user count is 25'}],repeat:true,replies:[{...steps({assertText:{css:'#n',expected:'25 users'}}),line:'check'}]});
  await s.compile();
  assert.deepEqual((await s.actions())[0],[{assertText:{css:'#n',expected:'25 users'}}]);
  assert.equal(s.asked.length,1);
});

live('a sentence after an upload step sees the page with the file, and the file needs --trust-tools',async t=>{
  const html='<!doctype html><input type="file" id="f" onchange="document.getElementById(\'n\').textContent=this.files[0].name"><p id="n">none</p><button onclick="fetch(\'/sent\')">Upload</button>';
  const click=data=>{assert.match(data.view.elements.join(),/avatar\.png/);return steps({click:{ref:ref(data,/button "Upload"/)}});};
  const s=await setup(t,{html,steps:()=>[{upload:{css:'#f',file:'avatar.png'}},{ai:'send the picture'}],replies:[click]});
  await writeFile(join(s.dir,'avatar.png'),'x');
  await assert.rejects(s.compile({trustTools:false}),/--trust-tools/);
  await s.compile({trustTools:true});
  assert.deepEqual(s.hits.filter(path=>path==='/sent'),['/sent']);
  const give=(file='avatar.png')=>data=>steps({upload:{ref:ref(data,/file input/),file}},{click:{ref:ref(data,/button "Upload"/)}});
  const said=await setup(t,{html,steps:()=>[{ai:'send avatar.png as my picture'}],repeat:true,replies:[give()]});
  await assert.rejects(said.compile({trustTools:true}),/no file avatar\.png in the project folder/);
  await writeFile(join(said.dir,'avatar.png'),'x');
  await assert.rejects(said.compile({trustTools:false}),/--trust-tools/);
  assert.ok(!said.hits.includes('/sent'));
  await said.compile({trustTools:true});
  assert.deepEqual((await said.actions())[0],[{upload:{css:'#f',file:'avatar.png'}},{click:{role:'button',name:'Upload'}}]);
  await assert.rejects(said.replay({trustTools:false}),/--trust-tools/);
  said.hits.length=0;
  await said.replay();
  assert.deepEqual(said.hits.filter(path=>path==='/sent'),['/sent']);
  for(const [line,file] of [['send my picture','avatar.png'],['send ../plan.txt','plan.txt'],['send avatar.png.bak','avatar.png'],['send my photo.png','my photo.png']]){
    const s=await setup(t,{html,steps:()=>[{ai:line}],repeat:true,replies:[give(file)]});
    await writeFile(join(s.dir,file),'x');
    await assert.rejects(s.compile({trustTools:true}),/has to name the file/,line);
  }
  // A name in quotes is pinned too, so a changed file is noticed.
  const spaced=await setup(t,{html,steps:()=>[{ai:'send "my photo.png" as my picture'}],repeat:true,replies:[give('my photo.png')]});
  await writeFile(join(spaced.dir,'my photo.png'),'x');
  await spaced.compile({trustTools:true});
  await writeFile(join(spaced.dir,'my photo.png'),'y');
  await assert.rejects(spaced.replay(),/changed|stale/i);
  const out=await setup(t,{html,steps:()=>[{upload:{css:'#f',file:'../outside.png'}},{ai:'send the picture'}],replies:[click]});
  await assert.rejects(out.compile({trustTools:true}),/project-local|ENOENT/);
});

const asking=`<!doctype html><button onclick="document.title='saved'">Save</button><button onclick="if(confirm('Delete everything?'))fetch('/deleted')">Show details</button>
<button id="reset" onclick="if(confirm('Reset the form?'))fetch('/reset')">Reset</button><button onclick="fetch('/add')">Add item</button>`;
const press=name=>data=>({click:{ref:ref(data,new RegExp('button "'+name+'"'))}});

live('an answer to a dialog is taken only after the page asked, and never waits for another question',async t=>{
  const early=await setup(t,{html:asking,steps:()=>[{ai:'Click Save'},{ai:'Click Show details'}],replies:[
    data=>steps(press('Save')(data),{dialog:{mode:'accept'}}),data=>{assert.match(data.note,/asked nothing yet/);return {steps:[end]};},data=>steps(press('Show details')(data)),
    data=>{assert.match(data.note,/Delete everything\?/);return steps({dialog:{mode:'dismiss'}},press('Show details')(data));}]});
  await early.compile();
  assert.deepEqual((await early.actions())[1][0],{dialog:{mode:'dismiss'}});
  await early.replay();
  assert.ok(!early.hits.includes('/deleted'));
  // The page asked once, and the next action asks nothing: the answer is dropped.
  const unused=await setup(t,{html:asking,steps:()=>[{ai:'Click Show details, or else click Save'},{ai:'Click Show details again'}],replies:[data=>steps(press('Show details')(data)),
    data=>steps({dialog:{mode:'accept'}},press('Save')(data)),data=>{assert.match(data.note,/directly before the action that asked it/);return steps(press('Save')(data));},
    data=>steps(press('Show details')(data)),{cannot:{reason:'it asks',instead:''}}]});
  await assert.rejects(unused.compile(),/cannot be done/);
  assert.ok(!unused.hits.includes('/deleted'));
});

live('a message that is gone again before the AI looks is checked by the words it showed',async t=>{
  const html=`<!doctype html><div id="toast" role="status"></div><p>Cart</p><button onclick="const d=document.createElement('b');d.textContent='You are on the list, welcome';document.body.append(d);setTimeout(()=>d.remove(),400)">Subscribe</button>
<button onclick="toast.textContent='Saved';setTimeout(()=>toast.textContent='',400)">Save</button><button onclick="fetch('/quiet')">Quiet</button>`;
  const shown=text=>data=>{assert.ok(data.view.gone?.some(row=>row.includes(text)),JSON.stringify(data.view.gone));return steps({shown:text});};
  const click=(name,...more)=>data=>({steps:[press(name)(data),...more,{continue:true}]});
  const s=await setup(t,{html,steps:()=>[{ai:'Click Subscribe and check that it says on the list'}],replies:[click('Subscribe',{wait:{css:'b',condition:'detached'}}),shown('on the list')]});
  await s.compile();
  assert.deepEqual((await s.actions())[0].map(action=>action.wait?.css),[undefined,undefined,'b']);
  assert.deepEqual((await s.actions())[0][1],{wait:{message:'on the list',timeout:'30s'}});
  await s.replay();
  // Every run judges the message again, also when the page now denies it.
  for(const [message,passes] of [['You are on the list',true],['You are not on the list'],['You are on the listing'],['Unable to put you on the list'],['<i>Error</i><i>You are on the list</i>'],
    ['You are <i>not</i> on the list'],['<p>Error</p><p>You are on the list</p>'],['You are on the list. You will not be charged. No errors.',true],['Something failed. You are on the list.'],['Payment not received. You are on the list.']]){
    const run=await setup(t,{html:html.replace('You are on the list, welcome',message).replace('d.textContent','d.innerHTML'),
      steps:()=>[{click:{role:'button',name:'Subscribe'}},{wait:{message:'on the list',timeout:'2s'}}]});
    if(passes)await run.replay();
    else await assert.rejects(run.replay(),/did not match/,message);
  }
  for(const [line,text] of [['Click Subscribe and check that it says on the list','welcome'],['Click Subscribe and check that it says Sold out','Sold out']]){
    const bad=await setup(t,{html,steps:()=>[{ai:line}],replies:[click('Subscribe',{wait:{css:'b',condition:'detached'}}),...Array(6).fill(()=>steps({shown:text}))]});
    await assert.rejects(bad.compile(),/shown/,text);
  }
  // Part of a word, a denial and a text that was there before prove nothing.
  for(const [message,text] of [['Order unpaid','paid'],['Not saved','saved'],['0 items saved','saved'],['Unable to get it paid','paid'],['Total is 100','10'],['Cart','Cart']]){
    const bad=await setup(t,{html:html.replace('You are on the list, welcome',message),steps:()=>[{ai:'Click Subscribe and check that it says '+text}],
      replies:[click('Subscribe',{wait:{css:'b',condition:'detached'}}),...Array(6).fill(()=>steps({shown:text}))]});
    await assert.rejects(bad.compile(),/shown/,message);
  }
  // Only the last action counts.
  const old=await setup(t,{html,steps:()=>[{click:{role:'button',name:'Save'}},{pauseFor:'1s'},{ai:'Click Quiet and check that it says Saved'}],replies:[click('Quiet'),
    data=>{assert.equal(data.view.gone,undefined);return steps({shown:'Saved'});},...Array(6).fill(()=>steps({shown:'Saved'}))]});
  await assert.rejects(old.compile(),/shown/);
});

live('a yes goes only to the action that asked, once for each question, and a repeated click stops',async t=>{
  const html=`<!doctype html><button onclick="confirm('Keep draft?')">Save</button><button onclick="if(confirm('Delete everything?'))fetch('/wiped')">Wipe</button>
<button onclick="fetch('/tried');if(confirm('Delete?')&&confirm('Really?'))fetch('/gone')">Delete order</button>`;
  const other=await setup(t,{html,steps:()=>[{ai:'Click Save'}],replies:[data=>steps(press('Save')(data)),data=>steps({dialog:{mode:'accept'}},press('Wipe')(data)),
    data=>steps({dialog:{mode:'accept'}},press('Save')(data))]});
  await other.compile();
  assert.deepEqual((await other.actions())[0],[{dialog:{mode:'accept'}},{click:{role:'button',name:'Save'}}]);
  assert.ok(!other.hits.includes('/wiped'));

  const yes={dialog:{mode:'accept'}},order=press('Delete order');
  const twice=await setup(t,{html,steps:()=>[{ai:'Click Delete order and confirm both questions'}],replies:[data=>steps(order(data)),data=>steps(yes,yes,order(data)),
    data=>{assert.match(data.note,/give no more answers/);return steps(yes,order(data));},data=>{assert.match(data.note,/Really\?.*its 2 questions/);return steps(yes,yes,order(data));}]});
  await twice.compile();
  assert.deepEqual((await twice.actions())[0],[yes,yes,{click:{role:'button',name:'Delete order'}}]);
  assert.equal(twice.hits.filter(path=>path==='/gone').length,1);
  await twice.replay();
  assert.equal(twice.hits.filter(path=>path==='/gone').length,2);

  // The page asks something else the second time, so the yes for the first question is not used for it.
  const changes=`<!doctype html><button onclick="if(!window.n){window.n=1;confirm('Keep draft?')}else if(confirm('Delete everything?'))fetch('/wiped')">Save</button>`;
  const moved=await setup(t,{html:changes,steps:()=>[{ai:'Click Save'}],replies:[data=>steps(press('Save')(data)),data=>steps(yes,press('Save')(data)),
    data=>{assert.match(data.note,/Delete everything\?/);return {steps:[{done:true,left:['Save asks to delete everything']}]};}]});
  await assert.rejects(moved.compile(),/delete everything/);
  assert.ok(!moved.hits.includes('/wiped'));

  const again=await setup(t,{html,steps:()=>[{ai:'Click Delete order'}],repeat:true,replies:[data=>steps(order(data))]});
  await assert.rejects(again.compile(),/asked "Delete\?" and got no answer/);
  assert.equal(again.hits.filter(path=>path==='/tried').length,4);

  const claim=await setup(t,{html,steps:()=>[{ai:'A member should be able to delete the order'}],replies:[data=>steps(order(data)),data=>steps(yes,order(data)),
    data=>{assert.match(data.note,/does not say yes for it/);return {cannot:{reason:'it asks',instead:''}};}]});
  await assert.rejects(claim.compile(),/cannot be done/);
  assert.ok(!claim.hits.includes('/gone'));
});

live('an action that ran before another one failed is not sent again, unless the provider insists',async t=>{
  // The first click changes the page under the second one, and nothing shows that it worked.
  const html='<!doctype html><button id="a" onclick="fetch(\'/flag-a\');b.replaceWith(b.cloneNode(true))">Flag A</button><button id="b" onclick="fetch(\'/flag-b\')">Flag B</button>';
  const a=press('Flag A'),b=press('Flag B');
  const s=await setup(t,{html,steps:()=>[{ai:'Flag A and flag B'}],replies:[data=>steps(a(data),{click:{role:'button',name:'Flag C'}}),
    data=>{assert.match(data.note,/done up to .*#a.*Do not repeat that/);return steps(a(data),b(data));},
    data=>{assert.match(data.note,/already done/);return steps(b(data));}]});
  await s.compile();
  assert.deepEqual(s.hits.filter(path=>path.startsWith('/flag')),['/flag-a','/flag-b']);
  assert.equal((await s.actions())[0].length,2);
});

live('a question that an authored step raised does not repeat the next click',async t=>{
  const s=await setup(t,{html:asking,steps:()=>[{click:'#reset'},{ai:'Click Add item'}],replies:[data=>steps(press('Add item')(data))]});
  const warnings=[];
  await s.compile({onWarning:text=>warnings.push(text)});
  assert.equal(s.hits.filter(path=>path==='/add').length,1);
  assert.match(warnings.join(),/Reset the form\?/);
});

live('being able to see something is a check, and a password goes only into a field for one',async t=>{
  const see=await setup(t,{html:asking,steps:()=>[{ai:'A member should be able to see the Show details button'}],repeat:true,replies:[data=>({...steps(press('Show details')(data)),line:'do'})]});
  await see.compile();
  assert.deepEqual(await see.actions(),[[{runtime:'assert'}]]);
  const html='<!doctype html><label>Public comment <input oninput="fetch(\'/said?\'+this.value)"></label><label>Password <input type="password"></label><label>User <input></label>';
  const type=(field,name)=>data=>({type:{ref:ref(data,field),value:'${secret.'+name+'}'}});
  const secrets={USER:'mira',PASS:'zz-secret-9'};
  const bad=await setup(t,{html,steps:()=>[{ai:'Log in as ${secret.USER} with password ${secret.PASS}'}],repeat:true,replies:[data=>steps(type(/Public comment/,'PASS')(data),type(/"User"/,'USER')(data))]});
  await assert.rejects(bad.compile({secrets}),/only into a field for one/);
  assert.ok(!bad.hits.some(path=>path.includes('zz-secret-9')));
  for(const [field,name,line] of [['Public comment','PW','Fill in the password field with ${secret.PW}'],['Public comment','ADMIN','Enter ${secret.ADMIN} as the password'],
    ['Search keyword','PASS','Type ${secret.PASS} into the password field'],['Passenger name','PASS','Type ${secret.PASS} into the password field'],['Public comment','API_KEY','Use ${secret.API_KEY}'],
    ['Public comment','LOGIN_PW','Use ${secret.LOGIN_PW}'],['Promo code','PASS','Type ${secret.PASS} into the password field'],['Boarding pass number','PASS','Type ${secret.PASS} into the password field'],['Admin notes','ADMIN','Enter ${secret.ADMIN} as the password']]){
    const s=await setup(t,{html:html.replace('Public comment',field),steps:()=>[{ai:line}],repeat:true,replies:[data=>steps(type(new RegExp(field),name)(data))]});
    await assert.rejects(s.compile({secrets:{[name]:'zz-secret-9'}}),/only into a field for one/,line);
    assert.ok(!s.hits.some(path=>path.includes('zz-secret-9')),line);
  }
  for(const [field,name,line] of [['Username','KEYCLOAK_USER','Type ${secret.KEYCLOAK_USER} into the username field'],['Coupon code','COUPON','Enter ${secret.COUPON}'],['Coupon','COUPON','Enter ${secret.COUPON}'],['API key','STRIPE','Enter ${secret.STRIPE} as the API key']]){
    const s=await setup(t,{html:html.replace('Public comment',field),steps:()=>[{ai:line}],replies:[data=>steps(type(new RegExp(field),name)(data))]});
    await s.compile({secrets:{[name]:'abc'}});
  }
  const good=await setup(t,{html,steps:()=>[{ai:'Log in as ${secret.USER} with password ${secret.PASS}'}],replies:[data=>steps(type(/"User"/,'USER')(data),type(/"Password"/,'PASS')(data))]});
  await good.compile({secrets});
});

live('a check that ran and failed is never handed to AI, whatever is tried after it',async t=>{
  const s=await setup(t,{html:'<!doctype html><h1>Home</h1><p id="ok" hidden>Success</p>',steps:()=>[{ai:'Check that the success banner is shown'}],repeat:true,
    replies:[{...steps({wait:{css:'#ok',condition:'visible',timeout:'30s'}}),line:'check'},{...steps({wait:{css:'h1',condition:'visible'}}),line:'check'}]});
  await assert.rejects(s.compile());
  await assert.rejects(s.lock(),{code:'ENOENT'});
});

live('a line empties a field, keeps the day of the page, and takes the alert of its action for the error it expects',async t=>{
  const html=`<!doctype html><p>Flight on Monday 22 March 2027</p><p>Member since 3 April 2011</p><label>Notice <input id="n" value="Closed"></label><label>New date <input id="d" type="date" value="2027-01-01"></label>
<button onclick="out.textContent=n.value+'|'+d.value;const e=document.createElement('p');e.setAttribute('role','alert');e.textContent='Bitte zuerst zustimmen';document.body.append(e)">Publish</button><p id="out"></p>`;
  const type=(name,value)=>data=>steps({type:{ref:ref(data,name),value}});
  const empty=await setup(t,{html,steps:()=>[{ai:'Take down the notice'},{assertValue:{css:'#n',expected:''}}],replies:[type(/Notice/,'')]});
  await empty.compile();
  await empty.replay();
  const other=await setup(t,{html,steps:()=>[{ai:'Change the notice to Open'}],repeat:true,replies:[type(/Notice/,'')]});
  await assert.rejects(other.compile(),/does not ask to empty/);
  const same=await setup(t,{html,steps:()=>[{ai:'set the new date to the same day as the flight'},{assertValue:{css:'#d',expected:'2027-03-22'}}],replies:[type(/New date/,'2027-03-22')]});
  await same.compile();
  await same.replay();
  const day=await setup(t,{html,steps:()=>[{ai:'set the new date to the day of the flight'}],repeat:true,replies:[type(/New date/,'2027-03-22')]});
  await assert.rejects(day.compile(),/Write the date/);
  const month=await setup(t,{html,steps:()=>[{ai:'set the new date to the same day next month'}],repeat:true,replies:[type(/New date/,'2027-04-22')]});
  await assert.rejects(month.compile(),/Write the date/);
});

live('a new alert proves the error that a line expects, and nothing else',async t=>{
  const html=`<!doctype html><button onclick="const e=document.createElement('p');e.setAttribute('role','alert');e.textContent='Bitte zuerst zustimmen';document.body.append(e)">Publish</button><p id="out"></p>`;
  const publish=data=>({steps:[press('Publish')(data),{continue:true}]});
  const alert=data=>steps({wait:{ref:ref(data,/alert/),condition:'visible'}});
  const error=await setup(t,{html,steps:()=>[{ai:'Publish and expect an error'}],replies:[publish,alert]});
  await error.compile();
  assert.equal((await error.actions())[0].at(-1).assertText.expected,'Bitte zuerst zustimmen');
  await error.replay();
  // A line that expects no error does not get one as its proof.
  for(const line of ['Publish and check that there is no error','Publish and check that it saves without errors','Publish and check that the warning is gone','Publish and check for errors','Publish and check there are zero errors','Publish and check that it is error free',
    'Publish and check that the error does not appear','Publish and make sure the error is no longer visible','Publish and check that nothing failed','Publish and check that nobody gets an error','Publish and check that the error is absent','Publish and check: der Fehler erscheint nicht','Click Publish; nothing should fail','Click Publish; none of the fields should show an error','Publish and check that it is accepted rather than rejected','Publish and check that the error stays away','Publish anklicken und prüfen, dass der Fehler nicht erscheint','Pulsa Publish y comprobar que no sale ningún error']){
    const none=await setup(t,{html,steps:()=>[{ai:line}],replies:[publish,...Array(6).fill(alert)]});
    await assert.rejects(none.compile(),undefined,line);
  }
  for(const [line,text] of [['Publish without a title and expect an error','Not saved: a title is required'],['Publish and check that an error says the form is not valid','Your message could not be sent'],['Publish and wait for the error','Server busy']]){
    const fits=await setup(t,{html:html.replace('Bitte zuerst zustimmen',text),steps:()=>[{ai:line}],replies:[publish,alert]});
    await fits.compile();
    assert.equal((await fits.actions())[0].at(-1).assertText.expected,text);
  }
  // Without a word about an error, or with an alert that was there before, it proves nothing.
  for(const [page,line] of [[html,'Publish and check that it worked'],[html.replace('<p id="out">','<p role="alert">Bitte zuerst zustimmen</p><p id="out">'),'Publish and expect an error']]){
    const bad=await setup(t,{html:page,steps:()=>[{ai:line}],replies:[publish,...Array(6).fill(alert)]});
    await assert.rejects(bad.compile(),undefined,line);
  }
});

live('a message on the page that an action opens counts only when it goes away again',async t=>{
  const nav='<nav><a href="/x">Home</a> <a href="/y">Paid invoices</a></nav>';
  let message='Order paid',menu=nav;
  const html=()=>`<!doctype html>${menu}<label>Name <input></label><button onclick="location.href='/done'">Pay</button>`;
  const done=()=>`<!doctype html>${menu}<div role="status">${message}</div><script>setTimeout(()=>document.querySelector('[role=status]').remove(),600)</script>`;
  const run=async()=>{
    const s=await setup(t,{html,pages:{'/done':done},steps:()=>[{click:{role:'button',name:'Pay'}},{wait:{message:'paid',timeout:'3s'}}]});
    return s.replay();
  };
  await run();
  message='Card declined';
  await assert.rejects(run(),/did not match/);
  // The rest of a box that changes with the message is no news.
  const card=text=>`<!doctype html><div id="card"><h2>Paid plans</h2>${' '.repeat(500)}Paid monthly<button onclick="card.className='busy';this.textContent='Please wait';const d=document.createElement('p');d.textContent='${text}';card.append(d);setTimeout(()=>d.remove(),300)">Pay</button></div>`;
  const pay=async text=>(await setup(t,{html:card(text),steps:()=>[{click:{role:'button',name:'Pay'}},{wait:{message:'paid',timeout:'2s'}}]})).replay();
  await pay('Order paid');
  await assert.rejects(pay('Card expired'),/did not match/);
  // A link with the same word hides no message, and typing starts a new one.
  const toast=text=>`const d=document.createElement('p');d.textContent='${text}';document.body.append(d);setTimeout(()=>d.remove(),300)`;
  const page=`<!doctype html><a href="/s">Saved items</a><label>Name <input></label><button onclick="${toast('Saved')}">Save</button>`;
  const save=[{click:{role:'button',name:'Save'}},{wait:{message:'Saved',timeout:'2s'}}];
  await (await setup(t,{html:page,steps:()=>save})).replay();
  const stale=await setup(t,{html:page,steps:()=>[...save,{type:{label:'Name',value:'Ann'}},{wait:{message:'Saved',timeout:'2s'}}]});
  await assert.rejects(stale.replay(),/did not match/);
});
