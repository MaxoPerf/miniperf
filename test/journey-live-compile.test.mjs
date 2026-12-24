// tier: e2e
import {validate} from '../dist/schemas/index.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {stringify,parse} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {reader,readerEnv} from './helpers-reader.mjs';

const chrome=process.env.MINIPERF_TEST_CHROME;
// The first Chrome launch on a cold CI runner can take longer than the 4 s browser.timeout these tests use
// (the first live test failed that way on two runs of an unrelated PR). Launch it once, outside any test budget.
if(chrome)await promisify(execFile)(chrome,['--headless=new','--no-sandbox','--disable-gpu','--dump-dom','about:blank'],{timeout:60000}).catch(()=>{});
const live=(name,fn)=>test(name,{skip:!chrome,timeout:60000},fn);
// An exact click resolves on the live page only with --ask (SDK onQuestion) and a configured provider.
const unasked=async()=>assert.fail('unexpected question');
const exact={provider:reader,onQuestion:unasked};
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
      `<title>Book * club</title><script>async function refresh(){
         if(await (await fetch('/change')).text()==='true'){
           const target=document.querySelector('button');
           const second=document.getElementById('second');
           second.replaceWith(second.cloneNode(true));
           target.replaceWith(target.cloneNode(true));
           await fetch('/replaced');
         }else setTimeout(refresh,100);
      } window.onload=refresh;</script>`+
      '<input value="private-field"><p>private-body</p><button onclick="location.href=\'/cart\'">Reserve</button>'+
      '<div style="margin:24px"><button data-runtime-ai-redact>Private</button></div><a href="https://example.invalid/">External</a>'+
      '<a href="/help">Help</a><button id="first">Duplicate</button><button id="second" onclick="location.href=\'/cart\'">Duplicate</button>');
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
  const {env}=await readerEnv(t);
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile','--live','--trust-tools',...args],{cwd:root,env,timeout:30000});
  return {file,lock,root,env,options,traffic,cli,replace:()=>{replace=true;return replaced.promise;}};
}

live('live CLI resolves one accessible target, checks the next page and replays frozen without a provider',async t=>{
  const {file,lock,root,options,traffic,cli}=await fixture(t,{ai:'Click Reserve'},{assertText:{css:'h1',expected:'Cart'}});
  await cli('--ask','--json');
  const entries=parse(await readFile(lock,'utf8')).scenarios.shop.steps;
  assert.deepEqual(entries[0].actions,[{click:{role:'button',name:'Reserve'}}]);
  assert.deepEqual(traffic.filter(([p])=>p==='/cart'),[['/cart','ok']]);
  await runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,'out')});
  assert.equal(traffic.filter(([p])=>p==='/cart').length,2);
});
live('ambiguous and unsupported steps never become guesses or partial locks',async t=>{
  const {file,lock,options,traffic}=await fixture(t,{ai:'Click Duplicate'});
  // Without --ask the provider answers, and a name that two controls share is never clicked.
  const guess={compile:async()=>[{click:{role:'button',name:'Duplicate'}}]};
  await assert.rejects(compileJourney(file,{...options,provider:guess}),/needs to see the page/);
  await assert.rejects(compileJourney(file,{...options,provider:guess,allowGenerated:true}),/target/i);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  const unsupported=await fixture(t,{repeat:2,steps:[{scriptEval:'throw Error()'}]});
  await assert.rejects(compileJourney(unsupported.file,{...options,provider:reader}),/live compilation/i);
  assert.deepEqual(unsupported.traffic,[]);
});
live('page sharing is explicit and provider replies must match a unique current candidate',async t=>{
  const {file,lock,options,traffic}=await fixture(t,{ai:'Choose the booking action'});
  const calls=[];
  const provider={async compile(prompt,tools,page){
    calls.push(page);
    return [{click:{role:'button',name:calls.length===1?'Missing':'Reserve'}}];
  }};
  await assert.rejects(compileJourney(file,{...options,provider}),/needs to see the page/);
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

// integration feature: projectKeys/name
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
  await compileJourney(file,{...options,...exact});
  assert.deepEqual(traffic.filter(([p])=>p==='/lookup'||p==='/cart'),[['/lookup','ok'],['/cart','ok']]);
});

live('a failed live assertion preserves the reviewed lock and never retries the click',async t=>{
  const {file,lock,options,traffic}=await fixture(t,{ai:'Click Reserve'});
  await compileJourney(file,{...options,...exact});
  const reviewed=await readFile(lock,'utf8');
  const doc=parse(await readFile(file,'utf8'));
  doc.scenarios.shop.steps.push({assertText:{css:'h1',expected:'Not a cart'}});
  await writeFile(file,stringify(doc));
  await assert.rejects(compileJourney(file,{...options,...exact}),/assert|expected|timed out/i);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,2);
  assert.equal(await readFile(lock,'utf8'),reviewed);
});

test('preview, frozen and multi-browser selections refuse live traffic',async t=>{
  const {file,options,traffic}=await fixture(t,{ai:'Click Reserve'});
  for(const settings of [{preview:true},{frozen:true},{browsers:['chrome','webkit']}]){
    await assert.rejects(compileJourney(file,{...options,provider:reader,...settings}),/Live compilation/);
  }
  assert.deepEqual(traffic,[]);
});

