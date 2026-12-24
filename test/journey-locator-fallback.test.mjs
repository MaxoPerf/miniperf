// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {launchBrowser} from '../dist/journey/browser.js';

const browserName=process.env.MINIPERF_WAIT_BROWSER;
const executablePath=browserName?undefined:process.env.MINIPERF_TEST_CHROME;
const native={skip:!browserName && !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:30000};

async function fixture(t,body) {
  const controller=new AbortController();
  const session=await launchBrowser(browserName??'chrome',{executablePath,timeout:'15s'},controller.signal);
  t.after(()=>session.close());
  await session.page.setContent(body);
  await session.page.evaluate(()=>{
    window.events=[];
    document.addEventListener('click',e=>window.events.push(e.target.id));
  });
  return {session,execute:session.execute,controller,events:()=>session.page.evaluate(()=>window.events)};
}

test('click skips hidden, disabled and covered alternatives in authored order and dispatches once',native,async t=>{
  const {execute,events}=await fixture(t,`
    <button id="backup">Backup</button><button id="hidden" hidden>Hidden</button>
    <button id="disabled" disabled>Disabled</button>
    <button id="covered" style="pointer-events:none">Covered</button>
    <button id="chosen" onclick="this.remove()">Choose</button>`);
  const locators=['#hidden',{id:'disabled'},'#covered',{role:'button',name:'Choose'},'#backup'];
  await execute({click:{locators}});
  assert.deepEqual(await events(),['chosen']);
});

test('visible and clickable waits consider every alternative without clicking',native,async t=>{
  const {execute,events,session}=await fixture(t,'<button hidden>Hidden</button><button id="ok">Ok</button>');
  const locators=['button','#ok'];
  const prototype=Object.getPrototypeOf(session.page.locator('button'));
  const click=t.mock.method(prototype,'click');
  await execute({wait:{css:'#ok',condition:'clickable'}});
  await assert.rejects(execute({wait:{css:'#ok',condition:'notclickable',timeout:'400ms'}}),{name:'TimeoutError',message:/timed out/});
  for(const condition of ['visible','present','clickable']) await execute({wait:{locators,condition}});
  for(const condition of ['notvisible','notpresent','notclickable']) {
    await assert.rejects(execute({waitFor:{locators,condition,timeout:'400ms'}}),/timed out|still clickable/);
  }
  await session.page.locator('#ok').evaluate(e=>e.disabled=true);
  await execute({waitFor:{locators,condition:'notclickable'}});
  await session.page.locator('#ok').evaluate(e=>e.hidden=true);
  await execute({waitFor:{locators,condition:'notvisible'}});
  await session.page.evaluate(()=>document.body.replaceChildren());
  await execute({waitFor:{locators,condition:'notpresent'}});
  assert.equal(click.mock.callCount(),0);
  assert.deepEqual(await events(),[]);
});

test('new alternatives can become ready during the action, cancellation stops polling',native,async t=>{
  const {session,execute,events,controller}=await fixture(t,'<button disabled id="first">First</button>');
  const locators=['#first','#late'];
  await session.page.evaluate(()=>setTimeout(()=>{
    const button=document.createElement('button');
    button.id='late';
    button.textContent='Late';
    document.body.append(button);
  },200));
  await execute({click:{locators}});
  assert.deepEqual(await events(),['late']);
  const pending=execute({click:{locators:['#first','#missing'],timeout:'15s'}});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
});

test('type chooses an editable target without replacing an earlier read-only value',native,async t=>{
  const {execute,session}=await fixture(t,'<div>Legacy</div><input id="old" readonly value="keep"><input disabled><input type="checkbox"><input id="new">');
  await execute({type:{locators:['div','#old','input:disabled','input[type=checkbox]','#new'],value:'typed'}});
  assert.deepEqual(await session.page.locator('input').evaluateAll(nodes=>nodes.map(e=>e.value)),['keep','','on','typed']);
});

test('reads and assertions keep the first attached match, including mismatches',native,async t=>{
  const {execute}=await fixture(t,'<output id="fallback">Approved</output><output id="primary">Denied</output>');
  const locators=[{id:'primary'},{id:'fallback'}];
  assert.equal(await execute({storeText:{locators}}),'Denied');
  await assert.rejects(execute({assertText:{locators,expected:'Approved',timeout:'2s'}}),{name:'AssertionError'});
});

test('a lost acknowledgement after a real click never dispatches the fallback',native,async t=>{
  const {session,execute,events}=await fixture(t,'<button id="pay">Pay</button><button id="duplicate">Pay again</button>');
  // Simulate transport failure after the browser has already dispatched the event.
  const prototype=Object.getPrototypeOf(session.page.locator('button'));
  const original=prototype.click;
  t.mock.method(prototype,'click',async function(options){
    await original.call(this,options);
    if(!options.trial) throw Error('private dispatch detail');
  });
  await assert.rejects(execute({click:{locators:['#pay','#duplicate']}}),
    error=>error.name==='UncertainError'&&/Browser click/.test(error.message)&&!error.message.includes('private dispatch detail'));
  assert.deepEqual(await events(),['pay']);
});

test('a slow probe does not redirect an action away from a reachable first choice',native,async t=>{
  const {errors}=await import('playwright-core');
  const {session,execute,events}=await fixture(t,'<button id="pay">Pay</button><button id="duplicate">Backup</button>');
  const prototype=Object.getPrototypeOf(session.page.locator('button'));
  const original=prototype.hover;
  const attempts=[];
  t.mock.method(prototype,'hover',async function(options){
    attempts.push(await this.getAttribute('id'));
    if(attempts.length===1) throw new errors.TimeoutError('slow trial');
    return original.call(this,options);
  });
  await execute({click:{locators:['#pay','#duplicate']}});
  assert.deepEqual(await events(),['pay']);
  assert.deepEqual(attempts.slice(0,2),['pay','pay']);
});

test('a slow probe does not satisfy a negative wait on an enabled button',native,async t=>{
  const {errors}=await import('playwright-core');
  const {session,execute,events}=await fixture(t,'<button id="ready">Ready</button><button id="covered" style="pointer-events:none">Covered</button>');
  const prototype=Object.getPrototypeOf(session.page.locator('button'));
  const original=prototype.hover;
  await session.page.evaluate(()=>{
    const host=document.createElement('div');
    document.body.append(host);
    host.attachShadow({mode:'open'}).innerHTML='<button id="inside">Inside</button>';
  });
  for(const target of [{css:'#ready'},{locators:['#missing','#ready']},{css:'#inside'}]) {
    let slow=true;
    const probe=t.mock.method(prototype,'hover',async function(options){
      if(slow) {
        slow=false;
        throw new errors.TimeoutError('slow trial');
      }
      return original.call(this,options);
    });
    await assert.rejects(execute({wait:{...target,condition:'notclickable',timeout:'600ms'}}),/timed out/);
    assert.equal(slow,false);
    probe.mock.restore();
  }
  for(const css of ['#covered','#missing']) await execute({wait:{css,condition:'notclickable',timeout:'2s'}});
  assert.deepEqual(await events(),[]);
});
