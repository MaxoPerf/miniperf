// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,createJourneyProvider,runJourney} from '@maxoperf/miniperf';
import {chromium} from 'playwright-core';
import {pageContent} from '../dist/journey/runtime.js';
import {lockPath} from '../dist/journey/compile.js';
import {planJourneyOwners,planJourneyPreparation} from '../dist/journey/api.js';
import {ruleHolds,ruleNamed} from '../dist/journey/predicate.js';

const rule=(domain,test)=>({version:1,domain,cases:[{test,value:true}]});
const ask=(question,on={})=>({domain:'http',question,guidance:[],mode:'auto',signal:AbortSignal.timeout(5000),...on});
const question=(text,extra={})=>({id:'choice',if:{ai:text,mode:'auto'},then:[],...extra});

async function project(t,executor,answer,steps){
  const dir=await mkdtemp(join(tmpdir(),'question-choice-')),seen=[];
  const server=createServer((request,response)=>{seen.push(request.method+' '+request.url);const {type='application/json',status=200,body}=answer(request);
    response.writeHead(status,{'content-type':type});response.end(body);});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port,file=join(dir,'shop.yaml');
  await writeFile(file,stringify({execution:[{scenario:'shop',executor}],scenarios:{shop:{steps:steps(origin)}}}));
  const asked=[],lines=[],warnings=[];
  const compile=(reply,extra={})=>compileJourney(file,{signal:t.signal,onWarning:text=>warnings.push(text),onCompiledLines:rows=>lines.splice(0,Infinity,...rows),
    compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},compilePredicate:async request=>{asked.push(request);return reply(request);}},...extra});
  return {file,seen,asked,lines,warnings,compile,controls:async()=>parse(await readFile(lockPath(file),'utf8')).scenarios.shop.controls};
}

test('a rule without a page repeats what the user wrote',()=>{
  const status=rule('http',{kind:'json',path:'$.order.status',equals:'confirmed'});
  assert.equal(ruleNamed(status,ask('Is the order status confirmed?')),true);
  assert.equal(ruleNamed(status,ask('Did it go through?')),false);
  assert.equal(ruleNamed(rule('http',{kind:'status',equals:202}),ask('Is the answer 202?')),true);
  assert.equal(ruleNamed(rule('http',{kind:'status',equals:202}),ask('Is the answer 2021?')),false);
  assert.equal(ruleNamed(rule('browser',{kind:'element',role:'button',name:'Pay now'}),ask('Is there a Pay now button?')),true);
  assert.equal(ruleNamed(rule('browser',{kind:'text',contains:'Thank you'}),ask('Did the order succeed?')),false);
});

test('a rule is kept only when it answers what is there now',()=>{
  const body=JSON.stringify({status:'pending'}),request=ask('Is it confirmed?',{sample:{status:200,body}});
  assert.equal(ruleHolds(rule('http',{kind:'json',path:'$.status',equals:'confirmed'}),request,false),true);
  assert.equal(ruleHolds(rule('http',{kind:'json',path:'$.status',equals:'pending'}),request,false),false);
  assert.equal(ruleHolds(rule('http',{kind:'json',path:'$.state',equals:'confirmed'}),request,false),false);
  const page={domain:'browser',sample:{body:'The parcel left our warehouse this morning and will arrive soon',elements:[]}};
  const sentence=rule('browser',{kind:'text',contains:page.sample.body});
  assert.equal(ruleHolds(sentence,ask('Has it been sent?',page),true),false);
  assert.equal(ruleHolds(sentence,ask('Does it say "'+page.sample.body+'"?',page),true),true);
});

test('an HTTP question is compiled with the masked answer of the request before it',async t=>{
  const f=await project(t,'http',()=>({body:'{"status":"confirmed","access_token":"tok-secret-1"}'}),origin=>[{request:{url:origin+'/orders/7'}},question('Is the order confirmed?')]);
  await f.compile(()=>({kind:'compiled',predicate:rule('http',{kind:'json',path:'$.status',equals:'confirmed'}),now:true}),{allowGenerated:true});
  assert.deepEqual(f.seen,['GET /orders/7']);
  assert.equal(f.asked[0].sample.status,200);
  assert.match(f.asked[0].sample.body,/"status":"confirmed"/);
  assert.doesNotMatch(JSON.stringify(f.asked[0]),/tok-secret/);
  assert.equal((await f.controls())[0].mode,'compiled');
});