// integration feature: stepActions/click
live('a read-only instruction cannot be converted into a provider click',async t=>{
  const {file,options,traffic}=await fixture(t,{ai:'Verify the reservation succeeded'});
  let calls=0;
  const provider={async compile(){calls++;return [{click:{role:'button',name:'Reserve'}},{done:true}];}};
  await assert.rejects(compileJourney(file,{...options,sharePage:true,allowGenerated:true,provider}),/only assert or wait/);
  assert.equal(calls,1);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
});

live('an SDK answer is tied to one question and the resulting click replays frozen',async t=>{
  const {file,lock,root,options,traffic}=await fixture(t,{ai:'Click Duplicate'},{assertText:{css:'h1',expected:'Cart'}});
  let questions=0;
  const onQuestion=async q=>{
    questions++;
    assert.equal(q.path,'steps[1]');
    assert.deepEqual(q.options,[{id:'first',label:'button #first'},{id:'second',label:'button #second'}]);
    assert.doesNotMatch(JSON.stringify(q),/private|external|https?:/i);
    return {questionId:q.id,optionId:'second'};
  };
  await compileJourney(file,{...options,provider:reader,onQuestion});
  const entry=parse(await readFile(lock,'utf8')).scenarios.shop.steps[0];
  assert.equal(entry.answer.optionId,'second');
  assert.equal(questions,1);
  assert.equal(traffic.filter(([p])=>p==='/').length,1);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,1);
  await runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,'out')});
  assert.equal(traffic.filter(([p])=>p==='/cart').length,2);
  assert.equal(questions,1);
});

live('a stale question or a replaced DOM control blocks dispatch and publication',async t=>{
  const {file,lock,options,traffic,replace}=await fixture(t,{ai:'Click Duplicate'});
  await assert.rejects(compileJourney(file,{...options,provider:reader,onQuestion:async()=>({questionId:'old',optionId:'second'})}),/stale/);
  await assert.rejects(compileJourney(file,{...options,provider:reader,onQuestion:async q=>{
    await replace();
    return {questionId:q.id,optionId:'second'};
  }}),/changed live target/);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

// feature: cliFlags/json
live('CLI answers through JSON stdin without restarting the live session',async t=>{
  const {root,env,traffic}=await fixture(t,{ai:'Click Duplicate'},{assertText:{css:'h1',expected:'Cart'}});
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'compile','--live','--ask','--json','--trust-tools'],{cwd:root,env,timeout:25000});
  t.after(()=>child.kill());
  let error='',output='',sent=false;
  child.stdout.on('data',data=>output+=data);
  child.stderr.on('data',data=>{
    error+=data;
    if(!sent&&error.includes('\n')){
      const row=error.split('\n').find(line=>line.startsWith('{"question":')&&line.endsWith('}'));
      if(!row)return;
      const {question}=JSON.parse(row);
      sent=true;
      child.stdin.end(JSON.stringify({questionId:question.id,optionId:'second'})+'\n');
    }
  });
  const result=await new Promise((ok,fail)=>{child.on('close',ok);child.on('error',fail);});
  assert.equal(result,0,error);
  assert.equal(JSON.parse(output).steps,3);
  assert.ok(sent);
  assert.equal(traffic.filter(([p])=>p==='/').length,1);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,1);
});

// feature: cliFlags/ask cliFlags/trust-tools
live('closing the answer channel aborts compilation without an action or a lock',async t=>{
  const {root,env,lock,traffic}=await fixture(t,{ai:'Click Duplicate'});
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'compile','--live','--ask','--json','--trust-tools'],{cwd:root,env,timeout:25000});
  t.after(()=>child.kill());
  let error='';
  child.stderr.on('data',data=>{
    error+=data;
    if(error.includes('"question"')) child.stdin.end();
  });
  const result=await new Promise((ok,fail)=>{child.on('close',ok);child.on('error',fail);});
  assert.equal(result,1,error);
  assert.match(error,/input closed/);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

live('reviewable page suggestions round-trip into native actions without modifying source or locks',async t=>{
  const {file,root,lock,cli,options,traffic}=await fixture(t,{ai:'Click Reserve'});
  const doc=parse(await readFile(file,'utf8'));
  const scenario=doc.scenarios.shop;
  const origin=scenario.steps[0].go;
  scenario.steps[0].go=origin+'/items/123?token=PRIVATE#fragment';
  const original=stringify(doc);
  await writeFile(file,original);
  await assert.rejects(cli('--ask','--suggest-pages'),/--json/);
  assert.equal(traffic.length,0);
  const preview=JSON.parse((await cli('--ask','--suggest-pages','--json')).stdout);
  assert.deepEqual(validate('journey-compile',preview.schemaVersion,preview),[]);
  assert.equal(preview.schemaVersion,'1.2.0');
  const page={match:{url:origin+'/items/*',title:'Book \\* club'},elements:{reserve:{role:'button',name:'Reserve'}}};
  assert.deepEqual(preview.suggestions,[{scenario:'shop',path:'steps[1]',page}]);
  assert.equal(await readFile(file,'utf8'),original);
  const before=await readFile(lock,'utf8');
  assert.ok(!before.includes(origin)&&!before.includes('PRIVATE'));
  const normal=await compileJourney(file,{...options,...exact});
  assert.ok(!Object.hasOwn(normal,'suggestions'));
  assert.equal(await readFile(lock,'utf8'),before);
  await writeFile(join(root,'library.yaml'),stringify({...preview.suggestions[0].page,elements:{
    ...page.elements,heading:{css:'h1'}
  }}));
  scenario.steps=[{go:origin+'/items/456'},{click:'library.reserve'},{assertText:{target:'library.heading',expected:'Cart'}}];
  const native=join(root,'another.yaml');
  await writeFile(native,stringify({...doc,pages:{library:'library.yaml'}}));
  const result=await runJourney(native,{signal:options.signal,directory:join(root,'results'),trustTools:true});
  assert.equal(result.completed,1);
  assert.equal(traffic.filter(([url])=>url==='/cart').length,3);
});

