// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {assertSafePrompt,compileSteps,lockPath,publishCompilation} from '../dist/journey/compile.js';
import {credentials,ordinary} from './literal-credential-variants.mjs';
import {reader} from './helpers-reader.mjs';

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
  await compileSteps(steps,{...options,provider:reader.compile});
  await compileSteps(steps,{...options,scenario:'other',provider:reader.compile});
  const {shop,other}=parse(read()).scenarios;
  const reviewed=style==='flow'?
    'version: 1\ncompiler: 1.0.0\nscenarios: { "shop": '+JSON.stringify(shop)+', # retained\n "other": '+JSON.stringify(other)+', # end of mapping\n }\n':
    read().replace('  shop:',"  'shop': # retained").replace('id: home','id: "home" # reviewed').replace('  other:','  # separate\n  "other":');
  const bytes=reviewed.replaceAll('\n','\r\n');
  writeFileSync(lock,bytes);
  await compileSteps(steps,{...options,frozen:true});
  for(const scenario of ['other','added']){
    await compileSteps([{ai:'Click #next'}],{...options,scenario,provider:reader.compile});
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
  await compileSteps(source,{...options,provider:reader.compile});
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
  await compileSteps(steps,{...options,provider:reader.compile});
  assert.ok(read().includes('${secret.LOGIN}'));
  await compileSteps(steps,{...options,frozen:true});
});

for(const target of [{css:'#passwd'},{locators:[{by:'id',value:'name'},{by:'name',value:'passwd'}]}])
test('provider and recomputed cache reject sensitive literal via '+Object.keys(target)[0],async t=>{
  const {lock,options,read}=setup(t);
  const steps=[{ai:'Provide DUMMY_ONLY'}];
  const actions=[{type:{...target,value:'DUMMY_ONLY'}}];
  await assert.rejects(compileSteps(steps,{...options,provider:async()=>actions}),/unsafe|a password is never written/);
  assert.equal(existsSync(lock),false);
  await compileSteps(steps,{...options,provider:async()=>[{click:{css:'#cart'}}]});
  const data=parse(read()),step=data.scenarios.shop.steps[0];
  step.actions=actions;
  step.outputHash='sha256:'+createHash('sha256').update(JSON.stringify(actions)).digest('hex');
  writeFileSync(lock,stringify(data));
  for(const frozen of [false,true])await assert.rejects(compileSteps(steps,{...options,frozen}),/unsafe|a password is never written/);
});

const named='Type "${secret.LOGIN}" into #password';
const literal='Enter "DUMMY_ONLY" into #passwd';
for(const separator of ['\n',' and ','; ','. Then ', ', ']){
  for(const parts of [[named,literal],[literal,named]]){
    test('each sensitive input must name its own secret '+JSON.stringify(parts.join(separator)),async t=>{
      const {options,lock}=setup(t);
      let calls=0;
      const provider=async()=>{calls++;return [{click:{css:'#ok'}}];};
      await assert.rejects(compileSteps([{ai:parts.join(separator)}],{...options,provider}),
        e=>/secret reference/.test(e.message)&&!e.message.includes('DUMMY_ONLY'));
      assert.equal(calls,0);
      assert.equal(existsSync(lock),false);
    });
  }
}

test('directives and ambiguous sensitive inputs fail during preflight without replacing a lock',async t=>{
  const {options,read}=setup(t);
  await compileSteps([{ai:named}],{...options,provider:reader.compile});
  const original=read();
  let calls=0;
  const provider=async()=>{calls++;return [{click:{css:'#ok'}}];};
  for(const ai of [
    {instruction:'Continue',directives:[literal,named]},
    {instruction:'Continue',directives:[named,literal]},
    {instruction:'Choose ${secret.LOGIN}',directives:[literal]},
    {instruction:literal,directives:[named]},
    'Fill #session_token with DUMMY_ONLY using ${secret.LOGIN}',
    'Type "DUMMY_ONLY${secret.LOGIN}" into #password',
    'Enter ${secret.LOGIN}DUMMY_ONLY into #pin',
    'Type "${secret.INVALID-NAME}" into #pwd',
    'Type "${secret.LOGIN}" into #name and "DUMMY_ONLY" into #password',
    'Type "DUMMY_ONLY"\ninto #password',
    'Type "DUMMY_ONLY"\r\ninto #password',
    'Type\n"DUMMY_ONLY" into #password',
    'Enter "DUMMY_ONLY" into\n#password'
  ]){
    await assert.rejects(compileSteps([{ai:'Choose cart'},{ai}],{...options,provider}),
      e=>/secret reference/.test(e.message)&&!e.message.includes('DUMMY_ONLY'));
    assert.equal(calls,0);
    assert.equal(read(),original);
  }
});

