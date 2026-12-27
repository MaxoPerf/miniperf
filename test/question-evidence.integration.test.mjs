// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,createJourneyProvider} from '@maxoperf/miniperf';
import {lockPath} from '../dist/journey/compile.js';
import {buildEvidence,evidenceDigest} from '../dist/journey/question-evidence.js';

const rule=(domain,test)=>({version:1,domain,cases:[{test,value:true}]});
const question=text=>({id:'choice',if:{ai:text,mode:'auto'},then:[]});
const page='<h1>Order 7</h1><p>Paid</p><input type="password" value="hunter2-pw"><input name="holder" value="jane-field-value"><a href="/x">Receipt</a>';

async function project(t,executor,steps){
  const dir=await mkdtemp(join(tmpdir(),'question-evidence-')),seen=[];
  const server=createServer((request,response)=>{
    seen.push(request.method+' '+request.url);
    if(request.url.startsWith('/api/'))response.writeHead(200,{'content-type':'application/json','set-cookie':'session=abc123','etag':'"'+Math.random()+'"',date:new Date().toUTCString()}).end(JSON.stringify({status:'confirmed',access_token:'tok-secret-1'}));
    else response.writeHead(200,{'content-type':'text/html'}).end(page);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port,file=join(dir,'shop.yaml');
  await writeFile(file,stringify({execution:[{scenario:'shop',executor}],scenarios:{shop:{steps:steps(origin)}}}));
  const asked=[];
  const compile=(reply,extra={})=>compileJourney(file,{signal:t.signal,allowGenerated:true,live:true,
    compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},compilePredicate:async request=>{asked.push(request);return reply(request);}},...extra});
  return {file,seen,asked,compile,controls:async()=>parse(await readFile(lockPath(file),'utf8')).scenarios.shop.controls};
}
const confirmed=()=>({kind:'compiled',predicate:rule('http',{kind:'json',path:'$.status',equals:'confirmed'}),now:true});
const steps=origin=>[{request:{url:origin+'/api/orders/6',headers:{authorization:'Bearer tok-777'}}},{request:{url:origin+'/api/orders/7'}},question('Is the order confirmed?'),{request:{url:origin+'/api/orders/8',json:{password:'hunter2-pw'}}}];

// feature: stepActions/if
test('a visit of an HTTP project gives the question every call before it, the marked one last, and the steps after it as written',async t=>{
  const f=await project(t,'http',steps);
  await f.compile(confirmed);
  // The question is asked once when it is reached and once more with what ran after it.
  assert.equal(f.asked.length,2);
  assert.equal(f.asked[0].evidence.after,undefined);
  assert.match(f.asked[1].evidence.after[0].request.url,/orders\/8/);
  const [{evidence,sample}]=f.asked;
  // A provider that does not know the tape still reads the marked response as its sample.
  assert.match(sample.body,/confirmed/);
  assert.deepEqual(evidence.entries.map(entry=>[entry.path,entry.protocol,!!entry.marked]),[['steps[0]','http',false],['steps[1]','http',true]]);
  assert.equal(evidence.entries[1].response.status,200);
  assert.match(evidence.entries[1].response.body,/"status":"confirmed"/);
  assert.equal(evidence.later.length,1);
  assert.match(evidence.later[0],/orders\/8/);
  assert.doesNotMatch(JSON.stringify(evidence),/tok-secret-1|tok-777|hunter2-pw|session=abc123|set-cookie|etag/);
  assert.equal((await f.controls())[0].mode,'compiled');
  // The lock answers: a second compile and a frozen one ask nothing and visit nothing.
  f.seen.length=0;
  await f.compile(()=>{throw Error('unexpected question');});
  await f.compile(()=>{throw Error('unexpected question');},{frozen:true,live:undefined,allowGenerated:undefined});
  assert.equal(f.asked.length,2);
});