live('manual, pinned, masked and sensitive clicks are excluded from suggestions',async t=>{
  const {file,options}=await fixture(t,
    {click:{css:'#first'}},
    {ai:{action:'act',instruction:'Click Duplicate',compiled:{click:{css:'#first'}}}},
    {ai:'Click Private'},
    {ai:'Click Reserve'});
  await assert.rejects(compileJourney(file,{...options,provider:reader,live:false,suggestPages:true}),/require live/);
  const doc=parse(await readFile(file,'utf8'));
  doc.scenarios.shop.steps.splice(-1,0,{go:doc.scenarios.shop.steps[0].go+'/SENSITIVE'});
  await writeFile(file,stringify(doc));
  const result=await compileJourney(file,{...options,...exact,secrets:{VALUE:'SENSITIVE'},suggestPages:true});
  assert.deepEqual(result.suggestions,[]);
});

live('activate and roll back a compiler answer offline, then replay each choice in Chrome',async t=>{
  const {compareJourneyCompilation,activateJourneyCompilation,previewJourneyBundle,packJourney}=await import('@maxoperf/miniperf');
  const {file,lock,root,options,traffic}=await fixture(t,{id:'book',ai:'Click Duplicate'});
  const first=join(root,'a.json'),backup=join(root,'b.json');
  const answers=[];
  const answer=optionId=>compileJourney(file,{...options,provider:reader,onQuestion:async q=>{
    answers.push(optionId);
    return {questionId:q.id,optionId};
  }});
  await answer('first');
  await packJourney(file,first,previewJourneyBundle(file).revision);
  await rm(lock);
  await answer('second');
  const second=previewJourneyBundle(file);
  const hits=()=>traffic.filter(([p])=>p==='/cart').length;
  async function activate(path,save,optionId){
    const previous=traffic.length;
    const review=await compareJourneyCompilation(file,path,{showSource:true});
    assert.equal(review.changes[0].after.answer.optionId,optionId);
    await activateJourneyCompilation(file,path,{revision:review.revision,backup:save});
    assert.equal(traffic.length,previous);
    await runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,optionId)});
  }
  assert.equal(hits(),1);
  await activate(first,backup,'first');
  assert.equal(hits(),1);
  await activate(backup,join(root,'c.json'),'second');
  assert.equal(hits(),2);
  assert.deepEqual(previewJourneyBundle(file),second);
  assert.deepEqual(answers,['first','second']);
});

// feature: cliFlags/suggest-pages
live('live review matches declared page maps by URL, literal title and selector before label',async t=>{
  const {root,file,options,lock,cli}=await fixture(t,{ai:'Click Reserve'});
  const doc=parse(await readFile(file,'utf8'));
  const shop=doc.scenarios.shop;
  const origin=shop.steps[0].go;
  shop.steps[0].go=origin+'/items/432?private=1';
  const map={match:{url:origin+'/items/*',title:'Book \\* cl*'},elements:{
    old:{role:'button',name:'Reserve',elementId:'old'},buy:{role:'button',name:'Reserve'}
  }};
  doc.pages={books:'books.yaml',other:'other.yaml',deep:'deep.yaml'};
  await writeFile(join(root,'books.yaml'),stringify(map));
  await writeFile(join(root,'other.yaml'),stringify({...map,match:{...map.match,title:'Book Club'}}));
  await writeFile(join(root,'deep.yaml'),stringify({...map,match:{...map.match,url:origin+'/*'}}));
  const source=stringify(doc);
  await writeFile(file,source);
  await compileJourney(file,{...options,...exact});
  const baseline=await readFile(lock,'utf8');
  const {suggestions}=JSON.parse((await cli('--ask','--suggest-pages','--json')).stdout);
  const [hit]=suggestions[0].matches;
  assert.deepEqual(suggestions[0].matches,[{target:'books.buy',by:'selector',stamp:hit.stamp}]);
  assert.match(hit.stamp,/^[a-f0-9]{64}$/);
  assert.equal(await readFile(file,'utf8'),source);
  assert.equal(await readFile(lock,'utf8'),baseline);
  assert.ok(!JSON.stringify(suggestions).includes('/items/432'));
  delete map.elements.buy;
  await writeFile(join(root,'books.yaml'),stringify(map));
  const result=await compileJourney(file,{...options,...exact,suggestPages:true});
  assert.deepEqual(result.suggestions[0].matches,[{target:'books.old',by:'label'}]);
  assert.equal(await readFile(lock,'utf8'),baseline);
});

