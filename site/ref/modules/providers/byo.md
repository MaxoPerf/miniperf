# byo inference provider: bring your own HTTPS model service

Calls your own OpenAI-compatible HTTPS service, such as a gateway or a self-hosted model. Choose it for a remote endpoint that only promises JSON object replies.

You need the service URL, a model name, its key in an environment variable and Google Chrome. Set `ENDPOINT` and `MODEL`, and put the key in `MY_KEY`. A project file cannot name a provider, so there is no YAML key: you select it on the command line. Start the example site with `node examples/api/journey/server.mjs` and save this project as `library.yaml`.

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
miniperf ai use byo --endpoint "$ENDPOINT" --model "$MODEL" --api-key-env MY_KEY
miniperf compile library.yaml
miniperf run library.yaml --frozen
```

The first command saves this provider as your default. The second turns the AI click into a locked action. The third replays it and sends a screenshot to the model for the visual check. Compiling and running can incur charges.

It can compile instructions and answer runtime checks, including screenshots when the selected model accepts images. To check it without sending anything, preview a probe:

```sh
miniperf ai probe --provider byo --check compile --endpoint https://models.example.com/v1 --model MODEL --json
```

Expect `"status": "preview"`. A preview checks the flags only, not the sign-in, the model or the connection. `--send` contacts the provider and can cost money. Other checks are `vision`, `runtime-tools`, `tools`, `parallel`, `auth`, `cancel` and `streaming`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--provider byo` | Flag | Both phases. `--compile-provider` and `--runtime-provider` select one. |
| `--model`, `--compile-model`, `--runtime-model` | String. Required | Model name sent in the request. |
| `--endpoint`, `--compile-endpoint`, `--runtime-endpoint` | URL. Required | HTTPS only. `/chat/completions` is added when missing. |
| `--api-key-env`, `--compile-api-key-env`, `--runtime-api-key-env` | Variable name. None | Omit only if the service needs no key. |
| `--api-key-header`, `--compile-api-key-header`, `--runtime-api-key-header` | Header name. `Authorization: Bearer` | Sends the key in this header. Needs a key variable. |
| `--stream`, `--compile-stream`, `--runtime-stream` | Flag. Off | Reads the reply as a Chat Completions event stream. |

`compile` and `run` also read `MINIPERF_AI_PROVIDER`, `MINIPERF_AI_MODEL`, `MINIPERF_AI_ENDPOINT` and `MINIPERF_AI_API_KEY_ENV`; `COMPILE` or `RUNTIME` in place of `AI` sets one phase. Flags win over these, and these win over the choice saved by `miniperf ai use`.

## Limits and errors

- Requests ask for `response_format: {"type": "json_object"}`, not a JSON Schema.
- HTTP 429 returns `rate_limited`, 401 and 403 return `unauthorized`. A 400, 415 or 422 on a screenshot request returns `unsupported_operation`. Other errors and redirects return `unavailable`.
- The endpoint cannot contain a user name, password, query or fragment.
- Each request carries at most 64 KiB of text, or about 170 KiB when it compiles a question with what the visit saw. It times out after 60 seconds and accepts a reply of at most 128 KiB.
- A failure never switches to another provider. See [provider failure codes](../../../../docs/errors.md#inference-provider-failures).

## Related

- [Set up an AI provider](../../../guides/choose-provider.md)
- [Write an AI provider plugin](../../../../docs/inference-providers.md) for a different request format
- [Example project](../../../../examples/api/journey/providers.yaml)
