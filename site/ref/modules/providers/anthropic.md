# anthropic inference provider: call the Anthropic Messages API

Calls the Anthropic Messages API with your API key. Choose it for CI or a machine without a signed-in Claude Code CLI.

You need an API key in `ANTHROPIC_API_KEY`, a model name and Google Chrome. Set `MODEL` to a model your account can use. A project file cannot name a provider, so there is no YAML key: you select it on the command line. Start the example site with `node examples/api/journey/server.mjs` and save this project as `library.yaml`.

<!-- file: library.yaml -->
```yaml
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      - Click button "Reserve book"
      - assertText: {css: "#status", expected: Reserved}
      - ai:
          mode: runtime
          instruction: Check that the book cover shows a forest.
```

```sh
miniperf ai use anthropic --model "$MODEL" --api-key-env ANTHROPIC_API_KEY
miniperf compile library.yaml
miniperf run library.yaml --frozen
```

The first command saves this provider as your default. The second turns the AI click into a locked action. The third replays it and sends a screenshot to the model for the visual check. Compiling and running can incur charges.

It can compile instructions and answer runtime checks, including screenshots when the selected model accepts images. To check it without sending anything, preview a probe:

```sh
miniperf ai probe --provider anthropic --check compile --model MODEL --api-key-env ANTHROPIC_API_KEY --json
```

Expect `"status": "preview"`. A preview checks the flags only, not the sign-in, the model or the connection. `--send` contacts the provider and can cost money. Other checks are `vision`, `runtime-tools`, `tools`, `parallel`, `auth`, `cancel` and `streaming`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--provider anthropic` | Flag | Both phases. `--compile-provider` and `--runtime-provider` select one. |
| `--model`, `--compile-model`, `--runtime-model` | String. Required | Model name sent in the request. |
| `--endpoint`, `--compile-endpoint`, `--runtime-endpoint` | URL. `https://api.anthropic.com/v1/messages` | The full Messages URL, used as written. HTTPS, or HTTP on loopback. |
| `--api-key-env`, `--compile-api-key-env`, `--runtime-api-key-env` | Variable name. Required | The variable must be set, even for a probe preview. |
| `--api-key-header`, `--compile-api-key-header`, `--runtime-api-key-header` | Header name. `x-api-key` | Sends the key in this header. Needs a key variable. |

`compile` and `run` also read `MINIPERF_AI_PROVIDER`, `MINIPERF_AI_MODEL`, `MINIPERF_AI_ENDPOINT` and `MINIPERF_AI_API_KEY_ENV`; `COMPILE` or `RUNTIME` in place of `AI` sets one phase. Flags win over these, and these win over the choice saved by `miniperf ai use`.

## Limits and errors

- No streaming.
- MiniPerf asks for at most 8,192 output tokens. A reply that does not end with `end_turn` returns `invalid_response`.
- HTTP 429 and 529 return `rate_limited`, 401 and 403 return `unauthorized`. A 400, 415 or 422 on a screenshot request returns `unsupported_operation`. Redirects are refused.
- Each request carries at most 64 KiB of text, or about 170 KiB when it compiles a question with what the visit saw. It times out after 60 seconds and accepts a reply of at most 128 KiB.
- A failure never switches to another provider. See [provider failure codes](../../../../docs/errors.md#inference-provider-failures).

## Related

- [Set up an AI provider](../../../guides/choose-provider.md)
- [Call an inference API directly](../../../guides/local-agents.md#call-an-inference-api-directly)
- [Example project](../../../../examples/api/journey/providers.yaml)