live('text-only compilation can return repeated checks without observing or clicking the live page',async t=>{
  const {file,root,lock,options,traffic}=await fixture(t,{id:'confirmed',ai:{
    action:'assert',instruction:'Check #first and #second for Duplicate using .old as first choice'
  }});
  const actions=['first','second'].map(value=>({assertText:{locators:[{by:'css',value:'.old'},{by:'id',value}],expected:'Duplicate'}}));
  let calls=0;
  const provider={compile:async(_,tools,page)=>{
    calls++;
    assert.equal(page,undefined);
    return actions;
  }};
  await assert.rejects(compileJourney(file,{...options,compileProvider:provider}),/allow-generated/);
  assert.equal(calls,0);
  await compileJourney(file,{...options,allowGenerated:true,compileProvider:provider});
  assert.equal(calls,1);
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,actions);
  const samples=[];
  const result=await runJourney(file,{signal:options.signal,frozen:true,allowGenerated:true,trustTools:true,
    sample:row=>samples.push(row),directory:join(root,'frozen')});
  assert.equal(result.completed,1);
  assert.deepEqual(samples.filter(row=>row.label==='confirmed'&&row.sampleKind==='step').map(row=>row.stepLabel),['confirmed.1','confirmed.2']);
  assert.ok(!traffic.some(([p])=>p==='/cart'));
});

// integration feature: cliFlags/live
live('ordered text checks keep page evidence private and two live clicks fail before traffic',async t=>{
  const {file,options,traffic}=await fixture(t,{id:'confirmed',ai:{
    action:['assertText','assert-text'],instruction:'Check the two Duplicate labels in #first and #second'
  }});
  let calls=0;
  const provider={compile:async(_,tools,page)=>{
    calls++;
    assert.equal(page,undefined);
    return ['first','second'].map(id=>({assertText:{css:'#'+id,expected:'Duplicate'}}));
  }};
  const settings={...options,allowGenerated:true,compileProvider:provider};
  const source=await readFile(file,'utf8');
  await writeFile(file,source.replace('assertText','click').replace('assert-text','click'));
  await assert.rejects(compileJourney(file,{...settings,sharePage:false}),/needs to see the page\. Run again without --no-share-page/);
  assert.equal(traffic.length,0);
  assert.equal(calls,0);
  await writeFile(file,source);
  await compileJourney(file,settings);
  assert.equal(calls,1);
});

live('one observed click can precede repeated checks without sharing the destination',async t=>{
  const {file,lock,root,options,traffic}=await fixture(t,{id:'confirmed',ai:{
    action:['click','assertText','assert-text'],instruction:'Click Reserve then verify Cart in css h1 or #missing twice'
  }});
  const click={click:{role:'button',name:'Reserve'}};
  const checks=[{assertText:{css:'h1',expected:'Cart'}},
    {assertText:{locators:[{by:'id',value:'missing'},{by:'css',value:'h1'}],expected:'Cart'}}];
  const calls=[];
  let actions=[click,checks[0],click];
  const settings={...options,allowGenerated:true,compileProvider:{async compile(prompt,tools,page){
    calls.push(page);
    return actions;
  }}};
  await assert.rejects(compileJourney(file,{...settings,sharePage:false}),/needs to see the page\. Run again without --no-share-page/);
  assert.equal(calls.length,0);
  settings.sharePage=true;
  await assert.rejects(compileJourney(file,settings),/expected action sequence/);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  actions=[click,...checks];
  await compileJourney(file,settings);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],{url:calls[1].url,targets:[click.click,{role:'link',name:'Help'}],forms:[],headings:[]});
  assert.match(calls[1].url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,actions);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,1);
  await runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,'out')});
  assert.equal(traffic.filter(([p])=>p==='/cart').length,2);
});

// feature: cliFlags/share-page
live('CLI compiles a fresh click and two checks with one local provider request',async t=>{
  const {cli,traffic,lock}=await fixture(t,{id:'confirmed',ai:{
    mode:'compile-on-run',action:['click','assertText','assertText'],
    instruction:'Click Reserve then check Cart in css h1 and css body'
  }});
  const requests=[];
  const checks=['h1','body'].map(css=>({assertText:{css,expected:'Cart'}}));
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    requests.push(JSON.parse(body));
    const content=JSON.stringify({steps:[{click:{role:'button',name:'Reserve'}},...checks,{done:true,left:[]}]});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  await cli('--provider','local','--model','test','--endpoint','http://127.0.0.1:'+server.address().port+'/v1',
    '--share-page','--allow-generated','--json');
  assert.equal(requests.length,1);
  // The view holds the page's text. Field values never leave.
  assert.doesNotMatch(JSON.stringify(requests),/private-field/);
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,
    [{click:{role:'button',name:'Reserve'}},...checks]);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,1);
});

