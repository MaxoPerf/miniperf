import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {stringify,parse} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';

const chrome=process.env.MINIPERF_TEST_CHROME;
const live=(name,fn)=>test(name,{skip:!chrome,timeout:60000},fn);
async function fixture(t,...steps){
  const root=await mkdtemp(join(process.cwd(),'.live-'));
  const traffic=[];
  let replace=false;
  const replaced=Promise.withResolvers();
  const server=createServer((req,res)=>{
    traffic.push([req.url,req.headers['x-demo']]);
    if(req.url==='/lookup') return res.end(JSON.stringify({path:'/'}));
    if(req.url==='/change') return res.end(String(replace));
    if(req.url==='/replaced'){replaced.resolve();return res.end();}
    res.setHeader('content-type','text/html');
    res.end(req.url==='/cart'?'<h1>Cart</h1>':
      `<script>async function refresh(){
         if(await (await fetch('/change')).text()==='true'){
           const target=document.querySelector('button');
           target.replaceWith(target.cloneNode(true));
           await fetch('/replaced');
         }else setTimeout(refresh,100);
      } window.onload=refresh;</script>`+
      '<input value="private-field"><p>private-body</p><button onclick="location.href=\'/cart\'">Reserve</button>'+
      '<div style="margin:24px"><button data-runtime-ai-redact>Private</button></div><a href="https://example.invalid/">External</a>'+
      '<a href="/help">Help</a><button>Duplicate</button><button>Duplicate</button>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const file=join(root,'miniperf.yaml');
  const lock=join(root,'miniperf.lock.yaml');
  const url='http://127.0.0.1:'+server.address().port;
  await writeFile(file,stringify({headers:{'X-Demo':'ok'},scenarios:{shop:{
    browser:{executablePath:chrome,timeout:'4s'},steps:[{go:url},...steps]
  }}}));
  const options={signal:AbortSignal.timeout(45000),live:true,trustTools:true};
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','--live','--trust-tools',...args],{cwd:root,timeout:30000});
  return {file,lock,root,options,traffic,cli,replace:()=>{replace=true;return replaced.promise;}};
}

live('live CLI resolves one accessible target, checks the next page and replays frozen without a provider',async t=>{
  const {file,lock,root,options,traffic,cli}=await fixture(t,{ai:'Click Reserve'},{assertText:{css:'h1',expected:'Cart'}});
  await cli('--json');
  const entries=parse(await readFile(lock,'utf8')).scenarios.shop.steps;
  assert.deepEqual(entries[0].actions,[{click:{role:'button',name:'Reserve'}}]);
  assert.deepEqual(traffic.filter(([p])=>p==='/cart'),[['/cart','ok']]);
  await runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,'out')});
  assert.equal(traffic.filter(([p])=>p==='/cart').length,2);
});
live('ambiguous and unsupported steps never become guesses or partial locks',async t=>{
  const {file,lock,options,traffic}=await fixture(t,{ai:'Click Duplicate'});
  await assert.rejects(compileJourney(file,options),/ambiguous/i);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  const unsupported=await fixture(t,{repeat:2,steps:[{go:'https://example.invalid'}]});
  await assert.rejects(compileJourney(unsupported.file,options),/live compilation/i);
  assert.deepEqual(unsupported.traffic,[]);
});
live('page sharing is explicit and provider replies must match a unique current candidate',async t=>{
  const {file,lock,options,traffic}=await fixture(t,{ai:'Choose the booking action'});
  const calls=[];
  const provider={async compile(prompt,tools,page){
    calls.push(page);
    return [{click:{role:'button',name:calls.length===1?'Missing':'Reserve'}}];
  }};
  await assert.rejects(compileJourney(file,{...options,provider}),/share-page/);
  assert.equal(calls.length,0);
  const settings={...options,provider,sharePage:true,allowGenerated:true};
  await assert.rejects(compileJourney(file,settings),/target/i);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  await compileJourney(file,settings);
  assert.deepEqual(calls[0].targets,[{role:'button',name:'Reserve'},{role:'link',name:'Help'}]);
  assert.doesNotMatch(JSON.stringify(calls),/private-|Duplicate/);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,1);
});

live('a replacement with the same accessible name invalidates the provider reply',async t=>{
  const {file,lock,options,traffic,replace}=await fixture(t,{ai:'Select a reservation'});
  let replaced=false;
  const provider={async compile(prompt,tools,page){
    assert.ok(page.targets.some(t=>t.name==='Reserve'));
    await replace();
    replaced=true;
    return [{click:{role:'button',name:'Reserve'}}];
  }};
  await assert.rejects(compileJourney(file,{...options,sharePage:true,allowGenerated:true,provider}),/changed live target/);
  assert.equal(replaced,true);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

live('live compilation executes a flow request and tool once before a browser instruction',async t=>{
  const {file,root,options,traffic}=await fixture(t);
  const doc=parse(await readFile(file,'utf8'));
  const [first]=doc.scenarios.shop.steps;
  doc.config={origin:first.go};
  doc.tools={links:'./links.mjs'};
  await writeFile(join(root,'links.mjs'),'export function url({origin,path}){return origin+path;}');
  await writeFile(join(root,'lookup.yaml'),stringify({steps:[
    {request:{url:'${config.origin}/lookup',status:200,extract:{path:'$.path'}}},
    {call:'links.url',with:{origin:'${config.origin}',path:'${path}'},save:'url'}
  ]}));
  doc.scenarios.shop.steps=[{transaction:'Search',steps:[
    {use:'./lookup.yaml'},{go:'${url}'},{ai:'Click Reserve'},{assertText:{css:'h1',expected:'Cart'}}
  ]}];
  await writeFile(file,stringify(doc));
  await compileJourney(file,options);
  assert.deepEqual(traffic.filter(([p])=>p==='/lookup'||p==='/cart'),[['/lookup','ok'],['/cart','ok']]);
});

live('a failed live assertion preserves the reviewed lock and never retries the click',async t=>{
  const {file,lock,options,traffic}=await fixture(t,{ai:'Click Reserve'});
  await compileJourney(file,options);
  const reviewed=await readFile(lock,'utf8');
  const doc=parse(await readFile(file,'utf8'));
  doc.scenarios.shop.steps.push({assertText:{css:'h1',expected:'Not a cart'}});
  await writeFile(file,stringify(doc));
  await assert.rejects(compileJourney(file,options),/assert|expected|timed out/i);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,2);
  assert.equal(await readFile(lock,'utf8'),reviewed);
});

test('preview, frozen and multi-browser selections refuse live traffic',async t=>{
  const {file,options,traffic}=await fixture(t,{ai:'Click Reserve'});
  for(const settings of [{preview:true},{frozen:true},{browsers:['chrome','webkit']}]){
    await assert.rejects(compileJourney(file,{...options,...settings}),/Live compilation/);
  }
  assert.deepEqual(traffic,[]);
});

live('a read-only instruction cannot be converted into a provider click',async t=>{
  const {file,options,traffic}=await fixture(t,{ai:'Verify the reservation succeeded'});
  let calls=0;
  const provider={async compile(){calls++;return [{click:{role:'button',name:'Reserve'}}];}};
  await assert.rejects(compileJourney(file,{...options,sharePage:true,allowGenerated:true,provider}),/click instruction/);
  assert.equal(calls,0);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
});
