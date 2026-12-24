# Write an AI provider plugin

An installed npm plugin can provide model inference for `miniperf assistant author`, `diagnose` and `explain`, and for [journey compilation and runtime decisions](#compile-and-run-journeys). Add the `assistant:inference` capability to the package's existing plugin manifest. Register an entry under `contributions.inferenceProviders`. The plugin host resolves its identifier as `manifest-id:entry-id`. The SDK exports the TypeScript contracts and the `InferenceFailure` class.

```ts
import type {InferenceProvider} from '@maxoperf/miniperf/sdk';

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

The [example provider package](../examples/ai/inference-provider/index.mjs) is this contribution with its manifest. Install its directory in a project, then use `--plugin local-inference-provider --provider example:chat`.

## Compile and run journeys

Declare the `compile` operation, the `runtime` operation or both. With [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), HTTP and browser decisions both require `runtime`. Browser observations also require `vision: true` and carry the masked viewport as a base64 PNG in `request.image`. MiniPerf checks these capabilities before calling `stream()`. Trust the selected package with the observation before running the journey. Its module loads in the worker, and the capability check alone cannot isolate worker data from that module. A missing operation or vision capability returns `unsupported_operation`.

For both HTTP and browser decisions, yield a text event containing this JSON. Copy the current observation ID from the evidence in `request.context`. If the question declares choices, set `value` to an exact label. A control reply cannot request tools.

```json
{"decision":{"schemaVersion":3,"kind":"decision","observationId":"obs-17","value":false}}
```

The [SDK callback](api-runtime.md#return-a-typed-decision) returns the inner object directly. Plugin text requires the outer `decision` field. Install the package where you run the command and select it as `plugin:PACKAGE#MANIFEST_ID:ENTRY_ID`.

```sh
miniperf compile --provider 'plugin:my-inference#my-model:chat' \
  --endpoint https://models.example.com/v1/chat/completions --model MODEL --api-key-env MY_KEY
miniperf run --runtime-provider 'plugin:my-inference#my-model:chat' \
  --runtime-endpoint http://127.0.0.1:8080/v1/chat/completions --runtime-model MODEL
```

`request.prompt` holds the instructions and `request.context` holds the JSON task. Yield the model's JSON reply as text. To use a project tool, the model replies with the tool request described in the prompt and MiniPerf calls the tool itself. Tool proposal events are rejected. The `post` limit for a request with an image is 4 MiB.

To avoid retyping the endpoint, model and key variable, save the package as an AI profile, then select it by name. The profile stores the variable name, never the key.

```sh
miniperf ai use chat --provider 'plugin:my-inference#my-model:chat' --endpoint https://models.example.com/v1/chat/completions --model MODEL --api-key-env MY_KEY
miniperf compile --provider chat
miniperf run --runtime-provider chat --runtime-endpoint http://127.0.0.1:8080/v1/chat/completions
```

The last command overrides the endpoint, so the profile's `MY_KEY` binding is dropped. Pass `--runtime-api-key-env` if that endpoint needs a key. [Rules for AI profiles](../site/guides/choose-provider.md#set-your-ai-provider-once). `miniperf assistant` and `ai probe` take a provider kind only.

Naming the provider on the command line is the approval. There is no preview digest, so the package is imported and receives each prompt, context and screenshot. Project files cannot select a provider. The reply is rejected if it repeats your credential. Streaming with `--stream` applies to built-in HTTP providers only.

Throw `new InferenceFailure(code)` to return a typed failure. Version 1 accepts `incompatible_version`, `invalid_request`, `unsupported_operation`, `unauthorized`, `refused`, `rate_limited`, `unavailable`, `timeout`, `cancelled`, `limit_exceeded` and `invalid_response`. The CLI emits the failure code and exits 1. Unknown provider exceptions use `unavailable`. Check the package with `miniperf sdk check PATH --capabilities assistant:inference`.

The schema catalog publishes `inference-event` and `inference-failure` at 1.0.0, and `inference-request` at 1.0.0 and 1.1.0. Version 1.1.0 adds the journey operations and `image`. The request carries SDK version `1.0`. Events inherit that version, and a serialized SDK error carries its `code`. [Schema catalog](schemas.md)

## Diagnose a provider before relying on it

`miniperf ai probe` previews offline by default. The preview lists the synthetic data scope and a bounded request estimate, and it sends nothing.

```sh
miniperf ai probe --provider codex --check parallel --json
```

Add `--send` to run the check. The checks are `streaming`, `compile`, `vision`, `runtime-tools`, `tools`, `parallel`, `auth` and `cancel`. A provider that lacks a capability reports `unsupported_operation`, and MiniPerf never falls back to another provider. Installed agent adapters (`codex`, `claude`, `agy`, `cursor`) reject streaming, run at most four agent processes and return `rate_limited` for further simultaneous requests. A missing binary reports `unavailable`, and output that is not the expected structure reports `invalid_response`. Claude Code is limited to two of its own retries, so a refused credential, a rate limit or an unreachable service reports that cause instead of `timeout`.

When a call ends, MiniPerf ends the agent process and its workers. On Windows, a worker started through an intermediate process that has already exited is not found and keeps running; end it from Task Manager.

For the separate live control check in a built source checkout, sign in to the installed Codex CLI, set `LIVE_PROVIDER=codex` and `LIVE_MODEL` to the model you approved, and unset `LIVE_ENDPOINT`. Run `node scripts/live-runtime-eval.mjs --controls` only after reviewing the synthetic evidence and possible model charges. A fixture result covers only that fixture. Run `--send` against the real client and model before you rely on it.

## Probe result contract

`miniperf ai probe --json` prints one JSON object. Fields: `provider`, `check`, `maxTurns`, `data` (the synthetic data scope that would leave the host), `estimate` (`maxRequests`, `concurrentRequests`, `maxReplyBytes`, `timeoutMs`, `maxCostUsd` or `null`, and `agentProcessLimit` for installed agents) and `status`. A preview sends no request. A check that starts adds `elapsedMs`. Unsupported operations can fail before the check starts.

Only a `status` of `passed` certifies the check. An offline preview returns `preview`. A cancellation probe can return `not_observed` if the answer arrived before cancellation. Other failures use the [provider failure codes](errors.md#inference-provider-failures). MiniPerf never switches providers after a failure.

For visual checks with `agy` or `cursor`, MiniPerf reads the numeric error code from the agent’s ACP reply. A 401 or 403 returns `unauthorized`. Check the agent’s sign-in and model access. A 429 returns `rate_limited`. Check the provider’s quota before sending more requests. If the agent disconnects without a reply, the result is `unavailable`. The probe omits private agent diagnostics.

A developer example that gates a release on one adapter is [qualify.mjs](../examples/ai/inference-provider/qualify.mjs). It runs the checks you name and exits 0 only when every one is `passed`. Set `KEY_HEADER` for a gateway that expects the key in its own header.

```sh
node examples/ai/inference-provider/qualify.mjs claude compile vision cancel
```

## Page provider contract

This is the contract for your own plugin and SDK compilers. A compiler's `compile(instruction, access, page, sequence)` receives `page` as `{url, targets, forms, headings, done}`. `url` is the origin and path, `targets` hold `{role, name}` for buttons and links, `forms` hold `{css, type, label}`, `headings` hold `{css}`, and `done` lists actions already executed (present only for multi-page lines). Endpoints, plugins and SDK compilers no longer answer `{"target": …}` and `page.textChecks` is gone. Reply with a plain action array: click a target with `{click: {role, name}}`, and use selectors from `forms` and `headings` or written in the instruction. A line with `done` is a round: end the array with exactly one `{continue: true}` or `{done: true}`. A plain array is still valid for a single-round line (an explicit `action` list, `ai.tools`, or a click verb). A provider that cannot resolve the line returns an empty array.

## Connect an inference provider

For a supported model endpoint or installed agent, [select a built-in provider](../site/guides/choose-provider.md). To support a different request or response format, declare `assistant:inference` and add a versioned `inferenceProviders` entry. The [chat adapter](../examples/ai/inference-provider/index.mjs) builds a request, calls the host’s `post` function and yields text followed by a completion event.

Check the adapter and preview a local request. This preview needs no model server and sends no prompt.

```sh
npm install --ignore-scripts --install-links ./examples/ai/inference-provider
miniperf sdk check node_modules/local-inference-provider/index.mjs --capabilities assistant:inference
```

Then [preview an assistant request](inference-providers.md) with the plugin `local-inference-provider` and its entry `example:chat`. Check `preview.selection.id` for `example:chat`. Review the endpoint, prompt, context and digest before [authorizing delivery](inference-providers.md). Sending requires a compatible server and permission to disclose those inputs. The example implements `author`, `diagnose` and `explain` only.

For [Journey compilation and runtime evaluation](#compile-and-run-journeys), implement the corresponding `compile` or `runtime` operation. Use `--compile-provider` or `--runtime-provider` with the selector `'plugin:PACKAGE#MANIFEST:ENTRY'`. Naming the provider authorizes it immediately. Runtime screenshots require vision support. An unsupported operation fails without switching providers.

If you embed MiniPerf, you can also supply [separate compiler and evaluator objects](../examples/api/journey/providers.mjs) or [a host for native API decisions](../site/guides/native-api.md#build-a-custom-host-or-test-offline).

For [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), a provider plugin needs `runtime` even for text-only HTTP evidence. In a Node host, supply a [Node evaluator with `decideControl`](api-runtime.md#return-a-typed-decision). Run the [local order example](../examples/ai/flow-control/README.md) to check a successful false answer. A string such as `"false"` fails the boolean check and neither branch runs. Correct the type and verify the shop log before you retry.
