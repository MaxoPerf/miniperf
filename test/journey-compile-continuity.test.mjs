// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

// Shaped like the reproduced guest-checkout project: steps[0] go, steps[1..4] AI lines.
const card={click:{css:'[data-testid="product-card-eco-handbook"] a:not([aria-hidden])'}};
const title={assertText:{css:'h1',expected:'Eco Handbook'}};
const photo={wait:{css:'img[alt="Eco Handbook"]',condition:'visible',timeout:'15s'}};
const add={click:{css:'[data-testid="add-to-cart"]'}};
const repeating=[card,title,{wait:{...photo.wait,timeout:'30s'}},add,{click:{css:'a[href="/checkout"]'}}];
const lines=['Open Eco Handbook','Check the title and wait up to 15s for the photo','Verify the photo shows a person facing a mountain lake.','Perform checkout'];
const where='guest.steps[4]: compiled actions repeat earlier steps (steps[1], steps[2]). Review before running.';

async function project(t,checkout=repeating,first=[card],open=lines[0]){
  const root=await mkdtemp(join(tmpdir(),'compile-continuity-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'ex.yaml');
  await writeFile(file,stringify({version:1,browser:{timeout:'15s'},scenarios:{guest:{steps:[
    {go:'https://demo.example.test/catalog'},
    {ai:open},{ai:lines[1]},{ai:{instruction:lines[2],mode:'runtime'}},{ai:lines[3]}]}}}));
  const prompts=[],warnings=[];
  const replies=[first,[title,photo],undefined,checkout];
  const provider={compile:async text=>{prompts.push(text);return structuredClone(replies[prompts.length-1<2?prompts.length-1:3]);}};
  const compile=extra=>compileJourney(file,{scenario:'guest',signal:t.signal,onWarning:m=>warnings.push(m),...extra});
  return {file,prompts,warnings,provider,compile,lock:()=>readFile(join(root,'ex.lock.yaml'),'utf8')};
}

test('a later AI line sees the earlier steps and where the browser is',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  assert.equal(p.prompts.length,3);
  assert.doesNotMatch(p.prompts[0],/Earlier steps/);
  const last=p.prompts[2];
  assert.match(last,/Earlier steps in this scenario/);
  assert.match(last,/The browser is already on the page these steps left it on\. Continue from there; do not repeat them\./);
  assert.match(last,/steps\[1\] "Open Eco Handbook" => \[\{"click":\{"css":"\[data-testid=\\"product-card-eco-handbook\\"\] a:not\(\[aria-hidden\]\)"\}\}\]/);
  assert.match(last,/steps\[2\] "Check the title and wait up to 15s for the photo" => \[\{"assertText":\{"css":"h1"\}\},\{"wait":\{"css":"img\[alt=\\"Eco Handbook\\"\]"\}\}\]/);
  assert.ok(last.endsWith('Perform checkout'));
});

test('a step that repeats two earlier actions warns once with the exact text',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  assert.deepEqual(p.warnings,[where]);
});

test('one repeated click is not a warning',async t=>{
  const p=await project(t,[add,{click:{css:'#pay'}}],[add]);
  await p.compile({provider:p.provider});
  assert.deepEqual(p.warnings,[]);
});

test('a cached bad lock is flagged again and a clean recompile stays quiet',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  p.warnings.length=0;
  p.prompts.length=0;
  await p.compile({provider:p.provider});
  assert.equal(p.prompts.length,0);
  assert.deepEqual(p.warnings,[where]);
  const clean=await project(t,[add,{click:{css:'#pay'}}]);
  await clean.compile({provider:clean.provider});
  clean.warnings.length=0;
  await clean.compile({provider:clean.provider});
  assert.deepEqual(clean.warnings,[]);
});

test('the new prompt keeps lock hashes and a frozen replay passes',async t=>{
  const p=await project(t);
  await p.compile({provider:p.provider});
  const before=await p.lock();
  assert.match(before,/outputHash/);
  await p.compile({frozen:true});
  assert.equal(await p.lock(),before);
  assert.deepEqual(p.warnings,[where,where]);
});