for(const [name,extra] of [['without the consent',{}],['with --no-share-page',{allowGenerated:true,sharePage:false}]])
  test('an HTTP question '+name+' sends no request',async t=>{
    const f=await project(t,'http',()=>({body:'{"status":"confirmed"}'}),origin=>[{request:{url:origin+'/orders/7'}},question('Did it go through?')]);
    await f.compile(()=>({kind:'compiled',predicate:rule('http',{kind:'json',path:'$.status',equals:'confirmed'})}),extra);
    assert.deepEqual(f.seen,[]);
    assert.equal(f.asked[0].sample,undefined);
    assert.equal((await f.controls())[0].mode,'runtime');
    assert.equal(f.lines[0].live,'unclear');
  });

test('a refused read is not taken for the response',async t=>{
  const f=await project(t,'http',()=>({status:401,body:'{"error":"login"}'}),origin=>[{request:{url:origin+'/orders/7'}},question('Is the login refused?')]);
  await f.compile(()=>({kind:'needs-runtime',type:'unclear'}),{allowGenerated:true});
  assert.equal(f.asked[0].sample,undefined);
});

const shop=()=>({type:'text/html',body:'<h1>Order 7</h1><p>Paid</p><input type="password" value="hunter2"><p data-runtime-ai-redact>card 4242</p><a href="/x">Receipt</a>'});
test('a browser question is compiled at its place with the masked page',async t=>{
  const f=await project(t,'browser',shop,origin=>[{go:origin+'/orders/7'},question('Can I open the receipt?')]);
  await f.compile(()=>({kind:'compiled',predicate:rule('browser',{kind:'element',role:'link',name:'Receipt'}),now:true}),{allowGenerated:true});
  assert.equal(f.asked.length,1);
  assert.match(f.asked[0].sample.body,/Order 7/);
  assert.doesNotMatch(JSON.stringify(f.asked[0].sample),/hunter2|4242/);
  assert.equal((await f.controls())[0].mode,'compiled');
  // The lock holds the rule, so nothing is asked again.
  await f.compile(()=>{throw Error('unexpected question');},{allowGenerated:true});
});

test('a rule that does not fit the page becomes a live answer',async t=>{
  const f=await project(t,'browser',shop,origin=>[{go:origin+'/orders/7'},question('Is there an invoice?')]);
  await f.compile(()=>({kind:'compiled',predicate:rule('browser',{kind:'element',role:'link',name:'Invoice'}),now:false}),{allowGenerated:true});
  assert.equal((await f.controls())[0].mode,'runtime');
  assert.equal(f.lines[0].live,'unclear');
});

test('without the page a browser question still compiles, and the user learns how to show it',async t=>{
  const f=await project(t,'browser',shop,origin=>[{go:origin+'/orders/7'},question('Is there a Receipt link?'),question('Is it paid?',{id:'paid'})]);
  await f.compile(request=>request.question.includes('Receipt')?{kind:'compiled',predicate:rule('browser',{kind:'element',role:'link',name:'Receipt'})}:
    {kind:'needs-runtime',type:'unclear'});
  assert.deepEqual(f.seen,[]);
  assert.deepEqual((await f.controls()).map(row=>row.mode),['compiled','runtime']);
  assert.match(f.warnings.join('\n'),/without seeing the page.*--allow-generated/);
});

test('questions of both branches are compiled, also the one that is not visited',async t=>{
  const f=await project(t,'browser',shop,origin=>[{go:origin+'/orders/7'},{id:'outer',if:{ai:'Can I open the receipt?',mode:'auto'},
    then:[question('Is there a Receipt link here?',{id:'yes'})],else:[question('Is there a Pay now button?',{id:'no'})]}]);
  const name=text=>/receipt/i.test(text)?['link','Receipt']:['button','Pay now'];
  await f.compile(request=>{const [role,label]=name(request.question);return {kind:'compiled',predicate:rule('browser',{kind:'element',role,name:label}),...(request.sample&&{now:label==='Receipt'})};},{allowGenerated:true});
  assert.deepEqual(f.asked.map(row=>[row.question,!!row.sample]),[['Can I open the receipt?',true],['Is there a Receipt link here?',true],['Is there a Pay now button?',false]]);
  assert.deepEqual((await f.controls()).map(row=>[row.id,row.mode]),[['outer','compiled'],['yes','compiled'],['no','compiled']]);
});

// One provider that writes rules and answers live, as an installed agent does.
const agent=(asked,decideControl)=>({compileProvider:undefined,provider:{replies:2,compile:async()=>{throw Error('unexpected step');},decide:async()=>{throw Error('unexpected check');},
  compilePredicate:async request=>{asked.push(request);return {kind:'needs-runtime',type:'judgement'};},
  decideControl:async(_,{observationId})=>{decideControl?.();return {schemaVersion:3,kind:'decision',observationId,value:true};}}});