// feature: stepActions/if
test('two visits of the same target give the same evidence digest',async t=>{
  const [one,two]=[await project(t,'http',steps),await project(t,'http',steps)];
  await one.compile(confirmed);await two.compile(confirmed);
  // The steps as written name the port of each fixture server. Everything that the visit saw is equal.
  const same=({evidence})=>({...evidence,later:evidence.later.map(text=>text.replace(/127\.0\.0\.1:\d+/g,'host'))});
  assert.deepEqual(same(one.asked[0]),same(two.asked[0]));
  assert.equal(evidenceDigest({...one.asked[0].evidence,later:[]}),evidenceDigest({...two.asked[0].evidence,later:[]}));
});

// feature: stepActions/if
test('a rule that gives another answer than the model claims on the marked call is not kept',async t=>{
  const f=await project(t,'http',steps);
  await assert.rejects(f.compile(()=>({kind:'compiled',predicate:rule('http',{kind:'json',path:'$.status',equals:'confirmed'}),now:false})),/explicitly authorized runtime resolution/);
});

for(const [name,extra] of [['page sharing off',{sharePage:false}],['no consent',{allowGenerated:false}]])
  // feature: stepActions/if
  test('with '+name+' no tape is built and nothing is sent',async t=>{
    const f=await project(t,'http',steps);
    await f.compile(confirmed,extra).catch(()=>{});
    for(const row of f.asked){assert.equal(row.evidence,undefined);assert.equal(row.sample,undefined);}
  });

// feature: stepActions/if
test('a visit that mixes an HTTP call and a browser step keeps their order and marks the page',async t=>{
  const f=await project(t,'browser',origin=>[{request:{url:origin+'/api/orders/7',headers:{cookie:'session=abc123'}}},{go:origin+'/orders/7'},
    question('Can I open the receipt?'),{click:{role:'link',name:'Receipt'}}]);
  await f.compile(()=>({kind:'compiled',predicate:rule('browser',{kind:'element',role:'link',name:'Receipt'}),now:true}));
  const [{evidence}]=f.asked;
  assert.deepEqual(evidence.entries.map(entry=>[entry.protocol,!!entry.marked]),[['http',false],['browser',true]]);
  assert.match(evidence.entries[0].response.body,/confirmed/);
  const shown=evidence.entries[1];
  assert.match(shown.page.after.text,/Order 7/);
  assert.ok(shown.page.after.elements.some(item=>item.role==='link'&&item.name==='Receipt'));
  assert.equal(shown.page.before,undefined);
  assert.doesNotMatch(JSON.stringify(evidence),/hunter2-pw|jane-field-value|tok-secret-1|session=abc123/);
  assert.equal(evidence.later.length,1);
  assert.equal((await f.controls())[0].mode,'compiled');
});

// feature: stepActions/if
test('a local provider reads the marked step first, then the earlier steps and the later ones as written',async t=>{
  const bodies=[];
  const server=createServer(async(request,response)=>{bodies.push(Buffer.concat(await Array.fromAsync(request)).toString());
    response.end(JSON.stringify({choices:[{message:{content:'{"predicate":null,"now":null,"type":"judgement"}'},finish_reason:'stop'}]}));});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider=createJourneyProvider({provider:'local',model:'m',endpoint:'http://127.0.0.1:'+server.address().port+'/v1',signal:AbortSignal.timeout(5000)});
  const entry=(path,body)=>({path,protocol:'http',request:{method:'GET',url:'/'+path},response:{status:200,body}});
  const evidence=buildEvidence('Is the order confirmed?',[entry('first','{"n":1}'),entry('second','{"status":"confirmed"}')],['{"request":{"url":"/next"}}']);
  const ask={domain:'http',question:'Is the order confirmed?',guidance:[],mode:'auto',signal:AbortSignal.timeout(5000),evidence};
  assert.equal((await provider.compilePredicate(ask)).kind,'needs-runtime');
  const sent=bodies.join();
  assert.match(sent,/evidence/);
  assert.ok(sent.indexOf('marked')<sent.indexOf('earlier')&&sent.indexOf('earlier')<sent.indexOf('later'));
  assert.match(sent,/second.*confirmed/s);
  assert.match(sent,/\/next/);
  assert.doesNotMatch(sent,/"sample"/);
  // Evidence that cannot be sent leaves the question alone, and a tape that is not valid is refused.
  await assert.rejects(provider.compilePredicate({...ask,evidence:{...evidence,entries:[]}}),/invalid/i);
});
