/** Live qualification. Supply a loopback vision model with structured chat completions. */
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createJourneyProvider} from '@maxoperf/miniperf';
import {evaluateRuntime} from '../../dist/journey/runtime.js';

const [endpoint,model]=process.argv.slice(2);
if(!endpoint||!model)throw Error('Usage: node scripts/ci/vision-journey.mjs http://127.0.0.1:8080/v1 MODEL');
const signal=AbortSignal.timeout(60000);
const provider=createJourneyProvider({signal,provider:'local',model,endpoint});
const browser=await chromium.launch(process.env.MINIPERF_TEST_CHROME?
  {executablePath:process.env.MINIPERF_TEST_CHROME}:{channel:'chrome'});

async function pair(action){
  const observations=[];
  async function run(color){
    const select=action==='act';
    const page=await browser.newPage({viewport:select?{width:448,height:224}:{width:320,height:320}});
    const html=select?
      '<body style="margin:0">'+[color,color==='red'?'blue':'red'].map((c,i)=>
        '<button aria-label="Sample" style="width:224px;height:224px;background:'+c+'" onclick="document.title='+i+'"></button>').join(''):
      '<main aria-label="Sample" style="position:fixed;inset:0;background:'+color+'"></main>';
    const instruction=select?
      'Click the red button. There are two buttons. Match the red area on the left or right to the corresponding element bounds.':
      'The large rectangular background is red. Return pass if red, fail if blue.';
    try{
      await page.route('https://shop.example/**',route=>route.fulfill({contentType:'text/html',body:html}));
      await page.goto('https://shop.example/');
      const receipts=[];
      const evaluation=evaluateRuntime({action,instruction},page,(prompt,evidence,stepSignal)=>{
        observations.push(evidence);
        return provider.decide(prompt,evidence,stepSignal);
      },signal,{onReceipt:r=>receipts.push(r)});
      if(!select&&color==='blue') await assert.rejects(evaluation,/RUNTIME_AI_ASSERTION_FALSE/);
      else await evaluation;
      if(select) assert.equal(await page.title(),color==='red'?'0':'1');
      assert.equal(receipts.length,1);
      assert.equal(receipts[0].decisions,1);
      console.log(JSON.stringify({action,color,clicked:await page.title(),...receipts[0]}));
    }finally{await page.close();}
  }
  const results=await Promise.allSettled(['red','blue'].map(run));
  for(const result of results) if(result.status==='rejected') throw result.reason;
  assert.equal(observations.length,2);
  assert.deepEqual(observations[0].elements,observations[1].elements);
  assert.notEqual(observations[0].observationId,observations[1].observationId);
  assert.ok(observations[0].pngBase64!==observations[1].pngBase64);
}
try{
  await pair('assert');
  await pair('act');
}finally{await browser.close();}