test('multiple exact named secrets can share one prompt in the supported forms',async t=>{
  const {options,read}=setup(t);
  const instruction='Type "${secret.READER}" into #name and '+named+' then fill #otp with ${secret.LOGIN_2}';
  const directives=[named,'Click the password reset link',
    'Enter ${secret.TYPE} into #password','Fill #otp with ${secret.IN}'];
  const actions=[{type:{css:'#name',value:'${secret.READER}'}},{type:{css:'#password',value:'${secret.LOGIN}'}},
    {type:{css:'#otp',value:'${secret.LOGIN_2}'}}];
  const steps=[{ai:{instruction,directives}}];
  const prompts=[];
  await compileSteps(steps,{...options,provider:async prompt=>{prompts.push(prompt);return actions;}});
  assert.deepEqual(prompts,[[...directives,instruction].join('\n')]);
  assert.deepEqual(parse(read()).scenarios.shop.steps[0].actions,actions);
  await compileSteps(steps,{...options,frozen:true});
});

for(const whitespace of ['\n','\r\n','\t',' \n  \t','\u2028']){
  test('sensitive typing policy survives wrapping at every word boundary '+JSON.stringify(whitespace),()=>{
    for(const sentence of [
      'Type "DUMMY_ONLY" into the password field',
      'Enter DUMMY_ONLY into CSS #password',
      'Fill the API key input with "DUMMY_ONLY"',
      'Type "${secret.READER}" into #name then enter DUMMY_ONLY in the session id field and '+named,
      named+' and fill CSS #password with DUMMY_ONLY'
    ]){
      for(const match of sentence.matchAll(/ /g)){
        const wrapped=sentence.slice(0,match.index)+whitespace+sentence.slice(match.index+1);
        assert.throws(()=>assertSafePrompt(wrapped,'test'),
          e=>/secret reference/.test(e.message)&&!e.message.includes('DUMMY_ONLY'));
        assertSafePrompt(wrapped.replace('DUMMY_ONLY','${secret.LOGIN_2}'),'test');
        assertSafePrompt(wrapped.replace(/password|API\s+key|session\s+id/gi,'nickname'),'test');
      }
    }
  });
}

test('wrapped sensitive instructions and directives fail before provider or runtime handoff',async t=>{
  const {options,lock}=setup(t);
  let calls=0;
  const provider=async()=>{calls++;return [{click:{css:'#ok'}}];};
  const onRuntimeStep=()=>{calls++;};
  for(const mode of ['auto','compile-on-run','runtime']){
    for(const [instruction,directives] of [
      ['Type "DUMMY_ONLY" into the\npassword field',[named]],
      [named,['Enter DUMMY_ONLY into CSS\r\n#password']],
      ['into #password',['Type "DUMMY_ONLY"']],
      ['#password',['Type "DUMMY_ONLY" into','CSS']],
      ['DUMMY_ONLY',['Password:']]
    ]){
      await assert.rejects(compileSteps([{ai:{instruction,directives,mode}}],{...options,provider,onRuntimeStep}),
        e=>/secret reference/.test(e.message)&&!e.message.includes('DUMMY_ONLY'));
      assert.equal(calls,0);
      assert.equal(existsSync(lock),false);
    }
  }
});

function* promptVariants(sentence){
  const words=sentence.split(' ');
  yield [sentence];
  for(let i=1;i<words.length;i++){
    const left=words.slice(0,i).join(' '),right=words.slice(i).join(' ');
    for(const space of ['\n','\r\n','\t',' \n  \t','\u2028','\u00a0'])yield [left+space+right];
    yield [left,right];
    yield [left,right,'Continue'];
  }
  yield words;
}