test('a marked part inside a visible element leaves the names around it too',async t=>{
  const page=()=>({type:'text/html',body:'<main><h1>Order 7</h1><ul><li>Card <span data-runtime-ai-redact>4242-4242</span></li></ul><button>Pay <b contenteditable>private  draft</b></button>'+
    '<div data-runtime-ai-redact id="host"></div></main><script>host.attachShadow({mode:"open"}).innerHTML="<button>shadow-secret</button>"</script>'});
  const f=await project(t,'browser',page,origin=>[{go:origin+'/orders/7'},question('Can I pay?')]);
  await f.compile(undefined,{allowGenerated:true,...agent(f.asked)});
  const sent=JSON.stringify(f.asked[0].sample);
  assert.match(sent,/Order 7/);
  assert.match(sent,/Card \[redacted\]/);
  assert.doesNotMatch(sent,/4242|private|draft|shadow-secret/);
});

for(const [name,mode] of [['without a mode',{}],['with mode: auto',{mode:'auto'}]])
  test('a browser question '+name+' is answered live while compiling and the pass goes on',async t=>{
    const f=await project(t,'browser',shop,origin=>[{go:origin+'/orders/7'},{id:'choice',if:{ai:'Does the page look friendly?',...mode},then:[{go:origin+'/next'}]}]);
    let decided=0;
    await f.compile(undefined,{allowGenerated:true,...agent(f.asked,()=>decided++)});
    assert.equal(decided,1);
    assert.ok(f.seen.includes('GET /next'));
    assert.deepEqual((await f.controls()).map(row=>row.mode),['runtime']);
  });

test('sharing the page with the compiler is no consent for a question of an older lock',async t=>{
  const f=await project(t,'http',()=>({body:'{"status":"confirmed"}'}),origin=>[{request:{url:origin+'/orders/7'}},{id:'choice',if:{ai:'Did it go through?'},then:[]}]);
  await compileJourney(f.file,{signal:t.signal});
  let decided=0;
  await assert.rejects(compileJourney(f.file,{signal:t.signal,allowGenerated:true,live:true,provider:agent(f.asked,()=>decided++).provider}),/--evaluate-runtime/);
  assert.equal(decided,0);
});

