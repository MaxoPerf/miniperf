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
  const unsupported=await fixture(t,{repeat:2,steps:[{scriptEval:'throw Error()'}]});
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

// feature: projectKeys/name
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

// feature: stepActions/click
live('a read-only instruction cannot be converted into a provider click',async t=>{
  const {file,options,traffic}=await fixture(t,{ai:'Verify the reservation succeeded'});
  let calls=0;
  const provider={async compile(){calls++;return [{click:{role:'button',name:'Reserve'}}];}};
  await assert.rejects(compileJourney(file,{...options,sharePage:true,allowGenerated:true,provider}),/click instruction/);
  assert.equal(calls,0);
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
  await compileJourney(file,{...options,onQuestion});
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
  await assert.rejects(compileJourney(file,{...options,onQuestion:async()=>({questionId:'old',optionId:'second'})}),/stale/);
  await assert.rejects(compileJourney(file,{...options,onQuestion:async q=>{
    await replace();
    return {questionId:q.id,optionId:'second'};
  }}),/changed live target/);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

// feature: cliFlags/json
live('CLI answers through JSON stdin without restarting the live session',async t=>{
  const {root,traffic}=await fixture(t,{ai:'Click Duplicate'},{assertText:{css:'h1',expected:'Cart'}});
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'compile','--live','--ask','--json','--trust-tools'],{cwd:root,timeout:25000});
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
  const {root,lock,traffic}=await fixture(t,{ai:'Click Duplicate'});
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'compile','--live','--ask','--json','--trust-tools'],{cwd:root,timeout:25000});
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
  await assert.rejects(cli('--suggest-pages'),/--json/);
  assert.equal(traffic.length,0);
  const preview=JSON.parse((await cli('--suggest-pages','--json')).stdout);
  assert.deepEqual(validate('journey-compile','1.0.0',preview),[]);
  const page={match:{url:origin+'/items/*',title:'Book \\* club'},elements:{reserve:{role:'button',name:'Reserve'}}};
  assert.deepEqual(preview.suggestions,[{scenario:'shop',path:'steps[1]',page}]);
  assert.equal(await readFile(file,'utf8'),original);
  const before=await readFile(lock,'utf8');
  assert.ok(!before.includes(origin)&&!before.includes('PRIVATE'));
  const normal=await compileJourney(file,options);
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
  await assert.rejects(compileJourney(file,{...options,live:false,suggestPages:true}),/require live/);
  const doc=parse(await readFile(file,'utf8'));
  doc.scenarios.shop.steps.splice(-1,0,{go:doc.scenarios.shop.steps[0].go+'/SENSITIVE'});
  await writeFile(file,stringify(doc));
  const result=await compileJourney(file,{...options,secrets:{VALUE:'SENSITIVE'},suggestPages:true});
  assert.deepEqual(result.suggestions,[]);
});

live('activate and roll back a compiler answer offline, then replay each choice in Chrome',async t=>{
  const {compareJourneyCompilation,activateJourneyCompilation,previewJourneyBundle,packJourney}=await import('@maxoperf/miniperf');
  const {file,lock,root,options,traffic}=await fixture(t,{id:'book',ai:'Click Duplicate'});
  const first=join(root,'a.json'),backup=join(root,'b.json');
  const answers=[];
  const answer=optionId=>compileJourney(file,{...options,onQuestion:async q=>{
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
  await compileJourney(file,options);
  const baseline=await readFile(lock,'utf8');
  const {suggestions}=JSON.parse((await cli('--suggest-pages','--json')).stdout);
  const [hit]=suggestions[0].matches;
  assert.deepEqual(suggestions[0].matches,[{target:'books.buy',by:'selector',stamp:hit.stamp}]);
  assert.match(hit.stamp,/^[a-f0-9]{64}$/);
  assert.equal(await readFile(file,'utf8'),source);
  assert.equal(await readFile(lock,'utf8'),baseline);
  assert.ok(!JSON.stringify(suggestions).includes('/items/432'));
  delete map.elements.buy;
  await writeFile(join(root,'books.yaml'),stringify(map));
  const result=await compileJourney(file,{...options,suggestPages:true});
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

// feature: cliFlags/live
live('ordered text checks keep page evidence private and two live clicks fail before traffic',async t=>{
  const {file,options,traffic}=await fixture(t,{id:'confirmed',ai:{
    action:['assertText','assert-text'],instruction:'Check the two Duplicate labels'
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
  await assert.rejects(compileJourney(file,settings),/without --live/);
  assert.equal(traffic.length,0);
  assert.equal(calls,0);
  await writeFile(file,source);
  await compileJourney(file,settings);
  assert.equal(calls,1);
});

live('one observed click can precede repeated checks without sharing the destination',async t=>{
  const {file,lock,root,options,traffic}=await fixture(t,{id:'confirmed',ai:{
    action:['click','assertText','assert-text'],instruction:'Click Reserve then verify Cart in h1 twice'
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
  await assert.rejects(compileJourney(file,settings),/share-page/);
  assert.equal(calls.length,0);
  settings.sharePage=true;
  await assert.rejects(compileJourney(file,settings),/expected action sequence/);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,0);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  actions=[click,...checks];
  await compileJourney(file,settings);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],{targets:[click.click,{role:'link',name:'Help'}],textChecks:2});
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,actions);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,1);
  await runJourney(file,{frozen:true,signal:options.signal,trustTools:true,directory:join(root,'out')});
  assert.equal(traffic.filter(([p])=>p==='/cart').length,2);
});

// feature: cliFlags/share-page
live('CLI compiles a fresh click and two checks with one local provider request',async t=>{
  const {cli,traffic,lock}=await fixture(t,{id:'confirmed',ai:{
    mode:'compile-on-run',action:['click','assertText','assertText'],
    instruction:'Click Reserve then check Cart in h1 and body'
  }});
  const requests=[];
  const checks=['h1','body'].map(css=>({assertText:{css,expected:'Cart'}}));
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    requests.push(JSON.parse(body));
    const content=JSON.stringify({target:{id:'t1',checks}});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  await cli('--provider','local','--model','test','--endpoint','http://127.0.0.1:'+server.address().port+'/v1',
    '--share-page','--allow-generated','--json');
  assert.equal(requests.length,1);
  assert.doesNotMatch(JSON.stringify(requests),/private-body|private-field|Duplicate/);
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,
    [{click:{role:'button',name:'Reserve'}},...checks]);
  assert.equal(traffic.filter(([p])=>p==='/cart').length,1);
});
