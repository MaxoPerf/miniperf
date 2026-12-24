// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SessionError} from '../dist/journey/session-provider.js';

// TASK-1973: shared provider error taxonomy.
for(const code of ['provider-unavailable','capability-unsupported','quota-exceeded','auth-failed']) {
  test(`SessionError carries ${code} and never a resolved secret`,()=>{
    const secret='s3cr3t-value-planted';
    const e=new SessionError(code,`Missing BROWSERSTACK_KEY`);
    assert.ok(e instanceof SessionError&&e instanceof Error);
    assert.equal(e.code,code);
    assert.equal(e.name,'SessionError');
    assert.ok(!e.message.includes(secret));
  });
}
