import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';

test('recorded checkout expands one intent into the reviewed lock without contacting the store',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'checkout-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const asset=name=>readFile(new URL('../site/assets/'+name,import.meta.url),'utf8');
  const lab=JSON.parse(await asset('checkout.json'));
  const actions=JSON.parse(await asset('shop/actions.json'));
  assert.equal(lab.source,await readFile(new URL('../examples/journey/checkout.yaml',import.meta.url),'utf8'));
  const source=join(dir,'checkout.yaml'),expanded=join(dir,'compiled.yaml');
  await writeFile(source,lab.source);
  await writeFile(join(dir,'maxomart.md'),await readFile(new URL('../examples/journey/maxomart.md',import.meta.url)));
  const intent=parse(lab.source).scenarios.guest.steps;
  assert.ok(intent.filter(step=>step.ai).length>intent.length/2);
  assert.doesNotMatch(lab.source,/instructions:|formInputs|form-inputs|Demo Reader|DEMO-4242|#checkout-/);
  assert.equal(intent[4].ai.data,'synthetic');
  await writeFile(expanded,lab.compiled);
  const steps=parse(lab.compiled).scenarios.guest.steps;
  assert.deepEqual(parse(lab.compiled).scenarios.guest.directives,[{file:'maxomart.md'}]);
  for (const project of [intent,steps]) {
    assert.deepEqual(project.filter(s=>s.ai).map(s=>s.ai.mode),[undefined,undefined,'runtime',undefined]);
    for (const step of project) assert.equal(step.ai?.action,undefined);
  }
  assert.equal(steps[4].ai.instruction,'Perform checkout');
  assert.deepEqual(steps[4].ai.compiled,actions);
  assert.equal(actions.length,21);
  assert.equal(actions.filter(a=>a.click?.css.includes('place-order')).length,1);
  const result=await compileJourney(source,{signal:t.signal,providerId:'codex',compileProvider:{compile:async prompt=>{
    assert.match(prompt,/MaxoMart guest store/);
    if(prompt.endsWith('Open Eco Handbook'))return steps[1].ai.compiled;
    if(prompt.endsWith('for the photo'))return steps[2].ai.compiled;
    assert.match(prompt,/Guest only\nVerify \$73.42\nPerform checkout/);
    assert.doesNotMatch(prompt,/Demo Reader|DEMO-4242|123 Test Street/);
    return actions;
  }}});
  assert.deepEqual(result.generated,['guest.book','guest.product','guest.checkout']);
  assert.deepEqual(parse(await readFile(join(dir,'checkout.lock.yaml'),'utf8')),parse(await asset('checkout.lock.yaml')));
  for(const file of [source,expanded]){
    await compileJourney(file,{signal:t.signal});
    assert.equal((await compileJourney(file,{signal:t.signal,frozen:true})).steps,27);
  }
  assert.equal(lab.scenes.length,8);
  const highlights=['category=Books','product-card-eco-handbook','mode: runtime','cart-subtotal',
    'Demo Reader','DEMO-4242','Review your order','Order Confirmed!'];
  for(const [index,scene] of lab.scenes.entries()){
    assert.ok(lab.compiled.split('\n')[scene.line-1]?.includes(highlights[index]),scene.title);
    assert.match(scene.image,/^\.\.\/assets\/shop\/[a-z]+\.jpg$/);
    assert.ok((await asset(scene.image.slice(10))).length>1000);
  }
});

test('example directives stay short and leave reusable context in directive files',async()=>{
  const {readdir}=await import('node:fs/promises');
  const root=new URL('../examples/journey/',import.meta.url);
  for(const name of await readdir(root)){
    if(!name.endsWith('.yaml'))continue;
    const project=parse(await readFile(new URL(name,root),'utf8'));
    JSON.stringify(project,(key,value)=>{
      if(key==='directives')for(const line of value){
        if(typeof line==="object"){assert.deepEqual(Object.keys(line),["file"]);continue;}
        assert.ok(line.trim().split(/\s+/).length<=3 && line.length<=24,name+': '+line);
      }
      return value;
    });
  }
});
