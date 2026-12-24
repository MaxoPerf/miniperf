// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateInferenceProvider } from '@maxoperf/miniperf/sdk';
import plugin, { chat } from '../examples/ai/inference-provider/index.mjs';

const request = { version: '1.0', operation: 'author', mode: 'local', endpoint: 'http://127.0.0.1:1/', model: 'local', prompt: 'Suggest', context: 'Books' };
async function run(reply) {
  const events = [];
  for await (const event of chat.stream(request, { signal: new AbortController().signal, post: async () => reply })) events.push(event);
  return events;
}

// feature: pluginContributions/inferenceProviders
test('the provider meets the contract and completes once', async () => {
  validateInferenceProvider(plugin.contributions.inferenceProviders.chat);
  assert.deepEqual(await run({ choices: [{ message: { content: 'One iteration' } }] }),
    [{ type: 'text', text: 'One iteration' }, { type: 'complete' }]);
});

test('an unexpected reply fails without output', async () => {
  await assert.rejects(run({}), /Unexpected model reply/);
});