// A multi-page checkout. Every dispatched effect reaches the server, so tests can count it.
async function shop(t,pages={}){
  const root=await mkdtemp(join(process.cwd(),'.live-shop-'));
  const traffic=[];
  let changed=false,clicks=0,acked,queued=false;
  const server=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    // /wait and /ack let a test page rewrite its hash exactly when the test calls flip(), then confirm it did.
    if(path==='/wait'){res.end(String(queued));queued=false;return;}
    if(path==='/ack'){res.end();acked?.();return;}
    if(path!=='/changed')traffic.push(req.method+' '+path);
    if(path==='/changed')return res.end(String(changed));
    if(path==='/bought')clicks++;
    res.setHeader('content-type','text/html');
    const page=pages[path]??{
      '/':'<h1>Shop</h1><button onclick="location.href=\'/cart\'">Open cart</button>',
      '/cart':'<h1>Cart</h1><span data-testid="cart-subtotal">$73.42</span><button onclick="location.href=\'/checkout\'">Checkout</button>',
      '/checkout':'<p><label for="full-name">Full name</label><input id="full-name"></p><p style="margin-top:48px"><button onclick="fetch(\'/order\',{method:\'POST\'})">Place order</button></p>',
    }[path]??'<h1>Done</h1>';
    res.end(typeof page==='function'?page():page);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const file=join(root,'miniperf.yaml'),lock=join(root,'miniperf.lock.yaml');
  const browser={executablePath:chrome,timeout:'10s'};
  const save=(steps,extra={})=>writeFile(file,stringify({scenarios:{shop:{browser,steps:[{go:url},...steps]}},...extra}));
  const options={signal:AbortSignal.timeout(50000),trustTools:true,allowGenerated:true,sharePage:true};
  return {root,file,lock,url,traffic,browser,save,options,change:()=>{changed=true;},clicks:()=>clicks,
    flip:()=>new Promise(done=>{acked=done;queued=true;})};
}
const role=name=>({click:{role:'button',name}});
const rounds=(...replies)=>{
  const calls=[];
  return {calls,async compile(prompt,tools,page){calls.push(page);return replies[calls.length-1]??assert.fail('unexpected call');}};
};
const noLock=lock=>assert.rejects(readFile(lock),{code:'ENOENT'});

live('a multi-page checkout compiles from evidence in rounds and replays frozen',async t=>{
  const {file,lock,root,save,options,traffic}=await shop(t);
  await save([{ai:{instruction:'Open the cart, check out and place the order',data:'synthetic',
    directives:['Verify $73.42 in [data-testid="cart-subtotal"]']}}]);
  const subtotal={assertText:{css:'[data-testid="cart-subtotal"]',expected:'$73.42'}};
  const type={type:{css:'#full-name',value:'Demo Reader'}};
  const provider=rounds([role('Open cart'),{continue:true}],[subtotal,role('Checkout'),{continue:true}],
    [type,role('Place order'),{done:true}]);
  await compileJourney(file,{...options,provider});
  const orders=()=>traffic.filter(row=>row==='POST /order').length;
  assert.equal(orders(),1);
  assert.deepEqual(provider.calls[2].forms,[{css:'#full-name',type:'text',label:'Full name'}]);
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,
    [role('Open cart'),subtotal,role('Checkout'),type,role('Place order')]);
  await runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,'out')});
  assert.equal(orders(),2);
});

live('nothing launches for resolved lines, or without consent',async t=>{
  const {file,save,options,traffic}=await shop(t);
  await save([{ai:'Click #buy'},{ai:{instruction:'Do it',compiled:{click:{css:'#buy'}}}},
    {ai:{instruction:'Does the cart look right?',mode:'runtime',action:'assert'}},{id:'open',ai:'Choose the cart'}]);
  const provider={async compile(){return [{click:{css:'#buy'}}];}};
  const never={async compile(){assert.fail('cached');}};
  await compileJourney(file,{...options,sharePage:false,allowGenerated:false,provider});
  await compileJourney(file,{...options,provider:never});
  await compileJourney(file,{...options,live:false,provider:never});
  await compileJourney(file,{...options,preview:true,sharePage:false,provider:never});
  await compileJourney(file,{...options,frozen:true,sharePage:false});
  // An explicit sharePage is accepted everywhere and sends nothing here.
  for(const offline of [{preview:true},{frozen:true}])
    await compileJourney(file,{...options,...offline});
  await compileJourney(file,{...options,allowGenerated:false,provider:never});
  assert.deepEqual(traffic,[]);
});

live('page evidence never carries secrets, values or heading text and is bounded',async t=>{
  const body='<h1 id="SENSITIVE-head">heading words</h1><h2 id="intro">more heading words</h2>'+
    '<input id="a" value="typed-value"><label for="a">SENSITIVE label</label>'+
    '<input id="b" aria-label="mail bob@example.com"><input id="c" placeholder="SENSITIVE"><input id="SENSITIVE-id">'+
    '<input id="d" type="password" placeholder="pw-field"><input id="e" type="hidden" value="hidden-value">'+
    '<input id="ok" placeholder="Name"><textarea id="note">area-value</textarea>'+
    '<button>SENSITIVE target</button><button>Go on</button>';
  const path='/p/abcdef1234567890xyz';
  const {file,save,options,url}=await shop(t,{[path]:body,'/big':Array.from({length:900},
    (_,i)=>'<h2 id="section-'+'x'.repeat(50)+'-'+i+'">t</h2>').join('')+'<button>Go on</button>'});
  await save([{go:url+path+'?q=query-secret#fragment-secret'},{ai:'Buy it'}]);
  const provider=rounds([role('Go on'),{done:true}]);
  await compileJourney(file,{...options,secrets:{VALUE:'SENSITIVE'},provider});
  const [page]=provider.calls;
  assert.equal(page.url,url+'/p/:redacted');
  assert.deepEqual(page.forms,[{css:'#ok',type:'text',label:'Name'},{css:'#note',type:'textarea',label:''}]);
  assert.deepEqual(page.headings,[{css:'#intro'}]);
  assert.deepEqual(page.targets,[{role:'button',name:'Go on'}]);
  assert.doesNotMatch(JSON.stringify(page),/SENSITIVE|secret|heading words|value|bob@|pw-field|abcdef/);
  await save([{go:url+'/big'},{ai:'Buy it now'}]);
  await assert.rejects(compileJourney(file,{...options,provider:{compile:async()=>assert.fail()}}),/65536/);
});

