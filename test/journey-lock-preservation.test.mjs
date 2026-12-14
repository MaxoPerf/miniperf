import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {compileSteps,lockPath,publishCompilation} from '../dist/journey/compile.js';

function setup(t){
  const root=mkdtempSync(join(tmpdir(),'mp-lock-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'),lock=lockPath(file);
  writeFileSync(file,'scenarios: {}');
  return {root,file,lock,read:()=>readFileSync(lock,'utf8'),options:{file,scenario:'shop',signal:t.signal,frozen:false}};
}

for(const style of ['block','flow'])test('selective edits and additions preserve quoted keys, comments and CRLF in '+style+' locks',async t=>{
  const {options,lock,read}=setup(t);
  const steps=[{id:'home',ai:'Click #home'}];
  await compileSteps(steps,options);
  await compileSteps(steps,{...options,scenario:'other'});
  const {shop,other}=parse(read()).scenarios;
  const reviewed=style==='flow'?
    'version: 1\ncompiler: 1.0.0\nscenarios: { "shop": '+JSON.stringify(shop)+', # retained\n "other": '+JSON.stringify(other)+', # end of mapping\n }\n':
    read().replace('  shop:',"  'shop': # retained").replace('id: home','id: "home" # reviewed').replace('  other:','  # separate\n  "other":');
  const bytes=reviewed.replaceAll('\n','\r\n');
  writeFileSync(lock,bytes);
  await compileSteps(steps,{...options,frozen:true});
  for(const scenario of ['other','added']){
    await compileSteps([{ai:'Click #next'}],{...options,scenario});
    const updated=read();
    assert.ok(updated.includes(bytes.slice(bytes.indexOf('scenarios:'),bytes.indexOf('"other"'))));
    assert.deepEqual(parse(updated).scenarios[scenario].steps[0].actions,[{click:{css:'#next'}}]);
    assert.doesNotMatch(updated,/(?<!\r)\n/);
  }
  await compileSteps(steps,{...options,frozen:true});
});

for(const explicit of [true,false])
test((explicit?'explicit compile':'automatic run')+' pins inline HTTP steps beside a flow and blocks all traffic after drift',async t=>{
  const {root,file,lock,read}=setup(t);
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push(req.url);res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const request=path=>({request:{url:base+path}});
  writeFileSync(join(root,'flow.yaml'),stringify({steps:[request('/flow')]}));
  const save=path=>writeFileSync(file,stringify({
    execution:['flow','inline'].map(scenario=>({scenario,executor:'http'})),
    scenarios:{flow:{steps:[{use:'./flow.yaml'}]},inline:{steps:[request(path)]}}
  }));
  save('/original');
  const signal=t.signal;
  if(explicit)await compileJourney(file,{signal});
  else {
    await runJourney(file,{signal,directory:join(root,'inline'),scenario:'inline'});
    assert.equal(existsSync(lock),false);
    await runJourney(file,{signal,directory:join(root,'both')});
    assert.deepEqual(traffic.sort(),['/flow','/original','/original']);
    traffic.length=0;
  }
  await compileJourney(file,{signal,frozen:true});
  const before=read();
  save('/edited');
  const run=()=>runJourney(file,{signal,frozen:true,directory:join(root,'results')});
  await assert.rejects(run(),/inline.*frozen.*stale/);
  assert.deepEqual(traffic,[]);
  assert.equal(read(),before);
  await compileJourney(file,{signal,scenario:'inline'});
  await run();
  assert.deepEqual(traffic.sort(),['/edited','/flow']);
});

test('self-contained deterministic projects support lockless frozen inspection until explicitly compiled',async t=>{
  const {file,lock,read}=setup(t);
  writeFileSync(file,'scenarios: {shop: {steps: [{go: "https://example.test/"}]}}');
  const signal=t.signal;
  await compileJourney(file,{signal,frozen:true});
  await compileJourney(file,{signal,preview:true});
  assert.equal(existsSync(lock),false);
  await compileJourney(file,{signal});
  assert.deepEqual(parse(read()).scenarios.shop.steps,[]);
  writeFileSync(file,'scenarios: {renamed: {steps: [{go: "https://example.test/"}]}}');
  await assert.rejects(compileJourney(file,{signal,frozen:true}),/renamed.*missing.*Recompile/);
  writeFileSync(lock,'version: 1\ncompiler: 1.0.0\nscenarios: {}\n');
  await assert.rejects(compileJourney(file,{signal,frozen:true}),/renamed.*missing.*Recompile/);
  await compileJourney(file,{signal});
  await compileJourney(file,{signal,frozen:true});
});

test('oversized step ids fail before provider calls and invalid replacements leave the reviewed lock usable',async t=>{
  const {lock,options,read}=setup(t);
  const source=[{id:'x'.repeat(8192),ai:'Click #home'}];
  await compileSteps(source,options);
  const original=read();
  let calls=0;
  const provider=async()=>{calls++;return [{click:{css:'#next'}}];};
  await assert.rejects(compileSteps([{ai:'Choose cart'},{id:'x'.repeat(8193),ai:'Choose checkout'}],{...options,provider}),/invalid.*id/i);
  assert.equal(calls,0);
  await assert.rejects(compileSteps([{ai:'Choose cart'}],{...options,provider,providerId:'y'.repeat(8193)}),/invalid/i);
  assert.throws(()=>publishCompilation(lock,original.replace('#home','#next')),/invalid/i);
  assert.equal(read(),original);
  await compileSteps(source,{...options,frozen:true});
});

test('sensitive typing rejects literals before inference and retains only exact secret references',async t=>{
  const {lock,options,read}=setup(t);
  for(const target of ['#passwd','#new-password','#pwd','#session_token']){
    const provider=async()=>assert.fail('provider called');
    await assert.rejects(compileSteps([{ai:'Type "DUMMY_ONLY" into '+target}],{...options,provider}),
      e=>/secret|unsafe/.test(e.message)&&!e.message.includes('DUMMY_ONLY'));
    assert.equal(existsSync(lock),false);
  }
  const steps=[{ai:'Type "${secret.LOGIN}" into #passwd'}];
  await compileSteps(steps,options);
  assert.ok(read().includes('${secret.LOGIN}'));
  await compileSteps(steps,{...options,frozen:true});
});

for(const target of [{css:'#passwd'},{locators:[{by:'id',value:'name'},{by:'name',value:'passwd'}]}])
test('provider and recomputed cache reject sensitive literal via '+Object.keys(target)[0],async t=>{
  const {lock,options,read}=setup(t);
  const steps=[{ai:'Provide DUMMY_ONLY'}];
  const actions=[{type:{...target,value:'DUMMY_ONLY'}}];
  await assert.rejects(compileSteps(steps,{...options,provider:async()=>actions}),/unsafe/);
  assert.equal(existsSync(lock),false);
  await compileSteps(steps,{...options,provider:async()=>[{click:{css:'#cart'}}]});
  const data=parse(read()),step=data.scenarios.shop.steps[0];
  step.actions=actions;
  step.outputHash='sha256:'+createHash('sha256').update(JSON.stringify(actions)).digest('hex');
  writeFileSync(lock,stringify(data));
  for(const frozen of [false,true])await assert.rejects(compileSteps(steps,{...options,frozen}),/unsafe/);
});
