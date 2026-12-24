// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from './helpers-heal-run.mjs';

// The provider adapter reports no usage today, so a heal receipt must not carry tokens or cost.
test('an AI heal receipt never fabricates tokens or cost',{skip:!process.env.MINIPERF_TEST_CHROME&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:90000},async t=>{
  const r=await run(t,{});
  const heal=r.rows.find(row=>row.heal);
  assert.ok(heal);
  assert.ok(!('tokens' in heal)&&!('cost' in heal));
});