live('an action that leaves the named origins stops the whole compile',async t=>{
  const other=await shop(t);
  const {file,lock,save,options,url}=await shop(t,{'/':'<button onclick="location.href=\''+other.url+'/away\'">Leave</button>'});
  await save([{ai:'Click the leave control'},{ai:'Buy more'}]);
  const provider=rounds([role('Leave')]);
  await assert.rejects(compileJourney(file,{...options,provider}),/left the origins/);
  assert.equal(provider.calls.length,1);
  await noLock(lock);
  await save([{ai:'Click Leave'}]);
  const leave={compile:async()=>[role('Leave')]};
  await assert.rejects(compileJourney(file,{...options,live:true,provider:leave}),/left the origins/);
  await noLock(lock);
  await save([{go:other.url},{go:url},{ai:'Click Leave'}]);
  await compileJourney(file,{...options,live:true,provider:leave});
});

live('a page that changes while the provider answers gets no action',async t=>{
  for(const change of ['history.pushState({},"","/moved")','document.body.append(Object.assign(document.createElement("button"),{textContent:"New"}))']){
    const page='<input id="q" oninput="fetch(\'/typed\')" onkeydown="fetch(\'/pressed\')"><button onclick="fetch(\'/clicked\')">Go</button>'+
      '<script>(async function poll(){if(await (await fetch("/changed")).text()==="true"){'+change+';fetch("/applied")}else setTimeout(poll,50)})()</script>';
    for(const action of [{type:{css:'#q',value:'Demo'}},{press:{css:'#q',key:'Enter'}},role('Go')]){
      const site=await shop(t,{'/':page});
      await site.save([{ai:{instruction:'Buy it',data:'synthetic'}}]);
      const provider={async compile(){
        site.change();
        while(!site.traffic.includes('GET /applied'))await new Promise(done=>setTimeout(done,20));
        return [action,{done:true}];
      }};
      await assert.rejects(compileJourney(site.file,{...site.options,provider}),/changed live target/);
      assert.deepEqual(site.traffic.filter(row=>/typed|pressed|clicked/.test(row)),[]);
      await noLock(site.lock);
    }
  }
});

live('an unsupported project falls back offline with one warning, and only when a line needs the browser',async t=>{
  const {file,lock,root,save,options,traffic}=await shop(t);
  await writeFile(join(root,'hooks.mjs'),'export default {};');
  await save([{ai:'Buy the book'}],{hooks:'./hooks.mjs'});
  const warnings=[];
  const settings={...options,onWarning:m=>warnings.push(m),provider:{compile:async()=>[{click:{css:'#buy'}}]}};
  await assert.rejects(compileJourney(file,{...settings,live:true}),/does not support hooks/);
  await assert.rejects(compileJourney(file,{...settings,tunnels:{app:'https://app.example'}}),/Tunnel bindings require/);
  await compileJourney(file,settings);
  assert.deepEqual(warnings.map(m=>/^Compiling offline: .*hooks/.test(m)),[true]);
  await compileJourney(file,settings);
  assert.equal(warnings.length,1);
  assert.deepEqual(traffic,[]);
  assert.ok(await readFile(lock,'utf8'));
});

live('scenarios compile in turn and every pre-check runs before the first request',async t=>{
  const {file,lock,root,browser,url,options,traffic}=await shop(t);
  await writeFile(join(root,'x'),'x');
  await writeFile(join(root,'shop.mjs'),'export function find(){}');
  const write=second=>writeFile(file,stringify({tools:{shop:'./shop.mjs'},scenarios:{
    a:{browser,steps:[{go:url},{ai:'Click Open cart'}]},b:{browser,steps:[{go:url},...second]}}}));
  const provider={compile:async()=>[role('Open cart')]};
  await write([{upload:{css:'#x',file:'x'}},{ai:'Choose the cart'}]);
  await assert.rejects(compileJourney(file,{...options,trustTools:false,live:true,provider}),/--trust-tools/);
  await write([{call:'shop.find'},{ai:'Choose the cart'}]);
  await assert.rejects(compileJourney(file,{...options,trustTools:false,provider}),/trust-tools/);
  await write([{ai:'Choose the cart'}]);
  await assert.rejects(compileJourney(file,{...options,live:true,sharePage:false,provider,onQuestion:unasked}),/"Choose the cart" needs to see the page\. Run again without --no-share-page/);
  assert.deepEqual(traffic,[]);
  await noLock(lock);
  for(const live of [true,undefined]){
    await rm(lock,{force:true});
    traffic.length=0;
    await compileJourney(file,{...options,live,provider});
    assert.equal(traffic.filter(row=>row==='GET /cart').length,2);
  }
  const reviewed=await readFile(lock,'utf8');
  await write([{ai:'Choose the cart'},{assertText:{css:'h1',expected:'Not a cart'}}]);
  await assert.rejects(compileJourney(file,{...options,live:true,provider}),/assert|expected|timed out/i);
  assert.equal(await readFile(lock,'utf8'),reviewed);
});

