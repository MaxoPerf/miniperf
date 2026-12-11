import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAssistantCommand } from '../dist/assistant/cli.js';

test('assistant command previews provider payload without sending and can preview an authored file', async t => {
  const dir = await mkdtemp(join(tmpdir(),'miniperf-assistant-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'test.yml'),'execution:\n  - executor: jmeter\n    scenario: {requests: ["http://a.test"]}\n');
  let output=''; const write = s=>{output+=s};
  const code = await runAssistantCommand(['author','--endpoint','http://127.0.0.1:1234/v1','--model','model','--prompt','help','--context','token: hidden'],dir,{stdout:write,stderr:write});
  assert.equal(code,0); assert.match(output,/preview/); assert.doesNotMatch(output,/hidden/);
  output='';
  const proposal = 'execution:\n  - executor: jmeter\n    concurrency: 2\n    scenario: {requests: ["http://a.test"]}\n';
  const result = await runAssistantCommand(['author','--file','test.yml','--content',proposal],dir,{stdout:write,stderr:write});
  assert.equal(result,0); assert.match(output,/concurrency: 2/); assert.match(output,/baseDigest/);
});
