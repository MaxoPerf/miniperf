// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {compileJourney,planJourney,previewJourneyFreeze} from '@maxoperf/miniperf';
import {inspectFrozenPlan} from '../dist/journey/api.js';
import {inferVersion,validate} from '../dist/schemas/index.js';

test('recorded checkout expands one intent into the reviewed lock without contacting the store',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'checkout-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const asset=name=>readFile(new URL('../site/assets/'+name,import.meta.url),'utf8');
  const lab=JSON.parse(await asset('checkout.json'));
  const actions=JSON.parse(await asset('shop/actions.json'));
  assert.equal(lab.source,await readFile(new URL('../examples/api/journey/checkout.yaml',import.meta.url),'utf8'));
  const source=join(dir,'checkout.yaml'),expanded=join(dir,'compiled.yaml');
  await writeFile(source,lab.source);
  await writeFile(join(dir,'maxomart.md'),await readFile(new URL('../examples/api/journey/maxomart.md',import.meta.url)));
  const intent=parse(lab.source).scenarios.guest.steps;
  assert.ok(intent.filter(step=>step.ai).length>intent.length/2);
  assert.doesNotMatch(lab.source,/\bid:|instructions:|formInputs|form-inputs|Demo Reader|DEMO-4242|#checkout-/);
  assert.equal(intent[4].ai.data,'synthetic');
  await writeFile(expanded,lab.compiled);
  const steps=parse(lab.compiled).scenarios.guest.steps;
  assert.deepEqual(parse(lab.compiled).scenarios.guest.directives,[{file:'maxomart.md'}]);
  assert.equal(typeof intent[3].ai,'string');
  assert.doesNotMatch(lab.source,/mode:|action:/);
  for (const project of [intent,steps]) {
    assert.deepEqual(project.filter(s=>s.ai).map(s=>s.ai.mode),[undefined,undefined,project===steps?'runtime':undefined,undefined]);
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
    if(prompt.endsWith(intent[3].ai))return [{runtime:'assert'}];
    assert.match(prompt,/Guest only\nVerify \$73.42\nPerform checkout/);
    assert.doesNotMatch(prompt,/Demo Reader|DEMO-4242|123 Test Street/);
    return actions;
  }}});
  assert.deepEqual(result.generated,['guest.steps[1]','guest.steps[2]','guest.steps[3]','guest.steps[4]']);
  assert.deepEqual(parse(await readFile(join(dir,'checkout.lock.yaml'),'utf8')),parse(await asset('checkout.lock.yaml')));
  const lock=parse(await asset('checkout.lock.yaml'));
  assert.equal(inferVersion('journey-lock',lock),'1.2.0');
  assert.deepEqual(validate('journey-lock','1.2.0',lock),[]);
  assert.ok(validate('journey-lock','1.1.0',lock).length);
  assert.deepEqual(lock.scenarios.guest.steps[2].actions,[{runtime:'assert'}]);
  assert.equal(planJourney(source,{explain:true})[0].resolution[2].modeSource,'lock');
  assert.ok((await previewJourneyFreeze(source)).frozenRevision);
  for(const file of [source,expanded]){
    await compileJourney(file,{signal:t.signal});
    assert.equal((await compileJourney(file,{signal:t.signal,frozen:true})).steps,27);
    const nodes=[];
    const inspection=await inspectFrozenPlan(file,t.signal,nodes);
    assert.equal(inspection.executions[0].runtime,true);
    assert.equal(inspection.executions[0].decisions.perIteration,1);
    assert.equal(nodes.length,1);
    assert.equal(nodes[0].mode,'assert');
    assert.ok(nodes[0].instruction.endsWith(intent[3].ai));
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

test('store journeys use plain sentences, replay from their locks and match the Lab data',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'journeys-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const read=name=>readFile(new URL(name,new URL('../',import.meta.url)),'utf8');
  await writeFile(join(dir,'maxomart-shop.md'),await read('examples/api/journey/maxomart-shop.md'));
  for(const name of ['browse','sign-in']){
    const source=await read(`examples/api/journey/${name}.yaml`),lab=JSON.parse(await read(`site/assets/flows/${name}.json`));
    assert.equal(lab.source,source);
    assert.doesNotMatch(source,/\bid:|css|click:|type:|selector/);
    assert.match(Object.keys(parse(source)).join(),/^version,(?:browser,)?scenarios$/);
    const steps=parse(source).scenarios[name].steps;
    assert.ok(steps.filter(step=>step.ai).length>=steps.length/2);
    const file=join(dir,name+'.yaml');
    await writeFile(file,source);
    await writeFile(join(dir,name+'.lock.yaml'),await read(`site/assets/flows/${name}.lock.yaml`));
    assert.ok((await compileJourney(file,{signal:t.signal,frozen:true})).steps>=steps.length);
    const pinned=join(dir,'pinned-'+name+'.yaml');
    await writeFile(pinned,lab.compiled);
    await compileJourney(pinned,{signal:t.signal});
    assert.equal(lab.scenes.length,lab.steps.length);
    const lines=lab.compiled.split('\n');
    for(const scene of lab.scenes){
      assert.match(lines[scene.line-1],/^\s*(?:- (?:go|\w+):|mode: runtime$)/,name+' '+scene.title);
      assert.match(scene.image,/^\.\.\/assets\/shop\/[a-z-]+-\d\.jpg$/);
      assert.ok((await read('site/assets/'+scene.image.slice(10))).length>1000);
    }
  }
  assert.doesNotMatch(await read('site/assets/flows/sign-in.json')+await read('site/assets/flows/sign-in.lock.yaml'),/example\.com|demo\.reader/);
});

test('example directives stay short and leave reusable context in directive files',async()=>{
  const {readdir}=await import('node:fs/promises');
  const root=new URL('../examples/api/journey/',import.meta.url);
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

test('Signal loops through complete compiled actions and yields to manual replay',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:30000},async t=>{
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  const site=new URL('../site/',import.meta.url);
  await page.route('**/*',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/signal/playground.html'||path==='/assets/checkout.json')
      return route.fulfill({path:new URL(path.slice(1),site).pathname});
    return route.abort();
  });
  await page.clock.install();
  await page.goto('http://127.0.0.1/signal/playground.html');
  const tour=page.locator('#tour'),code=page.locator('#code');
  await tour.waitFor();
  await page.locator('#run').click();
  assert.equal(await tour.innerText(),'Play');
  const highlighted=()=>code.locator('.hot > span').allTextContents().then(lines=>lines.join('\n'));
  const lab=JSON.parse(await readFile(new URL('assets/checkout.json',site),'utf8'));
  const expected=parse(lab.compiled).scenarios.guest.steps.flatMap(step=>step.ai?.compiled??[step.ai??step]);
  await tour.click();
  for(const action of [...expected,expected[0]]){
    const block=parse(await highlighted());
    assert.deepEqual(Array.isArray(block)?block[0]:block,action);
    await page.clock.fastForward(3000);
    assert.deepEqual(parse(await highlighted()),block);
    await page.clock.fastForward(800);
  }
  await tour.click();
  const stopped=await highlighted();
  await page.clock.fastForward(4000);
  assert.equal(await highlighted(),stopped);
  await tour.click();
  await page.locator('.step').nth(3).click();
  await page.clock.fastForward(4000);
  assert.equal(await tour.isVisible(),false);
  assert.match(await highlighted(),/cart-subtotal/);
  await page.locator('.tabs [data-view=yaml]').click();
  assert.match(await highlighted(),/Open Eco Handbook/);
});