live('a line in a loop runs once per visit, including the visit that compiled it',async t=>{
  const {file,save,options,clicks}=await shop(t,{'/':'<button onclick="fetch(\'/bought\')">Buy</button>'});
  await save([{repeat:3,steps:[{ai:'Buy the book'}]}]);
  await compileJourney(file,{...options,provider:rounds([role('Buy'),{done:true}])});
  assert.equal(clicks(),3);
});

live('a visual assertion needs no runtime flag, and a failed later round keeps the lock',async t=>{
  const {file,lock,save,options,traffic}=await shop(t);
  const warnings=[];
  await save([{ai:'Does the shop look right?'}]);
  await compileJourney(file,{...options,live:true,onWarning:m=>warnings.push(m),provider:rounds([{runtime:'assert'},{done:true}])});
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,[{runtime:'assert'}]);
  assert.match(warnings.join(),/not checked/);
  const reviewed=await readFile(lock,'utf8');
  await save([{ai:'Open the cart and buy'}]);
  await assert.rejects(compileJourney(file,{...options,provider:rounds([role('Open cart'),{continue:true}],[role('Missing'),{done:true}])}),/observed target/);
  assert.equal(traffic.filter(row=>row==='GET /cart').length,1);
  assert.equal(await readFile(lock,'utf8'),reviewed);
});

