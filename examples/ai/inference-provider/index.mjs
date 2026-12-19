// Text answers from an OpenAI-compatible endpoint. The host owns the endpoint,
// the credential and the deadline. The plugin only shapes the request and reply.
/** @type {import('@maxoperf/miniperf/sdk').InferenceProvider} */
export const chat = {
  version: '1.0',
  capabilities: { operations: ['author', 'diagnose', 'explain'], maxInputBytes: 16384, toolProposals: false },
  async *stream(request, { post, signal }) {
    const reply = await post({
      model: request.model,
      messages: [{ role: 'user', content: request.prompt + '\n' + request.context }],
    });
    signal.throwIfAborted();
    const text = reply?.choices?.[0]?.message?.content;
    // The CLI reports an unexpected exception as the `unavailable` failure.
    if (typeof text !== 'string') throw Error('Unexpected model reply');
    yield { type: 'text', text };
    yield { type: 'complete' };
  },
};

/** @satisfies {import('@maxoperf/miniperf/sdk').Plugin} */
export default {
  manifest: {
    id: 'example', packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema: { type: 'object' },
    hooks: [], sampleKinds: [], controls: [], capabilities: ['assistant:inference'],
  },
  contributions: { inferenceProviders: { chat } },
};