for(const mode of ['auto','compiled','compile-on-run','runtime']){
  test(mode+' checks complete guidance at every word and directive boundary before dispatch',async t=>{
    const {options,lock}=setup(t);
    const calls=[];
    const provider=async prompt=>{calls.push(prompt);return [{click:{css:'#ok'}}];};
    const onRuntimeStep=step=>calls.push(step);
    for(const sentence of [
      'Type DUMMY_ONLY into your password field',
      'Enter DUMMY_ONLY into the new account password',
      'Fill the API key input with DUMMY_ONLY',
      'API Key: DUMMY_ONLY',
      'Authorization: Basic DUMMY_ONLY',
      'Bearer DUMMY_ONLY',
      'Header: Bearer DUMMY_ONLY',
      named+' Click Submit DUMMY_ONLY #pin',
      'PIN: ${secret.LOGIN} Click Submit and DUMMY_ONLY for #otp',
      'OTP: Basic ${secret.LOGIN}',
      ...['and','plus','or','/','&','alternatively',';',''].map(joiner=>named+' '+joiner+' DUMMY_ONLY for #pin'),
      'Fill #password with ${secret.LOGIN} plus DUMMY_ONLY',
      'Fill #password with ${secret.LOGIN} Click Submit and DUMMY_ONLY for #pin',
      ...['PIN: DUMMY_ONLY','OTP=DUMMY_ONLY','passphrase : DUMMY_ONLY','session id = DUMMY_ONLY',
        'PIN: ${secret.LOGIN}DUMMY_ONLY','OTP: "${secret.LOGIN}" plus DUMMY_ONLY']
        .flatMap(assignment=>[assignment,named+' '+assignment,assignment+' '+named]),
      named+' and enter DUMMY_ONLY in your session id field',
      'Type Reader into #name then fill CSS #password using DUMMY_ONLY and '+named,
      'Type "${secret.LOGIN}" into #name and DUMMY_ONLY into #password'
    ]){
      for(const parts of promptVariants(sentence)){
        const instruction=parts.pop();
        const ai={mode,instruction,directives:parts};
        await assert.rejects(compileSteps([{ai}],{...options,provider,onRuntimeStep}),
          e=>/secret reference/.test(e.message)&&!e.message.includes('DUMMY_ONLY'),JSON.stringify(ai));
        assert.deepEqual(calls,[]);
        assert.equal(existsSync(lock),false);
      }
    }
  });

  test(mode+' preserves public inputs where no sensitive field is mentioned',async t=>{
    const {options}=setup(t);
    const seen=[];
    const provider=async prompt=>{seen.push(prompt);return [{click:{css:'#ok'}}];};
    const onRuntimeStep=({ai})=>seen.push([...ai.directives,ai.instruction].join('\n'));
    const directives=['Prefer accessible names','Put Reader into your'];
    await compileSteps([{ai:{mode,instruction:'nickname field',directives}}],{...options,provider,onRuntimeStep});
    assert.deepEqual(seen,[[...directives,'nickname field'].join('\n')]);
  });

  test(mode+' sends supported sensitive forms unchanged',async t=>{
    const seen=[];
    let reply;
    const provider=async prompt=>{seen.push(prompt);return reply;};
    const onRuntimeStep=({ai})=>seen.push([...(ai.directives??[]),ai.instruction].join('\n'));
    for(const [first,last] of [
      ['Type "${secret.LOGIN}" into your password field','Click Submit'],
      ['Enter ${secret.LOGIN} in css #Verify-password','Click the password reset link'],
      ['Fill the API key input with ${secret.LOGIN}','Click button "Sign in"'],
      ['Fill #password with ${secret.LOGIN}','Assert text "Password updated" is visible'],
      ['Fill .password with "${secret.LOGIN}"','Verify that the text "Token saved"'],
      [named,'Wait for #token-list to be visible within 10s'],
      ...['Open','Visit','Go to','Navigate to'].map(verb=>[named,verb+' https://example.test/password/reset']),
    ]){
      for(const parts of [[first,last],[first+'. Then '+last],[first+' and '+last],[first+'\r\n'+last],[last,first]]){
        const prompt=parts.join('\n');
        assertSafePrompt(prompt,'test');
        const ai={mode,instruction:parts.at(-1),directives:parts.slice(0,-1)};
        seen.length=0;
        // A sentence that types a secret must compile to that typing.
        reply=ai.instruction.includes('${secret.LOGIN}')?[{type:{css:'#password',value:'${secret.LOGIN}'}}]:[{click:{css:'#ok'}}];
        // A fresh lock per form, so a cached entry cannot hide a missing call.
        await compileSteps([{ai}],{...setup(t).options,provider,onRuntimeStep});
        assert.deepEqual(seen,[prompt],JSON.stringify(ai));
      }
    }
  });

  test(mode+' rejects every other sentence that mentions a sensitive field',async t=>{
    const {options,lock}=setup(t);
    const calls=[];
    const provider=async prompt=>{calls.push(prompt);return [{click:{css:'#ok'}}];};
    const onRuntimeStep=step=>calls.push(step);
    for(const sentence of [
      'Put DUMMY_ONLY into the Verify password field',
      'Click the Verify password field then input DUMMY_ONLY',
      'Type DUMMY_ONLY into the X field and Verify password',
      'Type DUMMY_ONLY into #name and verify password field',
      'Paste DUMMY_ONLY as the password',
      'The password is DUMMY_ONLY',
      'Type Reader into #name then '+named,
      'Prefer accessible names then '+named,
      'Click the password field DUMMY_ONLY',
      'Click the DUMMY_ONLY password field',
      'PIN: ${secret.PIN}',
      'Authorization: Bearer ${secret.LOGIN}',
      'Open https://example.test/password then DUMMY_ONLY',
      'Verify password DUMMY_ONLY',
      named+' \u0001 DUMMY_ONLY',
      'Type \u0001 into #password',
      'Type "${SECRET.DUMMY_ONLY}" into #password',
      // A verb inside a label or selector never separates a literal from its target.
      'Type DUMMY_ONLY into css #Verify-password',
      'Type "DUMMY_ONLY" into the Verify password field',
      'Enter DUMMY_ONLY into the login Click password field',
      'Fill the Verify password field with DUMMY_ONLY',
      'Type DUMMY_ONLY into css input[name=Verify] password',
      'Type DUMMY_ONLY into css #account Verify #password',
      'Type "Click DUMMY_ONLY" into #password',
    ]){
      for(const parts of promptVariants(sentence)){
        const instruction=parts.pop();
        const ai={mode,instruction,directives:parts};
        await assert.rejects(compileSteps([{ai}],{...options,provider,onRuntimeStep}),
          e=>/secret reference/.test(e.message)&&/Fill #password with \$\{secret\.NAME\}/.test(e.message)&&
            !e.message.includes('DUMMY_ONLY'),JSON.stringify(ai));
        assert.deepEqual(calls,[]);
        assert.equal(existsSync(lock),false);
      }
    }
  });
}

