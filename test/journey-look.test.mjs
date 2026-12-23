// A provider that knows the new replies looks at the page, acts, and says what it did not do.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inflateSync} from 'node:zlib';
import {parse,stringify} from 'yaml';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {createProvider} from '../dist/journey/provider.js';
import {previewJourneyFreeze} from '../dist/journey/freeze.js';
import {minimumVersion,validate} from '../dist/schemas/index.js';

const chrome=process.env.MINIPERF_TEST_CHROME;
const live=(name,fn)=>test(name,{skip:!chrome,timeout:90000},fn);

async function listen(t,handler){
  const server=createServer(handler);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

/** A page, a project and a scripted model behind the built-in provider. Each reply sees the request's input. */
async function setup(t,{html,steps,replies=[],refuseImages=false,executor,vars={}}){
  const dir=await mkdtemp(join(tmpdir(),'look-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[],bodies=[],asked=[],images=[],prompts=[];
  const url=await listen(t,(req,res)=>{
    hits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(html);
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
    const next=queue.shift();
    if(!next)return res.writeHead(500).end();
    const reply=typeof next==='function'?next(data,images.at(-1)):next;
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]}));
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
  const replay=()=>runJourney(file,{frozen:true,signal,trustTools:true,directory:join(dir,'out')});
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
  assert.deepEqual(validate('journey-lock','1.4.0',value),['select and hover require journey-lock 1.5.0']);
  const asked=s.asked.length,before=await readFile(join(s.dir,'miniperf.lock.yaml'),'utf8');
  s.hits.length=0;
  await s.replay();
  assert.deepEqual(s.hits.filter(path=>/seat|logout/.test(path)),['/seat/13C','/seat/13D','/logout']);
  assert.equal(s.asked.length,asked,'replay asks nothing');
  assert.equal(await readFile(join(s.dir,'miniperf.lock.yaml'),'utf8'),before);
  // There is no pinned form of these two yet, and a copy that differs is never written.
  await assert.rejects(previewJourneyFreeze(s.file),/cannot pin a compiled select or hover/);
});

live('no request holds a password, a secret, a field value or anything off the allow list',async t=>{
  const html=`<!doctype html><title>Me secret-value-7</title><meta name="token" content="meta-token-zz">
    <h1>Profile</h1><p>Key secret-value-7</p><input type="password" aria-label="Password" value="pass-word-zz">
    <input aria-label="Name" value="field-value-zz"><input type="hidden" name="csrf" value="hidden-zz">
    <a href="/next?token=query-token-zz#frag-zz">Next</a><div data-token="data-zz">Box</div><textarea aria-label="Note">area-zz</textarea>`;
  const s=await setup(t,{html,steps:()=>[{ai:'Verify the title says Profile'}],vars:{},replies:[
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

live('an action that was not sent is tried again, twice at most',async t=>{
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
    steps({click:{css:'button'}}),steps({click:{css:'#none'}}),steps({click:{ref:99}})]});
  await assert.rejects(again.compile(),/\[99\] is not in the current view/);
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
      /cannot be done\. Answer of the AI: no archive button \[redacted\] x{200,} Instead: Delete it/],
    [{look:{get:'/notes'}},/invalid_response/],
  ]){
    const s=await setup(t,{html:'<!doctype html><button id="go">Go</button>',steps:()=>[{ai:'Archive the note'}],replies:[reply]});
    await assert.rejects(s.compile({secrets:{KEY:'secret-value-7'}}),message);
    await assert.rejects(s.lock(),{code:'ENOENT'});
  }
});

live('a check line runs no action, and a wait alone proves nothing',async t=>{
  const html=`<!doctype html><button onclick="fetch('/clicked')">Delete</button><p id="state">Ready</p>`;
  const s=await setup(t,{html,steps:()=>[{ai:'Verify it is Ready'}],replies:[
    data=>steps({click:{ref:ref(data,/button "Delete"/)}}),
    data=>{
      assert.match(data.note,/a check line may only assert or wait/);
      return steps({wait:{css:'#state',condition:'visible'}});
    }]});
  await assert.rejects(s.compile(),/invalid_response/);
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
  await assert.rejects(off.compile({sharePage:false}),/Answer of the AI: that is the load Instead: --users 50/);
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
