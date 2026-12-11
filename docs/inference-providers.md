# Inference provider extensions

An installed npm plugin can provide model inference for `miniperf assistant author`, `diagnose` and `explain`. Add the `assistant:inference` capability to the package's existing plugin manifest. Register an entry under `contributions.inferenceProviders`. The plugin host resolves its identifier as `manifest-id:entry-id`. The SDK exports the TypeScript contracts and the `InferenceFailure` class.

```ts
import type {InferenceProvider} from '@maxoperf/miniperf-sdk';

export const chat: InferenceProvider = {
  version: '1.0',
  capabilities: {
    operations: ['author', 'diagnose', 'explain'],
    maxInputBytes: 16384,
    toolProposals: false,
  },
  async *stream(request, {post, signal}) {
    const result = await post({
      model: request.model,
      messages: [{role: 'user', content: request.prompt + '\n' + request.context}],
    }) as {choices: {message: {content: string}}[]};
    signal.throwIfAborted();
    yield {type: 'text', text: result.choices[0].message.content};
    yield {type: 'complete'};
  },
};
```

With a plugin package named `my-inference`, manifest ID `my-model` and contribution `chat`, preview a request with the following command.

```sh
miniperf assistant author --plugin my-inference --provider my-model:chat \
  --mode local --endpoint http://127.0.0.1:8080/v1/chat/completions \
  --model local --prompt 'Suggest an iteration count'
```

Review the endpoint, package and version, operation, redacted prompt and context. Repeat the command with `--send --approve-digest DIGEST`. The provider receives only the explicitly included context. For a saved result summary, use `diagnose --results PATH --include-result-summary`. Set `--api-key-env NAME` on both preview and send to authorize the host to attach a bearer credential to its transport. The preview binds the credential variable name and omits the value. Treat installed packages as trusted Node programs, with the filesystem and OS permissions of the invoking account. Import happens after approval. The worker starts with an empty environment and the provider API exposes no credential value.

The host transport accepts one JSON POST per invocation to the exact reviewed endpoint. Local endpoints must be loopback. BYO endpoints require HTTPS. The host rejects HTTP redirects. Request bodies are limited to 64 KiB and JSON responses to 256 KiB. A provider can implement local inference without making a POST. Explicit package selection never triggers automatic fallback.

The combined UTF-8 prompt and context budget is at most 64 KiB. Each provider declares its own smaller or equal budget. Yield up to 1,024 events and 64 KiB of text and proposal data combined. Yield `{type: 'complete'}` once at the end. Text is published by complete line as it arrives, with a final partial line on completion. This allows redaction across producer chunk boundaries. Calls have a 30-second deadline. Interrupts notify the provider's abort signal and terminate unresponsive workers.

Providers declaring `toolProposals: true` may yield up to eight `{type: 'tool-proposal', name, arguments}` events with up to 8 KiB of JSON arguments per proposal. The CLI prints these proposals as data after completion. Applying an edit or running a tool requires its own normal user action.

Throw `new InferenceFailure(code)` to return a typed failure. Version 1 accepts `incompatible_version`, `invalid_request`, `unsupported_operation`, `unauthorized`, `refused`, `rate_limited`, `unavailable`, `timeout`, `cancelled`, `limit_exceeded` and `invalid_response`. The CLI emits the failure code and exits 1. Unknown provider exceptions use `unavailable`. Check the package with `miniperf-sdk check PATH --capabilities assistant:inference`.

The schema catalog publishes `inference-request`, `inference-event` and `inference-failure` at 1.0.0. The request carries SDK version `1.0`. Events inherit that version, and a serialized SDK error carries its `code`. [Schema catalog](schemas.md)