const shelf=(name,css='')=>live(name,async t=>{
  const traffic=[];
  const server=createServer((req,res)=>{
    traffic.push(req.url);
    res.setHeader('content-type','text/html');
    // 20 rows of 100px put "Eco Handbook" far below the 800px viewport.
    res.end(req.url==='/book'?'<h1>Book</h1>':css+'<h1>Shelf</h1>'+Array.from({length:20},(_,i)=>
      `<div style="height:100px"><a href="${i===19?'/book':'/other'}">${i===19?'Eco Handbook':'Item '+i}</a></div>`).join(''));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const root=await mkdtemp(join(process.cwd(),'.live-'));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const file=join(root,'miniperf.yaml');
  await writeFile(file,stringify({scenarios:{shop:{browser:{executablePath:chrome,timeout:'4s',viewport:{width:1280,height:800}},
    steps:[{go:'http://127.0.0.1:'+server.address().port+'/'},{ai:'Open Eco Handbook'}]}}}));
  const calls=[];
  const provider={async compile(prompt,tools,page){
    calls.push(page);
    return page.done?.length?[{done:true}]:[{click:{role:'link',name:'Eco Handbook'}},{done:true}];
  }};
  await compileJourney(file,{signal:AbortSignal.timeout(45000),live:true,trustTools:true,provider,sharePage:true,allowGenerated:true});
  assert.ok(calls[0].targets.some(item=>item.name==='Eco Handbook'));
  assert.equal(traffic.filter(url=>url==='/book').length,1);
});
shelf('page evidence includes a target below the first viewport and the provider can click it');
shelf('smooth scrolling does not hide targets below the first viewport','<style>html{scroll-behavior:smooth}</style>');

live('a relative go under baseURL names its origin for generated clicks',async t=>{
  const {file,lock,options,url}=await shop(t);
  await writeFile(file,stringify({scenarios:{shop:{browser:{executablePath:chrome,timeout:'10s',baseURL:url},steps:[{go:'/'},{ai:'Open the cart'}]}}}));
  await compileJourney(file,{...options,provider:rounds([role('Open cart'),{done:true}])});
  assert.equal(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions[0].click.name,'Open cart');
});

live('a popup that commits to another origin aborts the compile, a same-origin one is fine',async t=>{
  const other=await shop(t);
  const {file,lock,save,options,url}=await shop(t,{'/':'<h1>Shop</h1><button onclick="window.open(\''+other.url+'/popup\')">Pop</button>'});
  await save([{ai:'Click the pop control'}]);
  await assert.rejects(compileJourney(file,{...options,provider:rounds([role('Pop')])}),/left the origins/);
  assert.equal(other.traffic.filter(row=>row==='GET /popup').length,1);
  await noLock(lock);
  const same=await shop(t,{'/':'<h1>Shop</h1><button onclick="window.open(\'/cart\')">Pop</button>'});
  await same.save([{ai:'Click the pop control'}]);
  await compileJourney(same.file,{...same.options,provider:rounds([role('Pop')])});
});

live('an opaque origin is never allowed, so an error page after a click aborts',async t=>{
  const {file,lock,options,url}=await shop(t,{'/':'<h1>Shop</h1><button onclick="location.href=\'http://127.0.0.1:1/\'">Dead</button>'});
  await writeFile(file,stringify({scenarios:{shop:{browser:{executablePath:chrome,timeout:'10s'},steps:[{go:'about:blank'},{go:url},{ai:'Click the dead control'}]}}}));
  await assert.rejects(compileJourney(file,{...options,provider:rounds([role('Dead')])}),/left the origins/);
  await noLock(lock);
});

live('secrets resolve only when a browser pass is built',async t=>{
  const {file,options,url}=await shop(t);
  let asked=0;
  const secretSource=async()=>{asked++;return {PW:'pw-value'};};
  const write=steps=>writeFile(file,stringify({scenarios:{shop:{browser:{executablePath:chrome,timeout:'10s'},steps:[{go:url},...steps]}}}));
  await write([{click:{css:'button'}},{type:{css:'input',value:'${secret.PW}'}}]);
  await compileJourney(file,{...options,secretSource});
  assert.equal(asked,0);
  await write([{ai:'Open the cart'}]);
  await compileJourney(file,{...options,secretSource,provider:rounds([role('Open cart'),{done:true}])});
  assert.equal(asked,1);
});

live('a popup that opens after the last step still aborts before the lock is written',async t=>{
  const other=await shop(t);
  const {file,lock,save,options}=await shop(t,{'/':'<h1>Shop</h1><button onclick="setTimeout(()=>window.open(\''+other.url+'/late\'),800)">Pop</button>'});
  await save([{ai:'Click the pop control'}]);
  await assert.rejects(compileJourney(file,{...options,provider:rounds([role('Pop')])}),/left the origins/);
  assert.equal(other.traffic.filter(row=>row==='GET /late').length,1);
  await noLock(lock);
});

live('a hash rewritten while the page is read does not abort',async t=>{
  const rows=Array.from({length:20},(_,i)=>'<div style="height:100px">'+(i===19?'<button>Open cart</button>':'row '+i)+'</div>').join('');
  const hash=await shop(t,{'/':'<h1>Shop</h1><script>addEventListener("scroll",()=>{if(!window.f){f=1;history.replaceState(null,"","#a")}},{capture:true})</script>'+rows});
  await hash.save([{ai:'Open the cart'}]);
  await compileJourney(hash.file,{...hash.options,provider:rounds([role('Open cart'),{done:true}])});
});

// The page rewrites its hash only when the test calls flip(), and flip() resolves once the page confirms it did.
// Calling flip() inside the provider or onQuestion callback puts exactly one hash rewrite between the live read
// and the dispatch re-check. No timers and no unbounded rewrites, so it is the same on a loaded runner.
const hashOnDemand='<script>history.replaceState(null,"","#start");let n=0,gone=false;addEventListener("pagehide",()=>{gone=true});'+
  '(async()=>{while(!gone){try{if(await(await fetch("/wait")).text()==="true"){history.replaceState(null,"","#h"+n++);await fetch("/ack")}}catch{return}'+
  'await new Promise(r=>setTimeout(r,50))}})()</script>';

live('a hash rewritten between the live read and the dispatch check still compiles an AI click',async t=>{
  const ai=await shop(t,{'/':'<h1>Shop</h1>'+hashOnDemand+'<button>Open cart</button>'});
  await ai.save([{ai:'Open the cart'}]);
  await compileJourney(ai.file,{...ai.options,provider:{compile:async()=>{await ai.flip();return [role('Open cart'),{done:true}];}}});
});

live('a hash rewritten between the question and the dispatch check still compiles an answered choice',async t=>{
  const two=await shop(t,{'/':'<h1>Shop</h1>'+hashOnDemand+'<button id="first">Pick</button><button id="second">Pick</button>'});
  await two.save([{ai:'Click Pick'}]);
  await compileJourney(two.file,{...two.options,provider:reader,onQuestion:async q=>{await two.flip();return {questionId:q.id,optionId:'second'};}});
});

const tall=script=>'<h1>Shop</h1><script>addEventListener("scroll",()=>{if(!window.f){f=1;'+script+'}},{capture:true})</script>'+
  Array.from({length:20},(_,i)=>'<div style="height:100px">'+(i===19?'<button>Open cart</button>':'row '+i)+'</div>').join('');

live('a query change or a move to another allowed origin while the page is read aborts',async t=>{
  const query=await shop(t,{'/':tall('history.replaceState(null,"","?q=1")')});
  await query.save([{ai:'Open the cart'}]);
  await assert.rejects(compileJourney(query.file,{...query.options,provider:rounds([role('Open cart'),{done:true}])}),/Invalid or changed live target/);
  const other=await shop(t);
  const move=await shop(t,{'/':tall('location.href="'+other.url+'/"')});
  await move.save([{go:other.url},{go:move.url},{ai:'Open the cart'}]);
  await assert.rejects(compileJourney(move.file,{...move.options,provider:rounds([role('Open cart'),{done:true}])}),/Invalid or changed live target/);
});

live('more than 10 extra tabs abort the compile',async t=>{
  const many=await shop(t,{'/':'<h1>Shop</h1><button onclick="for(let i=0;i<12;i++)window.open(\'/cart\')">Pop</button>'});
  await many.save([{ai:'Click the pop control'}]);
  await assert.rejects(compileJourney(many.file,{...many.options,provider:rounds([role('Pop')])}),/left the origins/);
});

live('secrets are not requested when the scenario degrades to offline',async t=>{
  const {file,options,url}=await shop(t);
  let asked=0;
  const warnings=[];
  await writeFile(file,stringify({scenarios:{shop:{browser:{executablePath:chrome},steps:[{go:url},{screenshot:'shot.png'},{ai:'Buy the book with #buy'}]}}}));
  await compileJourney(file,{...options,secretSource:async()=>{asked++;return {};},onWarning:m=>warnings.push(m),
    provider:{compile:async()=>[{click:{css:'#buy'}}]}});
  assert.equal(asked,0);
  assert.match(warnings.join(),/Compiling offline/);
});
