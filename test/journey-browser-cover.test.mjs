// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {launchBrowser} from '../dist/journey/browser.js';

const browserName=process.env.MINIPERF_WAIT_BROWSER;
const executablePath=browserName?undefined:process.env.MINIPERF_TEST_CHROME;
const native={skip:!browserName && !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};

const controls=`<label for="text">Name</label><input id="text"><select id="list"><option>Red</option><option>Blue</option></select>
  <div id="rich" contenteditable="true"></div><form id="form"><button id="send">Send</button></form>`;
const cover='<div id="cover" style="position:fixed;inset:0;background:#eee"></div>';
const actions={
  type:{type:{css:'#text',value:'hello'}},keys:{keys:{css:'#text',key:'a'}},select:{select:{css:'#list',option:'Blue'}},
  editContent:{editContent:{css:'#rich',value:'hello'}},submit:{submit:'#send'},
};

async function fixture(t,body,timeout='15s') {
  const session=await launchBrowser(browserName??'chrome',{executablePath,timeout},new AbortController().signal);
  t.after(()=>session.close());
  await session.page.setContent('<body>'+body);
  await session.page.evaluate(()=>{
    window.seen=[];
    for(const type of ['input','change','submit']) document.addEventListener(type,event=>{event.preventDefault();window.seen.push(!!document.querySelector('#cover'));},true);
  });
  const timed=async step=>{const start=Date.now();await session.execute(step);return Date.now()-start;};
  return {session,timed,seen:()=>session.page.evaluate(()=>window.seen.splice(0))};
}

test('typing, keys, selecting, editing and submitting wait until a cover is gone',native,async t=>{
  const {session,timed,seen}=await fixture(t,controls);
  for(const [name,step] of Object.entries(actions)) {
    await session.page.evaluate(html=>{
      document.body.insertAdjacentHTML('beforeend',html);
      setTimeout(()=>document.querySelector('#cover').remove(),900);
    },cover);
    assert.ok(await timed(step)>=800,name);
    const events=await seen();
    assert.ok(events.length>0&&!events.includes(true),name+' acted under the cover');
  }
});

test('a cover that stays does not fail the action: it acts just before its own timeout, and after ten seconds at the latest',native,async t=>{
  const short=await fixture(t,controls+cover,'2s');
  const took=await short.timed(actions.type);
  assert.ok(took>=1500&&took<3000,String(took));
  assert.deepEqual(await short.seen(),[true]);
  const long=await fixture(t,controls+cover,'30s');
  const most=await long.timed(actions.select);
  assert.ok(most>=9500&&most<12000,String(most));
});

test('a control that the page replaces under the cover is found again when the cover is gone',native,async t=>{
  const {session,timed}=await fixture(t,'<div id="area"></div>');
  await session.page.evaluate(([html,over])=>{
    const area=document.querySelector('#area');
    area.innerHTML=html+over;
    const churn=setInterval(()=>{area.innerHTML=html+over;},20);
    setTimeout(()=>{clearInterval(churn);area.innerHTML=html;},900);
  },[controls,cover]);
  assert.ok(await timed(actions.type)>=800);
  assert.equal(await session.page.locator('#text').inputValue(),'hello');
});

test('what is no cover costs no time: a native control under a styled one, a label on its field, a field out of view',native,async t=>{
  const {timed}=await fixture(t,`<div style="position:relative"><select id="list" style="opacity:0"><option>Red</option><option>Blue</option></select>
    <div style="position:absolute;inset:0;background:#fff">Red</div></div>
    <div style="position:relative;width:200px"><input id="text" style="width:100%"><label for="text" style="position:absolute;inset:0"><span style="display:block;height:100%">Name</span></label></div>
    <div style="height:200px;overflow:auto"><div style="height:3000px"></div><div id="rich" contenteditable="true">x</div></div>`);
  for(const name of ['select','type','editContent']) {
    const took=await timed(actions[name]);
    assert.ok(took<1500,name+' took '+took);
  }
});