const hiding=[
  ['another case on the screen','<button aria-label="Open Jane Doe account"><span data-runtime-ai-redact style="text-transform:uppercase">Jane Doe</span></button><img alt="Avatar of Jane Doe" width=9 height=9 src="data:,">',/Open \[redacted\] account.*Avatar of \[redacted\]/],
  ['invisible characters','<button><span data-runtime-ai-redact>jane&#8203;doe&shy;@shop.example</span></button>',/"\[redacted\]"/],
  ['field values','<input value="Jane Doe"><textarea>Jane, call Doe</textarea><button aria-label="Remove Jane Doe">x</button><a href="#" aria-label="Edit Jane, call Doe">e</a>',/Remove \[redacted\].*Edit \[redacted\]/],
  ['a slot in a marked part','<x-card><button>Jane Doe</button></x-card><h1>Order</h1><script>document.querySelector("x-card").attachShadow({mode:"open"}).innerHTML="<div data-runtime-ai-redact><slot></slot></div>"</script>',/Order/],
  ['a marked label','<span data-runtime-ai-redact aria-label="Jane Doe">JD</span><button aria-label="Profile Jane Doe">p</button>',/Profile \[redacted\]/],
  ['overlapping parts','<b data-runtime-ai-redact>Order Jane</b><b data-runtime-ai-redact>Jane Doe</b><button aria-label="Call Order Jane Doe">c</button>',/Call \[redacted\]"/],
  ['a Greek capital sigma at the end','<b data-runtime-ai-redact>JANE DOEΣ</b><button aria-label="Call Jane Doeς">c</button>',/Call \[redacted\]/],
  ['a chosen option','<select><option>Choose</option><option selected>Jane Doe</option></select><button aria-label="Delete Jane Doe">d</button>',/Delete \[redacted\]/],
  ['one line of a marked block','<div data-runtime-ai-redact><p>Jane Doe</p><p>12 Elm Street</p></div><button aria-label="Call Jane Doe">c</button>',/Call \[redacted\]/],
  ['a short part next to a word','<b data-runtime-ai-redact>Doe</b><button>Pay</button>',/"\[redacted\]Pay"/]];
test('marked text and field values reach no name or text of the sample',{skip:!process.env.MINIPERF_TEST_CHROME},async t=>{
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  for(const [name,html,kept] of hiding){
    await page.setContent(html);
    const sent=JSON.stringify(await page.evaluate(pageContent,'input,textarea,select,[contenteditable],[data-runtime-ai-redact]'));
    assert.doesNotMatch(sent,/jane|doe/i,name);
    assert.match(sent,kept,name);
  }
});

test('a response is shown only for the request right before the question, with its headers',async t=>{
  const f=await project(t,'http',request=>({body:JSON.stringify({tenant:request.headers['x-tenant']??'none'})}),origin=>[
    {request:{url:origin+'/health'}},{ai:'GET '+origin+'/orders/7 and expect status 200'},question('Did it go through?',{id:'after-sentence'}),
    {request:{url:origin+'/orders/8',headers:{'x-tenant':'acme'}}},{decide:{ai:'Is the tenant acme?'},save:'acme'},question('Is the tenant other?',{id:'second'})]);
  const {origin}=new URL(parse(await readFile(f.file,'utf8')).scenarios.shop.steps[0].request.url);
  await f.compile(()=>({kind:'needs-runtime',type:'unclear'}),{allowGenerated:true,compileProvider:undefined,provider:{
    compile:async()=>[{request:{method:'GET',url:origin+'/orders/7',status:200}}],decide:async()=>{},compilePredicate:async request=>{f.asked.push(request);return {kind:'needs-runtime',type:'unclear'};}}});
  assert.deepEqual(f.asked.map(row=>[row.question,row.sample?.body]),[['Did it go through?',undefined],
    ['Is the tenant acme?','{"tenant":"acme"}'],['Is the tenant other?','{"tenant":"acme"}']]);
});

test('a page that may not be sent is left out and the question is compiled alone',async t=>{
  const asked=[];
  const server=createServer(async(request,response)=>{asked.push(Buffer.concat(await Array.fromAsync(request)).toString());
    response.end(JSON.stringify({choices:[{message:{content:'{"predicate":null}'},finish_reason:'stop'}]}));});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider=createJourneyProvider({provider:'local',model:'m',endpoint:'http://127.0.0.1:'+server.address().port+'/v1',signal:AbortSignal.timeout(5000)});
  for(const body of ['Sign in Password: Forgot password?','я'.repeat(40000)])
    assert.equal((await provider.compilePredicate({...ask('Is there a sign in form?'),domain:'browser',sample:{body,elements:[]}})).kind,'needs-runtime');
  // The page alone would fit, but not together with this guidance.
  assert.equal((await provider.compilePredicate({...ask('Is there a sign in form?'),domain:'browser',guidance:Array(6).fill('g'.repeat(2000)),sample:{body:'z'.repeat(50000),elements:[]}})).kind,'needs-runtime');
  assert.equal(asked.length,3);
  assert.doesNotMatch(asked.join(),/Forgot|яя|zz/);
});

test('a hosted review lets AI choose for a question without a mode and names an old one as live',async t=>{
  const f=await project(t,'http',()=>({body:'{}'}),origin=>[{request:{url:origin+'/orders/7'}},{id:'choice',if:{ai:'Is the order confirmed?'},then:[]}]);
  assert.deepEqual((await planJourneyPreparation(f.file,{signal:t.signal})).map(row=>[row.owner,row.translation.request.mode]),[['shop.steps[1]','auto']]);
  assert.deepEqual((await planJourneyOwners(f.file,{signal:t.signal})).map(row=>[row.mode.effective,row.operation]),[['auto',null]]);
  await writeFile(f.file,released.yaml);await writeFile(lockPath(f.file),released.lock);
  for(const prepared of [false,true])
    assert.deepEqual((await planJourneyOwners(f.file,{signal:t.signal,prepared})).map(row=>[row.mode.effective,row.operation?.kind]).at(0),['runtime','live']);
});

test('a hosted worker refuses a question that AI left live without a broker or a shared start, before any request',async t=>{
  const f=await project(t,'http',()=>({body:'{}'}),origin=>[{request:{url:origin+'/orders/7'}},{id:'choice',if:{ai:'Does it sound friendly?'},then:[]}]);
  const document=parse(await readFile(f.file,'utf8'));
  document.execution[0].concurrency=2;
  await writeFile(f.file,stringify(document));
  await f.compile(()=>({kind:'needs-runtime',type:'judgement'}));
  const manifestPath=f.file+'.json';
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,executor:'http',artifactStem:'00-scn-0000000001'}]}));
  const assignment={manifestPath,runId:'run',runnerId:'worker'},broker={path:f.file+'.sock',handshake:'a'.repeat(64)},partition={index:0,count:2};
  for(const [grant,message] of [[{},/decision broker/],[{partition,releasedAtUnixMs:Date.now()},/decision broker/],[{partition,broker},/shared release|isolated frozen replay/]])
    await assert.rejects(runJourney(f.file,{directory:f.file+'.out',frozen:true,signal:t.signal,assignment:{...assignment,...grant}}),message);
  assert.deepEqual(f.seen,[]);
});