test('a typed value is left out of the earlier-steps actions',async t=>{
  // The instruction itself went to the provider on its own step; only the action part must be value-free.
  const p=await project(t,[add],[{type:{css:'#pw',value:'SEEDED-123456'}}],'Type SEEDED-123456 into #pw');
  await p.compile({provider:p.provider});
  const line=p.prompts[2].split('\n').find(row=>row.startsWith('steps[1] '));
  assert.ok(line,'earlier step line present');
  assert.equal(line.split(' => ')[1],'[{"type":{"css":"#pw"}}]');
  assert.doesNotMatch(p.prompts[2],/"value"/);
});

// Free-form project: every provider call is recorded and answered with one fresh click.
async function free(t,steps,extra={}){
  const root=await mkdtemp(join(tmpdir(),'compile-continuity-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'p.yaml');
  const write=list=>writeFile(file,stringify({version:1,browser:{timeout:'15s'},...extra,scenarios:{s:{steps:list}}}));
  await write(steps);
  const prompts=[];
  const provider={compile:async text=>{prompts.push(text);return [{click:{css:'#x'+prompts.length}}];}};
  // A lock from before English needed a provider: same actions, entries marked native.
  const oldLock=async list=>{
    await write(list);
    await compileJourney(file,{scenario:'s',signal:t.signal,provider:reader});
    const lock=join(root,'p.lock.yaml'),text=await readFile(lock,'utf8');
    assert.match(text,/provider: provider\n/);
    await writeFile(lock,text.replaceAll('provider: provider\n','provider: native\n'));
  };
  return {root,prompts,write,oldLock,compile:()=>compileJourney(file,{scenario:'s',signal:t.signal,provider})};
}
const go={go:'https://demo.example.test/'};
const secret='SEEDED-123456';

test('a native step reaches a later prompt as id and selector only, never its text or value',async t=>{
  const old=[go,{ai:`Type "${secret}" into #x`},{ai:'Click #pay'}];
  const p=await free(t,old);
  await p.oldLock(old);
  await p.write([...old,{ai:'Perform checkout'}]);
  await p.compile();
  assert.equal(p.prompts.length,1);
  assert.match(p.prompts[0],/Earlier steps in this scenario/);
  assert.match(p.prompts[0],/^steps\[1\] => \[\{"type":\{"css":"#x"\}\}\]$/m);
  assert.match(p.prompts[0],/^steps\[2\] => \[\{"click":\{"css":"#pay"\}\}\]$/m);
  assert.doesNotMatch(p.prompts[0],/SEEDED|Type "/);
});

test('a scheduled tool call reaches a later prompt without its arguments',async t=>{
  const p=await free(t,[go,{ai:{instruction:`call stock.lookup with {"sku":"${secret}"}`,tools:['stock.lookup']}},{ai:'Perform checkout'}],
    {tools:{stock:{module:'stock.mjs',functions:{lookup:{parameters:['sku'],ai:true}}}}});
  await writeFile(join(p.root,'stock.mjs'),'export function lookup(){return {};}\n');
  await p.compile();
  assert.equal(p.prompts.length,1);
  assert.match(p.prompts[0],/^steps\[1\] => \[\{"call":\{\}\}\]$/m);
  assert.doesNotMatch(p.prompts[0],/SEEDED|stock|lookup|sku/);
});

test('a cached native step stays text-free when only a later step is recompiled',async t=>{
  const old=[go,{ai:`Type "${secret}" into #x`}];
  const p=await free(t,old);
  await p.oldLock(old);
  await p.write([...old,{ai:'Perform checkout'}]);
  await p.compile();
  p.prompts.length=0;
  await p.write([go,{ai:`Type "${secret}" into #x`},{ai:'Perform payment'}]);
  await p.compile();
  assert.equal(p.prompts.length,1);
  assert.match(p.prompts[0],/^steps\[1\] => \[\{"type":\{"css":"#x"\}\}\]$/m);
  assert.doesNotMatch(p.prompts[0],/SEEDED/);
});

test('a step from an if branch is not shown to a later top-level step',async t=>{
  const p=await free(t,[go,{ai:'Open home HOME-MARK'},{if:true,then:[{ai:'Branch then THEN-MARK'}],else:[{ai:'Branch else ELSE-MARK'}]},{ai:'Perform checkout'}]);
  await p.compile();
  const last=p.prompts.at(-1);
  assert.ok(last.endsWith('Perform checkout'));
  assert.match(last,/HOME-MARK/);
  assert.doesNotMatch(last,/THEN-MARK|ELSE-MARK/);
});

test('steps inside a transaction are shown to later steps, inside and outside it',async t=>{
  const p=await free(t,[go,{ai:'Open home HOME-MARK'},{transaction:'Buy',steps:[{ai:'Add item TXN-MARK'},{ai:'Pick delivery'}]},{ai:'Perform checkout'}]);
  await p.compile();
  assert.equal(p.prompts.length,4);
  for(const prompt of [p.prompts[2],p.prompts[3]]){
    assert.match(prompt,/HOME-MARK/);
    assert.match(prompt,/TXN-MARK/);
  }
  assert.doesNotMatch(p.prompts[1],/Pick delivery"/);
});

test('the earlier-steps block stops at 4096 bytes: newest kept, oldest dropped, current line intact',async t=>{
  const long=n=>`Open section ${n} ${'x'.repeat(600)}`;
  const p=await free(t,[go,...Array.from({length:12},(_,i)=>({ai:long(i+1)})),{ai:'Perform checkout'}]);
  await p.compile();
  const lines=p.prompts.at(-1).split('\n');
  const block=lines.slice(1,-1);
  assert.match(lines[0],/^Earlier steps in this scenario/);
  assert.ok(block.length>=3&&block.length<12);
  assert.ok(Buffer.byteLength(block.join('\n'))<=4096);
  assert.match(block.at(-1),/Open section 12 /);
  assert.doesNotMatch(block.join('\n'),/Open section 1 /);
  assert.equal(lines.at(-1),'Perform checkout');
});

test('a long scenario compiles in near-linear time',async t=>{
  const p=await free(t,[go,...Array.from({length:1000},(_,i)=>({ai:`Open page number ${i+1}`}))]);
  const start=Date.now();
  await p.compile();
  assert.equal(p.prompts.length,1000);
  assert.ok(Date.now()-start<8000,'took '+(Date.now()-start)+' ms');
});

// A local value repeated in prose is masked in the step's own prompt; it must be masked in the earlier-steps block too.
async function leaks(t,first,reply){
  const p=await free(t,[go,{ai:first},{ai:'Submit the form'}]);
  const prompts=[];
  await compileJourney(join(p.root,'p.yaml'),{scenario:'s',signal:t.signal,provider:{compile:async text=>{prompts.push(text);return prompts.length===1?reply:[{click:{css:'#go'}}];}}});
  assert.equal(prompts.length,2);
  return prompts;
}

test('a typed input repeated in prose never reaches a later prompt',async t=>{
  const prompts=await leaks(t,{instruction:`Enter ${secret} into the Name field`,action:'type',input:secret},[{type:{css:'#nm',value:'__MINIPERF_LOCAL_INPUT__'}}]);
  assert.doesNotMatch(prompts[0],/SEEDED/);
  assert.match(prompts[1],/^steps\[1\] "Enter __MINIPERF_LOCAL_INPUT__ into the Name field" => /m);
  assert.doesNotMatch(prompts[1],/SEEDED/);
});

test('form input values repeated in prose never reach a later prompt',async t=>{
  const prompts=await leaks(t,{instruction:`Type Zq7-Ann-Lee into #nm and Paris into #city`,action:['type','type'],formInputs:{'#nm':'Zq7-Ann-Lee','#city':'Paris'}},
    [{type:{css:'#nm',value:'__MINIPERF_LOCAL_INPUT__'}},{type:{css:'#city',value:'__MINIPERF_LOCAL_INPUT__'}}]);
  assert.match(prompts[1],/^steps\[1\] /m);
  assert.doesNotMatch(prompts[1],/Zq7|Paris/);
});