test('Bearer and Basic are restricted only where they read as an authorization scheme',()=>{
  for(const text of ['Click the Basic plan','Select Basic shipping','Choose the basic T-shirt then continue',
    'Open the Bearer bonds page','Pick Basic PlayStation bundle','Send Basic ${secret.LOGIN}'])assertSafePrompt(text,'test');
  for(const text of ['Use Basic auth as DUMMY','Set the header to Basic DUMMY','Send Bearer DUMMY in headers',
    'Send Bearer dXNlcjpwYXNz','Send Basic hunter2x','Send "Bearer DUMMY_ONLY"',
    'Send Bearer abc.def.ghi'])
    assert.throws(()=>assertSafePrompt(text,'test'),/secret reference/,text);
});

const typed=(css,value)=>async()=>[{type:{css,value}}];

for(const value of ordinary)test('typed literal values keep ordinary words '+value,async t=>{
  for(const ai of [{instruction:'Checkout',formInputs:{'#item':value}},{instruction:'Checkout',data:'synthetic'}]){
    const {options,read}=setup(t);
    await compileSteps([{ai}],{...options,provider:typed('#item',value)});
    assert.equal(parse(read()).scenarios.shop.steps[0].actions[0].type.value,value);
  }
});

for(const [css,value] of [...credentials.map(value=>['#item',value]),['#password','Reader'],['#cookie','jar']])
  test('typed literal values reject '+css+' '+value,async t=>{
    const {options,lock}=setup(t);
    for(const ai of [{instruction:'Checkout',formInputs:{[css]:value}},{instruction:'Checkout',data:'synthetic'}]){
      await assert.rejects(compileSteps([{ai}],{...options,provider:typed(css,value)}),
        e=>/formInputs|unsafe|a password is never written/.test(e.message)&&!e.message.includes('DUMMY'),css+' '+value);
      assert.equal(existsSync(lock),false);
    }
  });

test('quoted click labels may name sensitive fields but never carry values',()=>{
  for(const ok of ['Click Forgot password','Click the Forgot password','Click button "Forgot password"','Click link "Reset your password"','Click "Show password"',
    'Click the "Forgot password" button','Click the "API key" link','Click "Say \\"password\\" now"','Click "a\n password"',
    'Type ${secret.PW} into the password field and click "Sign in"'])
    assertSafePrompt(ok,'test');
  for(const bad of ['Click "Forgot password" with hunter2',
    'Click "Sign in" password hunter2','Click "password ${secret.PW}"','Click button "password ${secret.PW}"',
    'Click "unterminated password','Click "Forgot password" button hunter2','Type hunter2 into the password field and click "Go"'])
    assert.throws(()=>assertSafePrompt(bad,'test'),/use a secret reference/,bad);
});