// A lock of version 0.1.36: a question without a mode was live and has no entry.
const released={yaml:`version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: http://127.0.0.1:9/orders/7
      - if: Is the order confirmed?
        then:
          - request: http://127.0.0.1:9/receipt
      - request: http://127.0.0.1:9/orders/8
      - if: {ai: Is the order cancelled?, mode: compiled}
        then:
          - request: http://127.0.0.1:9/return
`,lock:`version: 1
compiler: 1.0.0
scenarios:
  shop:
    sourceHash: sha256:640928c6ad31e5415349ceb112a634bb952d3875a50e2e2895fcb9d84910544e
    steps: []
    controls:
      - id: shop.steps[3]
        path: steps[3]
        sourceHash: sha256:085762963f40f01b161501302dc3d8dcb1efbe6804e84e03b6195fa1f3077e05
        provider: local/m
        mode: compiled
        predicate: {version: 1, domain: http, cases: [{test: {kind: json, path: $.status, equals: cancelled}, value: true}]}
        outputHash: sha256:2b8519ddf44e4b87d792712d5fb9055f795b3c1d4a6373a6224a7e3ec4f7ef30
`};

test('a lock of an older version stays valid and its question stays live until the file changes',async t=>{
  const f=await project(t,'http',()=>({body:'{}'}),()=>[]);
  await writeFile(f.file,released.yaml);await writeFile(lockPath(f.file),released.lock);
  const reply=()=>({kind:'compiled',predicate:rule('http',{kind:'json',path:'$.status',equals:'confirmed'})});
  await f.compile(reply);
  await f.compile(reply,{frozen:true});
  assert.equal(f.asked.length,0);
  assert.equal(await readFile(lockPath(f.file),'utf8'),released.lock);
  await writeFile(f.file,released.yaml.replace('orders/8','orders/9'));
  await f.compile(reply);
  assert.deepEqual((await f.controls()).map(entry=>entry.path),['steps[1]','steps[3]']);
});

test('without a mode AI decides, and a run asks before it answers live',async t=>{
  const f=await project(t,'http',()=>({body:'{"status":"confirmed","reply":"Thanks a lot"}'}),origin=>[
    {request:{url:origin+'/orders/7'}},{id:'fact',if:'Is the order status confirmed?',then:[]},{request:{url:origin+'/orders/7/reply'}},{id:'tone',if:'Is the reply polite?',then:[]}]);
  const reply=request=>/polite/.test(request.question)?{kind:'needs-runtime',type:'judgement'}:
    {kind:'compiled',predicate:rule('http',{kind:'json',path:'$.status',equals:'confirmed'}),now:true};
  await f.compile(reply,{allowGenerated:true});
  assert.deepEqual((await f.controls()).map(entry=>[entry.id,entry.mode]),[['fact','compiled'],['tone','runtime']]);
  assert.deepEqual(f.lines.map(line=>line.live),[undefined,'judgement']);
  f.seen.length=0;
  const run=extra=>runJourney(f.file,{signal:t.signal,directory:join(f.file,'..','out-'+Math.random()),frozen:true,...extra});
  await assert.rejects(run({}),/asks AI on every visit/);
  await assert.rejects(run({strictReplay:true}),/Strict replay cannot evaluate runtime AI at shop\.steps\[3\]/);
  await assert.rejects(run({confirmLive:async questions=>{assert.deepEqual(questions.map(row=>row.text),['Is the reply polite?']);throw Error('declined');}}),/declined/);
  assert.deepEqual(f.seen,[]);
  const answered=[];
  await run({confirmLive:async()=>({decideControl:async (question,evidence)=>{answered.push(question);return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};}})});
  assert.deepEqual(answered,['Is the reply polite?']);
});

test('naming only a provider for live answers keeps questions live',async t=>{
  const f=await project(t,'http',()=>({body:'{"status":"confirmed"}'}),origin=>[{request:{url:origin+'/orders/7'}},{id:'fact',if:'Is the order status confirmed?',then:[]}]);
  const answered=[];
  await runJourney(f.file,{signal:t.signal,directory:join(f.file,'..','out'),runtimeProvider:{decideControl:async (question,evidence)=>{answered.push(question);return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};}}});
  assert.deepEqual(answered,['Is the order status confirmed?']);
});
