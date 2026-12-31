# agy inference provider: use the Antigravity CLI as the model

Uses your installed, signed-in Antigravity CLI (`agy`) to compile AI steps and judge runtime checks. It works with the saved CLI login only.

You need `agy` installed and signed in for the account that runs MiniPerf (run `agy` and complete sign-in), and Google Chrome. A project file cannot name a provider, so there is no YAML key: you select it on the command line. Start the example site with `node examples/api/journey/server.mjs` and save this project as `library.yaml`.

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
miniperf ai use agy
miniperf compile library.yaml
miniperf run library.yaml --frozen
```

The first command saves this provider as your default. The second turns the AI click into a locked action. The third replays it and sends a screenshot to the model for the visual check. Compiling and running can incur charges.

It can compile instructions and answer runtime checks, including screenshots when the selected model accepts images. To check it without sending anything, preview a probe:

```sh
miniperf ai probe --provider agy --check compile --json
```

Expect `"status": "preview"`. A preview checks the flags only, not the sign-in, the model or the connection. `--send` contacts the provider and can cost money. Other checks are `vision`, `runtime-tools`, `tools`, `parallel`, `auth`, `cancel` and `streaming`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--provider agy` | Flag | Both phases. `--compile-provider` and `--runtime-provider` select one. |
| `--model`, `--compile-model`, `--runtime-model` | String. The CLI's own default | Passed to `agy` as `--model`. |
| API key | Not supported | A key flag fails with `unsupported_operation`. |

`compile` and `run` also read `MINIPERF_AI_PROVIDER`, `MINIPERF_AI_MODEL`, `MINIPERF_AI_ENDPOINT` and `MINIPERF_AI_API_KEY_ENV`; `COMPILE` or `RUNTIME` in place of `AI` sets one phase. Flags win over these, and these win over the choice saved by `miniperf ai use`.

## Limits and errors

- MiniPerf runs `agy` in sandboxed plan mode over JSON streams.
- Screenshots go through `agy acp`. The session must accept images and, when you set a model, list it.
- It takes no endpoint, key header or streaming. Each fails with `unsupported_operation`.
- The CLI receives `PATH`, `HOME` and a few system variables. Other variables, such as a base URL override, are not passed on.
- At most four agent processes run at once. A further request returns `rate_limited`.
- A missing `agy` reports `unavailable`. A missing sign-in reports `unauthorized` when the CLI says so.
- Each request carries at most 64 KiB of text, or about 170 KiB when it compiles a question with what the visit saw. It times out after 60 seconds and accepts a reply of at most 128 KiB.
- A failure never switches to another provider. See [provider failure codes](../../../../docs/errors.md#inference-provider-failures).

## Related

- [Set up an AI provider](../../../guides/choose-provider.md)
- [Use a local agent as the model](../../../guides/local-agents.md)
- [Example project](../../../../examples/api/journey/providers.yaml)
